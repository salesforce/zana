/**
 * RPC methods behind the Design Docs UI. Every mutation is attributed to the
 * user and announced on the realtime `changed` channel, exactly like agent
 * writes, so every open view refreshes.
 */
import { assertRegisteredProject } from './project-guard.js';
import type { HarnessOverrideScope, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { agentActionById, buildAgentPrompt, MAX_AGENT_PROMPT_LENGTH } from '../shared/agent-actions.js';
import { isDocStatus, type CommentStatus, type DocActor, type PeerConflictChoices, type TextEdit } from '../shared/contract.js';
import type { PageFile } from '../shared/frame-protocol.js';
import { normalizeDocPath } from '../shared/paths.js';
import { buildPublishPrompt, parsePublishTarget, PublishTargetError } from '../shared/publish.js';
import { MAX_PIN_ITEM_KEY_LENGTH, resolvePinnedDoc } from './resolve-pin.js';
import { addFromTemplate, asInput, optionalString, readTemplate, removeDoc, requiredString } from './operations.js';
import { docPageReader, NO_KIT, renderPage, type KitReader } from './pages.js';
import { parseRenderReport, type RenderReports } from './render-reports.js';
import { siteFiles } from './site-files.js';
import type { AutoConvergeSetting } from './auto-converge-setting.js';
import { DesignDocError, type DesignDocStore, type DocKind } from './store.js';
import type { DesignDocPeerService } from './peer-service.js';
import type { DesignDocPairing } from './pairing.js';
import type { DesignDocBackups } from './backup.js';
import { bundlePage } from './page-bundle.js';
import { resolveCrossDocTarget } from './cross-doc.js';
import { parseCrossDocLink } from '../shared/paths.js';
import { MAX_HISTORY_LIMIT, MAX_TEXT_FILE_BYTES } from '../shared/limits.js';
import { fileKindOf } from '../shared/paths.js';

export const UI_USER: DocActor = { kind: 'user', label: 'You', threadId: null };

export interface RpcDeps {
  store: DesignDocStore;
  changed(docId: string): void;
  sdk: Pick<ZccPluginApi['sdk'], 'threads' | 'projects' | 'peers' | 'harnessRouting'>;
  peerSync?: DesignDocPeerService;
  pairing?: DesignDocPairing;
  /** The bundled site kit behind `zcc-kit/` paths. */
  kit?: KitReader;
  /** Absolute URL of a doc page served standalone, for "Open in browser". */
  pageUrl?(docId: string, path: string): string;
  /** Where the panel's page runs are kept for agents. */
  reports?: RenderReports;
  /** Full-database backups and the restore evidence recorded at startup. */
  backups?: DesignDocBackups;
  localPeerId?(): string | null;
  /** The "settle safe peer changes" preference edited in Settings → Peers. */
  autoConverge?: Pick<AutoConvergeSetting, 'get' | 'set'>;
}

function optionalNumber(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DesignDocError('invalid', `${key} must be an integer`);
  }
  return value;
}

// A missing kind means 'doc', so callers that predate templates keep working.
function requiredKind(input: Record<string, unknown>): DocKind {
  if (input.kind === undefined) return 'doc';
  if (input.kind !== 'doc' && input.kind !== 'template') throw new DesignDocError('invalid', 'kind must be doc or template');
  return input.kind;
}

function optionalStrings(input: Record<string, unknown>, key: string): string[] | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new DesignDocError('invalid', `${key} must be an array of strings`);
  }
  return value as string[];
}

