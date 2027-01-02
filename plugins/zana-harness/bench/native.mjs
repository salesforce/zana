import { encodeClientTurnRequestIdNumber } from '../../../packages/domain/src/bb-thread/protocol-ids.ts';
// Exercise the packaged child through its product server transport. Only
// explicitly named test credentials are accepted. Never inherit a CLI login.
import { createHash, randomUUID, randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { PNG } from 'pngjs';
import { createServerBridgeClient } from '../../../apps/server/src/services/providers/server-bridge-client.ts';
const originalPath = join(dirname(fileURLToPath(import.meta.url)), '../dist/host.js');
const sourceDigest = createHash('sha256')
  .update(await readFile(originalPath))
  .digest('hex');
const routes = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', google: 'GEMINI_API_KEY' };
const preflight = process.argv.includes('--preflight');
const live = !preflight && process.argv.includes('--live');
const simulated = !preflight && process.argv.includes('--simulate');
if (simulated && live) throw Error('Choose simulated or live verification.');
const exercise = live || simulated;
const providers = simulated
  ? ['openai']
  : Object.keys(routes).filter((p) => !live || process.argv.includes(p));
if (live && (!providers.length || process.env.ZANA_TEST_ACCOUNT_CONFIRMED !== 'non-production-with-budget'))
  throw Error('Choose a provider and confirm a budgeted non-production account.');
const report = [];
for (const provider of providers) {
  const envName = routes[provider];
  const secret = live || preflight ? process.env['ZANA_TEST_' + envName]?.trim() : undefined;
  const row = {
    provider,
    sourceDigest,
    mode: simulated ? 'synthetic-transport' : live ? 'native' : 'catalog-only',
    turns: [],
    cleanup: false,
  };
  report.push(row);
  if (preflight) {
    row.mode = 'preflight';
    row.status = secret ? 'account present, authorization unverified' : 'blocked';
    row.reason = secret ? 'No live call requested' : 'No dedicated test account';
    row.cleanup = true;
    continue;
  }
  if (live && !secret) {
    row.status = 'blocked';
    row.reason = 'No dedicated test account';
    row.cleanup = true;
    continue;
  }
  const dataDir = await mkdtemp(join(tmpdir(), 'zh-native-'));
  const threadId = randomUUID(),
    projectId = randomUUID();
  const seed = randomUUID().slice(0, 8);
  const events = [];
  let artifactPath = originalPath,
    artifactDigest = sourceDigest;
  if (simulated) {
    // The production artifact is immutable. Only this temporary child sees a fixture fetch implementation.
    artifactPath = join(dataDir, 'offline-child.mjs');
    const code = Buffer.concat([
      await readFile(new URL('./synthetic-transport.mjs', import.meta.url)),
      await readFile(originalPath),
    ]);
    await writeFile(artifactPath, code, { flag: 'wx', mode: 0o600 });
    artifactDigest = createHash('sha256').update(code).digest('hex');
  }
  let reads = 0,
    client;
  const launch = () =>
    createServerBridgeClient({
      artifactPath,
      artifactDigest,
      pluginId: 'zana-harness',
      providerId: 'zana-harness',
      dataDir,
      env: { [envName]: live ? secret : 'sk-synthetic-catalog-only' },
      onEvent(event) {
        events.push(event);
      },
      onSearchPermit: (id, dest) =>
        id === threadId && dest === provider && process.argv.includes('--search'),
      async onToolCall(call) {
        if (call.threadId !== threadId || call.tool !== 'library_list' || ++reads > 2)
          throw Error('Fixture read limit');
        return {
          success: true,
          contentItems: [
            {
              type: 'inputText',
              text: JSON.stringify([{ title: 'Test', relPath: 'fixture.md', tags: [seed] }]),
            },
          ],
        };
      },
    });
  try {
    client = await launch();
    const { models } = await client.request('model/list', {});
    const selected = models.find((m) => m.isDefault);
    if (!selected?.id.startsWith(provider + '/')) throw Error();
    row.model = selected.id;
    row.count = models.length;
    const options = {
      model: selected.id,
      permissionMode: 'accept-edits',
      permissionScope: 'workspace',
      approvalReviewer: 'user',
      permissionEscalation: 'ask',
      envVars: {
        ZCC_THREAD_ID: threadId,
        ZCC_PROJECT_ID: projectId,
        ZCC_THREAD_STORAGE: join(dataDir, threadId),
      },
      providerOptions: {
        toolMode: 'code-only',
        allowImageInput: !!selected.supportsImageInput,
        webSearch: provider === 'openai' && process.argv.includes('--search'),
        anthropicSearch: provider === 'anthropic' && process.argv.includes('--search'),
      },
    };
    const start = {
      threadId,
      providerId: 'zana-harness',
      cwd: dataDir,
      options,
      instructionMode: 'append',
      dynamicTools: [
        { name: 'library_list', description: 'List synthetic documents', inputSchema: { type: 'object' } },
      ],
    };
    const { providerThreadId } = await client.request('thread/start', start);
    async function turn(label, text, expected, extra = []) {
      if (!exercise || row.turns.length >= 5) throw Error('Turn budget');
      const since = Date.now(),
        before = reads;
      const evidence = { label, ok: false };
      row.turns.push(evidence);
      events.length = 0;
      const clientRequestId = encodeClientTurnRequestIdNumber({
        value: Date.now() * 1000 + randomInt(1000),
      });
      await client.request('turn/start', {
        threadId,
        providerThreadId,
        options,
        clientRequestId,
        input: [{ type: 'text', text, mentions: [] }, ...extra],
      });
      if (label === 'cancel') {
        const started = events.find((e) => e.type === 'turn/started');
        if (!started) throw Error();
        await client.request('thread/stop', {
          threadId,
          providerThreadId,
          intent: 'interrupt',
          activeTurnId: started.scope.turnId,
        });
      }
      while (!events.some((e) => e.type === 'turn/completed')) {
        if (
          Date.now() - since >= 75000 ||
          events.length > 10000 ||
          events.filter((e) => e.type === 'item/started' && e.item.type === 'tool').length > 6
        )
          throw Error();
        await wait(25);
      }
      const status = events.find((e) => e.type === 'turn/completed').status;
      const answer =
        events
          .filter((e) => e.type === 'item/completed' && e.item.type === 'agentMessage')
          .at(-1)
          ?.item.text?.trim() ?? '';
      const usage = events.findLast((e) => e.type === 'thread/tokenUsage/updated')?.tokenUsage.last;
      Object.assign(evidence, {
        ms: Date.now() - since,
        status,
        reads: reads - before,
        input: usage?.inputTokens ?? null,
        output: usage?.outputTokens ?? null,
        cached: usage?.cachedInputTokens ?? null,
      });
      evidence.ok =
        label === 'cancel'
          ? status === 'interrupted'
          : status === 'completed' && expected(answer, reads - before);
    }
    if (exercise)
      await turn(
        'read',
        'Call library_list and reply with the single tag only.',
        (a, n) => a === seed && n === 1,
      );
    await client.close();
    client = await launch();
    const restored = await client.request('thread/resume', { ...start, providerThreadId });
    row.sameIdentity = restored.providerThreadId === providerThreadId;
    if (exercise) {
      await turn(
        'resume',
        'Repeat the prior answer exactly without tools.',
        (a, n) => a === seed && n === 0,
      );
      if (selected.supportsImageInput) {
        const color = simulated ? 1 : randomInt(3);
        const data = Buffer.alloc(64 * 64 * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i + color] = 255;
          data[i + 3] = 255;
        }
        const png = PNG.sync.write({ width: 64, height: 64, data });
        await turn(
          'vision',
          'Which primary color fills the image? Return only red, green, or blue.',
          (a) => a.toLowerCase() === ['red', 'green', 'blue'][color],
          [{ type: 'image', url: 'data:image/png;base64,' + png.toString('base64') }],
        );
      } else row.vision = 'unsupported';
      if (process.argv.includes('--search') && provider !== 'google') {
        await turn(
          'search',
          'Use web_search once to find the W3C HTML standard. Cite the source with a link.',
          (a) =>
            /https:\/\/(?:www\.w3\.org|html\.spec\.whatwg\.org)\//i.test(a) &&
            events.some(
              (e) =>
                e.type === 'item/completed' &&
                e.item.tool === 'web_search' &&
                e.item.status === 'completed',
            ),
        );
      } else row.search = 'disabled or unsupported';
      await turn('cancel', 'Write a long public-domain alphabet sequence.', () => false);
    }
    row.status =
      row.sameIdentity && row.turns.every((t) => t.ok)
        ? exercise
          ? 'passed'
          : 'catalog verified'
        : 'failed';
  } catch {
    row.status = 'failed';
    row.reason = 'A provider operation did not complete. No automatic retry was made.';
  } finally {
    await client?.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
    row.cleanup = true;
  }
}
console.log(JSON.stringify(report, null, 2));
if (report.some((r) => r.status === 'blocked' || r.status === 'failed')) process.exitCode = 1;
