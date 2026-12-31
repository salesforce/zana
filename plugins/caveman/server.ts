import { createPipe } from './pipe.js';
import type { PluginThreadEvent, ToolSettledEvent, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import {
  counter,
  categoryFor,
  emptyCounts,
  type ToolCategory,
  type ToolCounts,
  type ToolGroup,
  eligible,
  purgeBinding,
  normalizeMode,
  record,
  rules,
  rulesVersion,
  usage,
  usageType,
  type ActiveMode,
  type Mode,
  type Summary,
  type Usage,
} from './model.js';

const lifetime = 30 * 86400000;
type Session = {
  project: string;
  mode: ActiveMode;
  started: number;
  seq: number;
  last?: Usage;
  seen: Set<string>;
  counts: ToolCounts;
  groups: Map<ToolCategory, ToolGroup>;
  idle: boolean;
  invalid: boolean;
  revision: number;
};

function observe(counts: ToolCounts, event: ToolSettledEvent) {
  counts.tools++;
  if (event.state === 'cancelled') counts.cancelled++;
  if (event.state === 'failed') counts.failed++;
  if (counter(event.durationMs)) counts.durationMs += event.durationMs;
  if (counter(event.outputBytes)) {
    counts.sized++;
    counts.bytes = (counts.bytes ?? 0) + event.outputBytes;
  }
}

export default function plugin(zcc: ZccPluginApi) {
  const db = zcc.storage.database();
  const pipe = createPipe();
  db.migrate([
    `
    CREATE TABLE IF NOT EXISTS preferences (project TEXT PRIMARY KEY, mode TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS samples (
      project TEXT NOT NULL, thread TEXT NOT NULL, mode TEXT NOT NULL, version INTEGER NOT NULL,
      observed INTEGER NOT NULL, fresh INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER,
      tools INTEGER NOT NULL, bytes INTEGER NOT NULL, sized INTEGER NOT NULL, failed INTEGER NOT NULL,
      duration INTEGER NOT NULL, PRIMARY KEY(project,thread)
    );
    CREATE INDEX IF NOT EXISTS samples_age ON samples(observed);
  `,
    `ALTER TABLE samples ADD COLUMN categories TEXT;
     ALTER TABLE samples ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;`,
  ]);
  const live = new Map<string, Session>();
  function prune() {
    db.prepare('DELETE FROM samples WHERE observed < ?').run(Date.now() - lifetime);
    db.prepare(
      'DELETE FROM samples WHERE rowid IN (SELECT rowid FROM samples ORDER BY observed DESC, rowid DESC LIMIT -1 OFFSET 10000)',
    ).run();
    for (const [id, s] of live) if (s.started < Date.now() - lifetime) live.delete(id);
  }
  prune();
  const timer = setInterval(prune, 86400000);
  const expiry = setInterval(pipe.expire, 30000);
  zcc.onDispose(() => {
    clearInterval(expiry);
    pipe.clear();
    clearInterval(timer);
    live.clear();
  });

  function preference(project: string): Mode {
    const { mode } = record(db.prepare('SELECT mode FROM preferences WHERE project=?').get(project));
    return normalizeMode(mode) ?? 'off';
  }
  function summary(project: string): Summary {
    const since = Date.now() - lifetime;
    const totals = db
      .prepare(
        `SELECT COUNT(fresh) measured, COUNT(*)-COUNT(fresh) incomplete,
      SUM(fresh) fresh, SUM(cached) cached, SUM(output) output, SUM(reasoning) reasoning,
      COALESCE(SUM(tools),0) tools, SUM(CASE WHEN sized>0 THEN bytes END) bytes,
      COALESCE(SUM(sized),0) sized, COALESCE(SUM(failed),0) failed, COALESCE(SUM(duration),0) durationMs, COALESCE(SUM(cancelled),0) cancelled
      FROM samples WHERE project=? AND observed>=?`,
      )
      .get(project, since) as Omit<Summary, 'mode' | 'groups' | 'compression'>;
    // Old rows stored only combined failures and cancellations. Never infer
    // category names or output sizes from those rows.
    const groups = db
      .prepare(
        `SELECT json_extract(j.value,'$.category') category,
        SUM(json_extract(j.value,'$.tools')) tools, SUM(json_extract(j.value,'$.sized')) sized,
        SUM(json_extract(j.value,'$.bytes')) bytes, SUM(json_extract(j.value,'$.failed')) failed,
        SUM(json_extract(j.value,'$.cancelled')) cancelled, SUM(json_extract(j.value,'$.durationMs')) durationMs
      FROM samples s, json_each(s.categories) j WHERE s.project=? AND s.observed>=?
      GROUP BY category
      UNION ALL SELECT 'legacy', SUM(tools), SUM(sized), SUM(CASE WHEN sized>0 THEN bytes END),
        SUM(failed), 0, SUM(duration)
      FROM samples WHERE project=? AND observed>=? AND categories IS NULL HAVING SUM(tools)>0
      ORDER BY bytes DESC, category`,
      )
      .all(project, since, project, since) as ToolGroup[];
    return { ...totals, groups, mode: preference(project), compression: pipe.stats(project) };
  }
  async function action(raw: unknown) {
    const { projectId, op, token } = record(raw);
    const mode = normalizeMode(record(raw).mode);
    const project = (await zcc.sdk.projects.list()).find((p) => p.id === projectId);
    if (typeof projectId !== 'string' || !projectId || !project)
      throw new Error('Select a registered Project.');
    if (op === 'mode' && mode) {
      db.prepare('INSERT OR REPLACE INTO preferences(project,mode) VALUES (?,?)').run(projectId, mode);
    } else if (op === 'purge') {
      if (
        typeof token !== 'string' ||
        !(await zcc.ui.consumeApproval({ token, binding: purgeBinding(project) }))
      )
        throw new Error('Approval required.');
      db.prepare('DELETE FROM samples WHERE project=?').run(projectId);
    } else if (op !== 'stats') throw new Error('Invalid operation or mode.');
    if (op === 'purge' || (op === 'mode' && mode !== 'compact')) pipe.clear(projectId);
    if (op === 'purge' || (op === 'mode' && mode === 'off')) {
      for (const [id, s] of live) if (s.project === projectId) live.delete(id);
    }
    return summary(projectId);
  }
  zcc.rpc.method('projects', async () =>
    (await zcc.sdk.projects.list()).map(({ id, name }) => ({ id, name })),
  );
  zcc.rpc.method('project', action);
  const help = 'zcc caveman status|stats|on|off|mode concise|compact [--project ID] [--json]';
  const pipeUsage = 'zcc caveman compact tests|logs|search|diff --zcc-stdin';
  zcc.cli.register({
    name: 'caveman',
    summary: 'Reduce noisy output and inspect usage.',
    commands: [
      {
        name: 'status',
        summary: 'Project controls',
        usage: help,
      },
    ],
    async run(args, ctx) {
      try {
        if (args.length === 1 && ['--help', 'help', '-h'].includes(args[0]))
          return {
            exitCode: 0,
            stdout:
              help +
              '\nOn selects Compact for new Codex threads. Off stops collection.\n' +
              pipeUsage +
              '\nzcc caveman show ID [offset | --lines FIRST-LAST] [--json]\nUse pipefail. Do not pipe secrets.\n',
          };
        const argv = args.filter((a) => a !== '--json');
        const at = argv.indexOf('--project');
        const projectId = at < 0 ? ctx.projectId : argv.splice(at, 2)[1];
        if (ctx.threadId && projectId !== ctx.projectId) throw new Error('Use the current Project.');
        const [verb = 'status', value] = argv;
        if (verb === 'compact' || verb === 'show') {
          if (!projectId || !(await zcc.sdk.projects.list()).some((p) => p.id === projectId))
            throw Error('Select a registered Project.');
          const thread = ctx.threadId ? await zcc.sdk.threads.get({ threadId: ctx.threadId }) : null;
          if (
            ctx.threadId &&
            (!thread ||
              thread.id !== ctx.threadId ||
              thread.projectId !== projectId ||
              thread.archivedAt != null ||
              thread.deletedAt != null ||
              live.get(ctx.threadId)?.mode !== 'compact')
          )
            throw Error('Start a new Compact thread in this Project.');
          if (preference(projectId) !== 'compact') throw Error('Enable Compact for this Project first.');
          return pipe.run(
            { projectId, threadId: ctx.threadId, hostId: thread?.hostId },
            argv,
            args.includes('--json'),
          );
        }
        if (argv.length > (verb === 'mode' ? 2 : 1)) throw new Error('Unexpected arguments.');
        const mode = verb === 'on' ? 'compact' : verb === 'off' ? 'off' : value;
        const op = ['status', 'stats'].includes(verb)
          ? 'stats'
          : ['on', 'off', 'mode'].includes(verb)
            ? 'mode'
            : null;
        const result = await action({ projectId, op, mode });
        return {
          exitCode: 0,
          stdout:
            JSON.stringify(
              { projectId, provider: 'codex', ...result },
              null,
              args.includes('--json') ? 0 : 2,
            ) + '\n',
        };
      } catch (error) {
        return { exitCode: 1, stderr: error instanceof Error ? error.message : 'Caveman unavailable.' };
      }
    },
  });

  zcc.agents.configure((ctx) => {
    if (!eligible(ctx)) return;
    const id = ctx.thread!.id,
      project = ctx.thread!.projectId;
    const existing = live.get(id);
    if (existing) return existing.project === project ? { instructions: rules[existing.mode] } : undefined;
    const mode = preference(project);
    if (mode === 'off') return;
    if (live.size >= 512) {
      const old = live.keys().next().value!;
      pipe.clear(live.get(old)?.project, old);
      live.delete(old);
    }
    live.set(id, {
      project,
      mode,
      started: Date.now(),
      seq: -1,
      seen: new Set(),
      counts: emptyCounts(),
      groups: new Map(),
      idle: false,
      invalid: false,
      revision: 0,
    });
    return { instructions: rules[mode] };
  });

  function toolValues(s: Session) {
    const c = s.counts;
    return [
      c.tools,
      c.bytes ?? 0,
      c.sized,
      c.failed,
      c.durationMs,
      JSON.stringify([...s.groups.values()]),
      c.cancelled,
    ];
  }
  zcc.events.on('thread.active', (event) => {
    const s = live.get(event.threadId);
    if (s && event.projectId === s.project) s.idle = false;
  });
  zcc.events.on('tool.settled', (event) => {
    const s = event.threadId && live.get(event.threadId);
    if (
      !s ||
      event.projectId !== s.project ||
      event.providerId !== 'codex' ||
      event.sessionId ||
      s.seen.has(event.invocationId)
    )
      return;
    if (s.seen.size >= 256) s.seen.delete(s.seen.values().next().value!);
    s.seen.add(event.invocationId);
    const category = categoryFor(event.toolName);
    const group = s.groups.get(category) ?? { category, ...emptyCounts() };
    observe(group, event);
    observe(s.counts, event);
    s.groups.set(category, group);
    // Fire-and-forget reports can arrive after idle. Update only an existing
    // snapshot so late delivery never revives purged or expired history.
    if (s.idle)
      db.prepare(
        `UPDATE samples SET tools=?,bytes=?,sized=?,failed=?,duration=?,categories=?,cancelled=?
      WHERE project=? AND thread=?`,
      ).run(...toolValues(s), s.project, event.threadId);
  });
  async function settle(event: PluginThreadEvent) {
    const id = event.threadId,
      s = live.get(id);
    if (
      !s ||
      event.surface === 'pty' ||
      event.projectId !== s.project ||
      (event.providerId && event.providerId !== 'codex')
    )
      return;
    s.idle = true;
    const revision = ++s.revision;
    const rows = await zcc.sdk.threads.events
      .list({ threadId: id, types: [usageType], order: 'desc', limit: 1 })
      .catch(() => []);
    if (live.get(id) !== s || revision !== s.revision) return;
    const row = rows[0];
    if (row && row.seq < s.seq) return;
    const next = row && usage('codex', row);
    const previous = s.last;
    // A fresh thread starts at zero. Replace its last snapshot rather than summing cumulative updates.
    if (
      next &&
      previous &&
      (next.fresh < previous.fresh ||
        next.cached < previous.cached ||
        next.output < previous.output ||
        next.reasoning! < previous.reasoning!)
    )
      s.invalid = true;
    if (next) {
      s.last = next;
      s.seq = row.seq;
    }
    const data = s.invalid ? null : next;
    db.transaction(() => {
      db.prepare(
        `INSERT OR REPLACE INTO samples
        (project,thread,mode,version,observed,fresh,cached,output,reasoning,tools,bytes,sized,failed,duration,categories,cancelled)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        s.project,
        id,
        s.mode,
        rulesVersion,
        Date.now(),
        data?.fresh ?? null,
        data?.cached ?? null,
        data?.output ?? null,
        data?.reasoning ?? null,
        ...toolValues(s),
      );
      prune();
    });
  }
  zcc.events.on('thread.idle', settle);
  zcc.events.on('thread.failed', settle);
  for (const name of ['thread.archived', 'thread.deleted'] as const)
    zcc.events.on(name, (e) => {
      if (live.get(e.threadId)?.project === e.projectId) {
        pipe.clear(e.projectId, e.threadId);
        live.delete(e.threadId);
      }
      if (name === 'thread.deleted' && e.projectId)
        db.prepare('DELETE FROM samples WHERE project=? AND thread=?').run(e.projectId, e.threadId);
    });
}