/** A title for a doc made from a chat message: its first heading, else its first line. */
export function titleFromMarkdown(text: string, fallback = 'Design doc from chat'): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const heading = lines.find((line) => /^#{1,3}\s+\S/.test(line));
  const line = (heading ?? lines[0] ?? '')
    .replace(/^#+\s*|^[-*>]\s+/, '')
    .replace(/[*_`[\]]/g, '')
    .trim();
  if (!line) return fallback;
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

function requireAutoConverge(deps: RpcDeps): NonNullable<RpcDeps['autoConverge']> {
  if (!deps.autoConverge) throw new DesignDocError('invalid', 'this setting is unavailable');
  return deps.autoConverge;
}

function requirePairing(deps: RpcDeps): DesignDocPairing {
  if (!deps.pairing) throw new DesignDocError('invalid', 'database group setup is unavailable');
  return deps.pairing;
}

/** Invitation RPCs take a closed set of keys, so a renderer cannot smuggle hosts, locators or credentials. */
function onlyKeys(raw: unknown, allowed: string[]): Record<string, unknown> {
  const input = asInput(raw);
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new DesignDocError('invalid', `accepts only ${allowed.join(', ')}`);
  return input;
}

/** The methods as plain functions so tests can call them without a host. */
export function createRpcHandlers(deps: RpcDeps): Record<string, (args: unknown) => unknown> {
  const { store, changed } = deps;
  /** A project the renderer picked must be one the host has registered. */
  const requireProject = (projectId: string | null | undefined) => assertRegisteredProject(() => deps.sdk.projects.list(), projectId);
  /** The scope the renderer names for this plugin's harness override; a project must be registered. */
  const harnessScope = async (raw: unknown): Promise<HarnessOverrideScope> => {
    const input = onlyKeys(raw, ['kind', 'projectId']);
    if (input.kind === 'global' || input.kind === 'default-project') {
      if (input.projectId !== undefined) throw new DesignDocError('invalid', `${input.kind} scope takes no projectId`);
      return { kind: input.kind };
    }
    if (input.kind !== 'project') throw new DesignDocError('invalid', 'scope.kind must be global, default-project or project');
    const projectId = requiredString(input, 'projectId');
    await requireProject(projectId);
    return { kind: 'project', projectId };
  };
  /**
   * Every Design Docs agent goes through here: it always runs on the project's
   * AI harness and that harness's overrides (`harness: 'project-default'`); the
   * renderer cannot pick a provider.
   */
  const spawnAgent = async (
    args: Omit<Parameters<RpcDeps['sdk']['threads']['spawn']>[0], 'providerId' | 'harness'>
  ) => deps.sdk.threads.spawn({ ...args, harness: 'project-default' });

  return {
    templates: () => store.listTemplateRecords().map(({ id, label, description, files, entryPath, docId, origin }) => ({
      id,
      key: id,
      docId,
      origin,
      entryPath,
      label,
      description,
      files: files.map((file) => file.path)
    })),

    templateRead: (raw) => readTemplate({ store, changed }, raw),
    addFromTemplate: (raw) => addFromTemplate({ store, changed }, raw, UI_USER),
    templateNew: (raw) => { const doc = store.templateNew(raw, UI_USER); changed(doc.id); return doc; },
    templateDuplicate: (raw) => { const doc = store.templateDuplicate(requiredString(asInput(raw), 'template'), UI_USER); changed(doc.id); return doc; },
    templateFromDoc: (raw) => { const doc = store.templateFromDoc(requiredString(asInput(raw), 'doc'), UI_USER); changed(doc.id); return doc; },
    templateUpdateMeta: (raw) => {
      const { template, ...patch } = asInput(raw);
      const doc = store.templateUpdateMeta(template, patch, UI_USER); changed(doc.id); return doc;
    },
    templateDelete: (raw) => {
      const row = store.requireTemplate(requiredString(asInput(raw), 'template'));
      store.templateDelete(row.id); changed(row.id); return { ok: true };
    },
    templatesRestoreBuiltins: () => { const templates = store.templatesRestoreBuiltins(); changed(''); return templates; },
    templatesExport: (raw) => ({ bundleText: store.templatesExport(optionalStrings(asInput(raw), 'keys')) }),
    templatesImport: (raw) => {
      const report = store.templatesImportReport(requiredString(asInput(raw), 'bundleText'), UI_USER);
      for (const doc of report.imported) changed(doc.id);
      return report;
    },

    projects: async () => {
      const projects = await deps.sdk.projects.list();
      store.projectRefs.observe(projects);
      return projects.map(({ id, name, quickAgent }) => ({ id, name, ...(quickAgent ? { quickAgent: true } : {}) }));
    },

    // Deleted projects' last names, so the UI shows "<name> (project removed)" instead of "Unknown project".
    removedProjects: async () => {
      const projects = await deps.sdk.projects.list();
      store.projectRefs.observe(projects);
      return store.projectRefs.removedProjects(projects.map((project) => project.id));
    },
    // Received docs whose foreign project id is not mapped; suggestions are advisory and never applied.
    listUnassignedProjects: () => store.projectRefs.listUnassignedForeignProjects(() => deps.sdk.projects.list()),
    mapForeignProject: async (raw) => {
      const input = onlyKeys(raw, ['foreignProjectId', 'localProjectId']);
      const result = await store.projectRefs.mapForeignProject(() => deps.sdk.projects.list(), input.foreignProjectId, input.localProjectId);
      changed('');
      return result;
    },
    // Existing foreign-to-local mappings, so the UI can unmap them.
    listProjectMappings: async () => {
      const projects = await deps.sdk.projects.list();
      store.projectRefs.observe(projects);
      return store.projectRefs.listProjectMappings(projects);
    },
    // Titles only, capped (500), for one foreign project id; serves mapped and unmapped ids.
    listForeignProjectTitles: (raw) => store.projectRefs.listForeignProjectTitles(onlyKeys(raw, ['foreignProjectId']).foreignProjectId),
    unmapForeignProject: (raw) => {
      const result = store.projectRefs.unmapForeignProject(onlyKeys(raw, ['foreignProjectId']).foreignProjectId);
      changed('');
      return result;
    },

    // This plugin's own harness overrides. The host binds the plugin id, validates on write and
    // resolves them above the project/global chain for `harness: 'project-default'` spawns.
    // A project's descriptors come from that project's host, so a remote project shows its own harnesses.
    harnessDescriptors: async (raw) => {
      const projectId = optionalString(onlyKeys(raw, ['projectId']), 'projectId');
      if (projectId === undefined) return deps.sdk.harnessRouting.descriptors();
      await requireProject(projectId);
      return deps.sdk.harnessRouting.descriptors({ projectId });
    },

    harnessRouting: async (raw) => deps.sdk.harnessRouting.read(await harnessScope(raw)),

    setHarnessRouting: async (raw) => {
      const input = asInput(raw);
      if (Object.keys(input).some((key) => key !== 'scope' && key !== 'value')) throw new DesignDocError('invalid', 'accepts only scope, value');
      const scope = await harnessScope(input.scope);
      const value = input.value ?? null;
      if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new DesignDocError('invalid', 'value must be an object or null');
      await deps.sdk.harnessRouting.write(scope, value as never);
      return deps.sdk.harnessRouting.read(scope);
    },

    backupDatabase: async () => {
      if (!deps.backups?.available) throw new DesignDocError('invalid', 'database backup is unavailable');
      return deps.backups.create(deps.localPeerId?.() ?? null);
    },

    autoConverge: async () => ({ enabled: await requireAutoConverge(deps).get() }),

    setAutoConverge: async (raw) => {
      const input = onlyKeys(raw, ['enabled']);
      if (typeof input.enabled !== 'boolean') throw new DesignDocError('invalid', 'enabled must be a boolean');
      return { enabled: await requireAutoConverge(deps).set(input.enabled) };
    },

    backups: () => deps.backups?.list() ?? { backups: [], restores: [] },

    // `connected` is what the Sync button counts: this computer plus every member with a live link.
    peerStatus: async () => {
      const local = deps.peerSync?.status() ?? null;
      if (!local?.configured) return local ?? { configured: false, members: [] };
      const connected = new Set(await deps.pairing?.connectedMembers().catch((error: unknown) => {
        console.warn('[design-docs] connectedMembers failed; showing members as disconnected:', error instanceof Error ? error.message : error);
        return [] as string[];
      }) ?? []);
      return { ...local, members: local.members.map((member) => ({ ...member, connected: member.replicaId === local.replicaId || connected.has(member.machineId) })) };
    },

    groupStatus: () => requirePairing(deps).status(),

    // Never a roster: the only accepted key is the peer id.
    enablePeer: (raw) => requirePairing(deps).enable(requiredString(onlyKeys(raw, ['peerId']), 'peerId')),

    connections: () => requirePairing(deps).connections(),

    useConnection: (raw) => requirePairing(deps).useConnection(requiredString(onlyKeys(raw, ['computerId']), 'computerId')),

    stopUsingConnection: (raw) => requirePairing(deps).stopUsingConnection(requiredString(onlyKeys(raw, ['computerId']), 'computerId')),

    repairPeer: (raw) => requirePairing(deps).repair(requiredString(onlyKeys(raw, ['peerId']), 'peerId')),

    resetPeerSync: (raw) => requirePairing(deps).resetPeer(requiredString(onlyKeys(raw, ['peerId']), 'peerId')),

    peersOutOfSync: async () => ({ outOfSync: await requirePairing(deps).outOfSync() }),

    retryIntroductions: async () => {
      const pairing = requirePairing(deps);
      await pairing.retry(true);
      return pairing.status();
    },

    removePeer: (raw) => requirePairing(deps).remove(requiredString(onlyKeys(raw, ['replicaId']), 'replicaId')),

    docSyncStatuses: (raw) => {
      const args = onlyKeys(raw ?? {}, ['doc']);
      const doc = args.doc === undefined ? undefined : requiredString(args, 'doc');
      return deps.peerSync?.docSyncStatuses(doc) ?? [];
    },

    docCounts: () => store.counts(),

    // Owner-only by construction: RPC is the app's own UI channel, never an agent's.
    syncDiagnostics: () => ({
      peers: deps.peerSync?.peerDiagnostics() ?? [],
      queue: deps.peerSync?.queuedDeliveries(undefined, 200) ?? [],
      counts: store.counts()
    }),

    // `doc` limits the whole Sync to that one doc (freeze, retry of a parked delivery, and delivery).
    syncNow: async (raw) => {
      if (!deps.peerSync) throw new DesignDocError('invalid', 'peer sync is unavailable');
      // Only `{ doc?: string }` is a payload: a bare string (a doc id passed without its key) or an array is never read as "sync everything".
      if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) throw new DesignDocError('invalid', 'doc must be given as { doc: string }');
      const ref = raw === undefined || raw === null ? undefined : optionalString(asInput(raw), 'doc');
      const result = await deps.peerSync.syncNow(deps.sdk.peers, ref === undefined ? undefined : store.summary(ref).id);
      // Peers re-check their out-of-sync notice once this side finished; not awaited, never fails the sync.
      void deps.pairing?.notifyStateChanged().catch((error: unknown) => {
        console.warn('[design-docs] peer state-change notification failed after sync:', error instanceof Error ? error.message : error);
      });
      return result;
    },

    peerConflicts: (raw) => {
      const input = asInput(raw), doc = store.summary(requiredString(input, 'doc'));
      return deps.peerSync?.conflicts(doc.id, optionalString(input, 'cursor')) ?? { remoteHeads: [], nextCursor: null };
    },

    peerConflictReview: (raw) => {
      const input = asInput(raw), doc = store.summary(requiredString(input, 'doc'));
      if (!deps.peerSync) throw new DesignDocError('invalid', 'peer sync is unavailable');
      return deps.peerSync.conflictReview(doc.id, requiredString(input, 'remoteHead'));
    },

    peerConflictFile: (raw) => {
      const input = asInput(raw), doc = store.summary(requiredString(input, 'doc'));
      if (!deps.peerSync) throw new DesignDocError('invalid', 'peer sync is unavailable');
      return deps.peerSync.conflictFile(doc.id, requiredString(input, 'remoteHead'), requiredString(input, 'path'));
    },

    resolvePeerConflict: (raw) => {
      const input = asInput(raw), doc = store.summary(requiredString(input, 'doc'));
      if (!deps.peerSync) throw new DesignDocError('invalid', 'peer sync is unavailable');
      if (input.choice !== undefined && input.choice !== 'merge' && input.choice !== 'local' && input.choice !== 'remote') throw new DesignDocError('invalid', 'invalid peer resolution choice');
      if (input.choice === undefined && (typeof input.choices !== 'object' || input.choices === null || Array.isArray(input.choices))) {
        throw new DesignDocError('invalid', 'choice or choices is required');
      }
      const head = deps.peerSync.resolveConflict({ docId: doc.id, expectedHead: requiredString(input, 'expectedHead'),
        remoteHead: requiredString(input, 'remoteHead'), ...(input.choice === undefined ? { choices: input.choices as PeerConflictChoices } : { choice: input.choice }) }, UI_USER);
      return { head };
    },

    list: (raw) => {
      const input = asInput(raw);
      const status = optionalString(input, 'status') ?? 'all';
      if (status !== 'all' && status !== 'active' && !isDocStatus(status)) {
        throw new DesignDocError('invalid', 'unknown status filter');
      }
      const projectId = input.projectId;
      return store.list({
        projectId: typeof projectId === 'string' && projectId ? projectId : undefined,
        ...(input.unassigned === true ? { unassigned: true } : {}),
        ...(input.excludeUnassigned === true ? { excludeUnassigned: true } : {}),
        query: optionalString(input, 'query'),
        status,
        limit: optionalNumber(input, 'limit') ?? 200
      });
    },

    get: (raw) => { const input = asInput(raw); return store.get(requiredString(input, 'doc'), requiredKind(input)); },

    // Host-called while a pinned tab's page is unmounted: only availability and the title, for a registered project.
    resolvePin: async (raw) => {
      const input = onlyKeys(raw, ['itemKey', 'projectId']);
      const projectId = requiredString(input, 'projectId');
      await requireProject(projectId);
      const itemKey = requiredString(input, 'itemKey');
      if (itemKey.length > MAX_PIN_ITEM_KEY_LENGTH) throw new DesignDocError('invalid', `itemKey must be at most ${MAX_PIN_ITEM_KEY_LENGTH} characters`);
      return resolvePinnedDoc(store, projectId, itemKey);
    },

    create: async (raw) => {
      const input = asInput(raw);
      const projectId = optionalString(input, 'projectId');
      const status = optionalString(input, 'status');
      if (status !== undefined && !isDocStatus(status)) throw new DesignDocError('invalid', 'unknown status');
      await requireProject(projectId);
      const detail = store.create(
        {
          title: requiredString(input, 'title'),
          summary: optionalString(input, 'summary'),
          template: optionalString(input, 'template'),
          tags: optionalStrings(input, 'tags'),
          status,
          projectId: projectId || null
        },
        UI_USER
      );
      changed(detail.id);
      return detail;
    },

    update: async (raw) => {
      const input = asInput(raw);
      if (input.entryPath !== undefined) {
        const kind = requiredKind(input);
        if (kind === 'template') {
          if (Object.keys(input).some((key) => !['doc', 'kind', 'entryPath'].includes(key))) throw new DesignDocError('invalid', 'template entry update accepts only doc, kind, entryPath');
          const doc = store.templateUpdateMeta(requiredString(input, 'doc'), { entryPath: input.entryPath }, UI_USER);
          changed(doc.id); return doc;
        }
      }
      const status = optionalString(input, 'status');
      if (status !== undefined && !isDocStatus(status)) throw new DesignDocError('invalid', 'unknown status');
      const projectId = input.projectId;
      if (projectId !== undefined && projectId !== null && typeof projectId !== 'string') {
        throw new DesignDocError('invalid', 'projectId must be a string or null');
      }
      await requireProject(projectId);
      const alternativeTo = input.alternativeTo;
      if (alternativeTo !== undefined && alternativeTo !== null && typeof alternativeTo !== 'string') {
        throw new DesignDocError('invalid', 'alternativeTo must be a string or null');
      }
      const summary = store.update(
        requiredString(input, 'doc'),
        {
          title: optionalString(input, 'title'),
          summary: optionalString(input, 'summary'),
          status,
          tags: optionalStrings(input, 'tags'),
          entryPath: optionalString(input, 'entryPath'),
          expectedRevision: optionalNumber(input, 'expectedRevision'),
          expectedHead: input.expectedHead === null ? null : optionalString(input, 'expectedHead'),
          projectId: projectId === undefined ? undefined : projectId || null,
          alternativeTo: alternativeTo === undefined ? undefined : alternativeTo || null
        },
        UI_USER
      );
      changed(summary.id);
      return summary;
    },

    /** Resolve a `doc://` link written in `fromDoc`; main re-parses; `fromDoc` is renderer-supplied, so the scope check is UX scoping, not an authorization boundary. */
    resolveCrossDocLink: (raw) => {
      const input = onlyKeys(raw, ['fromDoc', 'href']);
      const link = parseCrossDocLink(requiredString(input, 'href'));
      if (!link) return { error: 'missing-doc' };
      return resolveCrossDocTarget(store, link.docRef, link.path, { docId: requiredString(input, 'fromDoc') });
    },

    pin: (raw) => {
      const input = asInput(raw);
      if (typeof input.pinned !== 'boolean') throw new DesignDocError('invalid', 'pinned must be a boolean');
      const summary = store.setPinned(requiredString(input, 'doc'), input.pinned);
      changed(summary.id);
      return summary;
    },

    remove: (raw) => {
      removeDoc({ store, changed }, requiredString(asInput(raw), 'doc'), UI_USER);
      return { ok: true };
    },

    /** An HTML page bundled for the preview frame; `draft` renders unsaved edits. */
    renderPage: (raw) => {
      const input = asInput(raw);
      const kind = requiredKind(input);
      const draft = input.draft;
      if (draft !== undefined && typeof draft !== 'string') throw new DesignDocError('invalid', 'draft must be a string');
      if (kind === 'template') {
        const doc = store.get(requiredString(input, 'doc'), kind);
        const path = normalizeDocPath(optionalString(input, 'path') ?? doc.entryPath);
        if (fileKindOf(path) !== 'html') throw new DesignDocError('invalid', `${path} is not an HTML page`);
        if (draft !== undefined && Buffer.byteLength(draft) > MAX_TEXT_FILE_BYTES) throw new DesignDocError('limit', 'draft is too large');
        const file = store.readFile(doc.id, path, kind);
        const read = docPageReader(store, doc.id, deps.kit ?? NO_KIT, kind);
        return { docId: doc.id, path, revision: file.revision, ...bundlePage({ entryPath: path, html: draft ?? file.content, read }) };
      }
      return renderPage(store, deps.kit ?? NO_KIT, {
        doc: requiredString(input, 'doc'),
        path: optionalString(input, 'path'),
        draft
      });
    },

    /** A file a rendered page fetches, with the site kit behind `zcc-kit/`; null when the doc has none. */
    readPageFile: (raw): PageFile | null => {
      const input = asInput(raw);
      const kind = requiredKind(input);
      const doc = store.get(requiredString(input, 'doc'), kind);
      const requested = requiredString(input, 'path');
      let path: string;
      try {
        path = normalizeDocPath(requested);
      } catch {
        return null;
      }
      const file = docPageReader(store, doc.id, deps.kit ?? NO_KIT, kind)(path);
      return file ? { kind: file.kind, encoding: file.encoding, content: file.content } : null;
    },

    /** The doc as `export --out` writes it, for "Download". */
    siteFiles: (raw) => {
      const doc = store.summary(requiredString(asInput(raw), 'doc'));
      return { slug: doc.slug, files: siteFiles(store.readAllFiles(doc.id), deps.kit ?? NO_KIT) };
    },

    pageLink: (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      if (!deps.pageUrl) throw new DesignDocError('invalid', 'standalone pages are not served here');
      let path: string;
      try {
        path = normalizeDocPath(optionalString(input, 'path') ?? doc.entryPath);
      } catch (error) {
        throw new DesignDocError('invalid', (error as Error).message);
      }
      return { url: deps.pageUrl(doc.id, path) };
    },

    reportRender: (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      deps.reports?.record(doc.id, parseRenderReport(input));
      return { ok: true };
    },

    readFile: (raw) => {
      const input = asInput(raw);
      return store.readFile(requiredString(input, 'doc'), requiredString(input, 'path'), requiredKind(input));
    },

    writeFile: (raw) => {
      const input = asInput(raw);
      const content = input.content;
      if (typeof content !== 'string') throw new DesignDocError('invalid', 'content must be a string');
      const result = store.writeFile(
        requiredString(input, 'doc'),
        {
          path: requiredString(input, 'path'),
          content,
          encoding: input.encoding === 'base64' ? 'base64' : undefined,
          baseRevision: optionalNumber(input, 'baseRevision'),
          baseFileId: input.baseFileId === null ? null : optionalString(input, 'baseFileId'),
          note: optionalString(input, 'note')
        },
        UI_USER,
        requiredKind(input)
      );
      changed(result.docId);
      return result;
    },

    editFile: (raw) => {
      const input = asInput(raw);
      if (!Array.isArray(input.edits)) throw new DesignDocError('invalid', 'edits must be an array');
      const result = store.editFile(
        requiredString(input, 'doc'),
        {
          path: requiredString(input, 'path'),
          edits: input.edits as TextEdit[],
          baseRevision: optionalNumber(input, 'baseRevision'),
          baseFileId: input.baseFileId === null ? null : optionalString(input, 'baseFileId'),
          note: optionalString(input, 'note')
        },
        UI_USER,
        requiredKind(input)
      );
      changed(result.docId);
      return result;
    },

    deleteFile: (raw) => {
      const input = asInput(raw);
      const kind = requiredKind(input);
      const doc = store.get(requiredString(input, 'doc'), kind);
      store.deleteFile(doc.id, requiredString(input, 'path'), UI_USER, {
        baseRevision: optionalNumber(input, 'baseRevision'),
        baseFileId: input.baseFileId === null ? null : optionalString(input, 'baseFileId')
      }, kind);
      changed(doc.id);
      return { ok: true };
    },

    renameFile: (raw) => {
      const input = asInput(raw);
      const result = store.renameFile(
        requiredString(input, 'doc'),
        requiredString(input, 'from'),
        requiredString(input, 'to'),
        UI_USER,
        { baseRevision: optionalNumber(input, 'baseRevision'), baseFileId: input.baseFileId === null ? null : optionalString(input, 'baseFileId') },
        requiredKind(input)
      );
      changed(result.docId);
      return result;
    },

    history: (raw) => {
      const input = asInput(raw);
      return store.history(requiredString(input, 'doc'), {
        path: optionalString(input, 'path'),
        limit: optionalNumber(input, 'limit')
      }, requiredKind(input));
    },

    revision: (raw) => {
      const input = asInput(raw);
      return store.revisionContent(requiredString(input, 'doc'), input.id, requiredKind(input));
    },

    restore: (raw) => {
      const input = asInput(raw);
      const result = store.restoreRevision(requiredString(input, 'doc'), input.id, UI_USER, {
        baseRevision: optionalNumber(input, 'baseRevision'),
        baseFileId: input.baseFileId === null ? null : optionalString(input, 'baseFileId')
      }, requiredKind(input));
      changed(result.docId);
      return result;
    },

    reviewInfo: raw => store.reviewInfo(requiredString(asInput(raw), 'doc')),
    reviewAction: raw => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      const revision = optionalNumber(input, 'revision');
      if (!revision || revision < 1) throw new DesignDocError('invalid', 'A reviewed revision is required.');
      switch (requiredString(input, 'action')) {
        case 'checkpoint': store.saveCheckpoint(doc.id, requiredString(input, 'title'), revision); break;
        case 'restore': store.restoreCheckpoint(doc.id, optionalNumber(input, 'checkpoint') ?? 0, revision, UI_USER); break;
        case 'undo': {
          if (!Array.isArray(input.revisionIds) || input.revisionIds.length > MAX_HISTORY_LIMIT ||
            input.revisionIds.some(id => !Number.isSafeInteger(id))) throw new DesignDocError('invalid', 'Expected reviewed revision IDs.');
          store.undoTurn(doc.id, requiredString(input, 'turnKey'), revision, UI_USER, input.revisionIds);
          break;
        }
        case 'accept':
        case 'reject': store.decideSuggestion(doc.id, requiredString(input, 'comment'), input.action === 'accept', revision, UI_USER); break;
        default: throw new DesignDocError('invalid', 'Unknown review action.');
      }
      changed(doc.id);
      return { ok: true };
    },

    addComment: (raw) => {
      const input = asInput(raw);
      const comment = store.addComment(
        requiredString(input, 'doc'),
        { body: requiredString(input, 'body'), path: optionalString(input, 'path'), quote: optionalString(input, 'quote'), fileId: optionalString(input, 'fileId') },
        UI_USER
      );
      changed(comment.docId);
      return comment;
    },

    replyToComment: (raw) => {
      const input = asInput(raw);
      const comment = store.addReply(requiredString(input, 'doc'), input.id, requiredString(input, 'body'), UI_USER);
      changed(comment.docId);
      return comment;
    },

    setCommentStatus: (raw) => {
      const input = asInput(raw);
      const status = requiredString(input, 'status') as CommentStatus;
      const comment = store.setCommentStatus(requiredString(input, 'doc'), input.id, status, UI_USER);
      changed(comment.docId);
      return comment;
    },

    deleteComment: (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      store.deleteComment(doc.id, input.id, UI_USER);
      changed(doc.id);
      return { ok: true };
    },

    unlinkThread: (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      store.unlinkThread(doc.id, requiredString(input, 'threadId'));
      changed(doc.id);
      return { ok: true };
    },

    /**
     * "Save as design doc" on a chat message. The project comes from the
     * thread itself, never from the renderer.
     */
    createFromMessage: async (raw) => {
      const input = asInput(raw);
      const threadId = requiredString(input, 'threadId');
      const text = requiredString(input, 'text');
      const thread = await deps.sdk.threads.get({ threadId });
      if (!thread) throw new Error(`Thread ${threadId} was not found.`);
      const detail = store.createImported(
        {
          title: optionalString(input, 'title')?.trim() || titleFromMarkdown(text),
          projectId: thread.projectId ?? null,
          files: [{ path: 'README.md', content: text }]
        },
        UI_USER,
        { id: threadId, title: thread.title?.trim() || 'Agent thread' }
      );
      changed(detail.id);
      return store.summary(detail.id);
    },

    /** Start an agent thread already briefed on this doc and link it. */
    askAgent: async (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      const actionId = optionalString(input, 'action');
      const action = actionId ? agentActionById(actionId) : null;
      if (actionId && !action) throw new DesignDocError('invalid', `unknown agent action ${actionId}`);
      const prompt = optionalString(input, 'prompt')?.trim() ?? '';
      if (!action && !prompt) throw new DesignDocError('invalid', 'pick an action or write a request');
      if (prompt.length > MAX_AGENT_PROMPT_LENGTH) {
        throw new DesignDocError('invalid', `request must be at most ${MAX_AGENT_PROMPT_LENGTH} characters`);
      }
      const projectId = doc.projectId ?? (optionalString(input, 'projectId') || null);
      if (!projectId) {
        throw new DesignDocError('invalid', 'this doc is global; choose a project for the agent to run in');
      }
      if (!doc.projectId) await requireProject(projectId);
      const title = `${action ? action.label : 'Design doc'} · ${doc.title}`.slice(0, 120);
      const thread = await spawnAgent({
        projectId,
        prompt: buildAgentPrompt({ doc, action, prompt, path: optionalString(input, 'path') }),
        title,
        visibility: 'hidden',
        pluginMetadata: { designDocId: doc.id, ...(action ? { action: action.id } : {}), panelAgent: panelAgent(doc.id) }
      });
      store.linkThread(doc.id, thread.id, title, action?.id === 'review' ? 'reviewer' : 'assistant');
      changed(doc.id);
      return { threadId: thread.id, projectId };
    },

    /** Start an agent thread that exports the doc as a site, commits and pushes it to GitHub Pages. */
    publish: async (raw) => {
      const input = asInput(raw);
      const doc = store.summary(requiredString(input, 'doc'));
      let target;
      try {
        target = parsePublishTarget(input);
      } catch (error) {
        if (error instanceof PublishTargetError) throw new DesignDocError('invalid', error.message);
        throw error;
      }
      if (!store.get(doc.id).files.some((file) => file.kind === 'html')) {
        throw new DesignDocError('invalid', 'this doc has no HTML pages to publish; add an index.html first');
      }
      const projectId = doc.projectId ?? (optionalString(input, 'projectId') || null);
      if (!projectId) {
        throw new DesignDocError('invalid', 'this doc is global; choose a project for the agent to run in');
      }
      if (!doc.projectId) await requireProject(projectId);
      const title = `Publish · ${doc.title}`.slice(0, 120);
      const thread = await spawnAgent({
        projectId,
        prompt: buildPublishPrompt({ doc, target }),
        title,
        visibility: 'hidden',
        pluginMetadata: { designDocId: doc.id, action: 'publish', panelAgent: panelAgent(doc.id) }
      });
      store.linkThread(doc.id, thread.id, title, 'assistant');
      changed(doc.id);
      return { threadId: thread.id, projectId };
    }
  };
}

/** The nav panel's path (`NAV_PATH` in the app). */
const NAV_PANEL = 'design-docs';

/**
 * Agents run in the side panel of the doc's page, not the Agents list: the
 * host lists these among the panel's conversations, grounds them in the doc's
 * view, and "Open as thread" moves one to the Agents list.
 */
function panelAgent(docId: string) {
  return { panel: NAV_PANEL, view: docId };
}

export function registerRpc(zcc: Pick<ZccPluginApi, 'rpc'>, deps: RpcDeps): void {
  for (const [name, handler] of Object.entries(createRpcHandlers(deps))) {
    zcc.rpc.method(name, handler);
  }
}
