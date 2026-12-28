import { replacement, type ReviewInfo } from '../shared/review.js';
import { createHash, randomBytes } from 'node:crypto';
import { ALIAS_LIVE, DesignDocProjectRefs, FOREIGN_REF_EXISTS, MAPPED_TO_ANY, MAPPED_TO_PROJECT, MAX_FOREIGN_ID_LENGTH } from './project-refs.js';
import type { PluginDatabase, PluginKvStorage } from '@zana-ai/zcc-plugin-sdk/server';
import type { DocCounts } from '../shared/sync-diagnostics.js';
import {
  DOC_STATUSES,
  isDocStatus,
  type CommentExcerpt,
  type CommentStatus,
  type DesignDocComment,
  type DesignDocDetail,
  type DesignDocFile,
  type DesignDocFileMeta,
  type DesignDocRevision,
  type DesignDocSummary,
  type DesignDocThreadLink,
  type DocActor,
  type DocStatus,
  type RevisionOp,
  type TextEdit,
  type ThreadRole
} from '../shared/contract.js';
import {
  DEFAULT_LIST_LIMIT,
  LARGE_TEXT_FILE_BYTES,
  MAX_BINARY_FILE_BYTES,
  MAX_BINARY_REVISIONS_PER_FILE,
  MAX_COMMENTS_PER_DOC,
  MAX_COMMENT_LENGTH,
  MAX_DOC_BYTES,
  MAX_EDITS_PER_CALL,
  MAX_FILES_PER_DOC,
  MAX_HISTORY_BYTES_PER_DOC,
  MAX_HISTORY_LIMIT,
  MAX_LARGE_TEXT_REVISIONS_PER_FILE,
  MAX_LIST_LIMIT,
  MAX_NOTE_LENGTH,
  MAX_QUOTE_LENGTH,
  MAX_SUMMARY_LENGTH,
  MAX_TAGS,
  MAX_TAG_LENGTH,
  MAX_TEXT_FILE_BYTES,
  MAX_TEXT_REVISIONS_PER_FILE,
  MAX_THREAD_LINKS_PER_DOC,
  MAX_TITLE_LENGTH
} from '../shared/limits.js';
import { actorLabel, formatBytes } from '../shared/display.js';
import {
  DesignDocPathError,
  comparePaths,
  fileKindOf,
  isBinaryKind,
  normalizeDocPath
} from '../shared/paths.js';
import { DEFAULT_TEMPLATE_ID, DESIGN_DOC_TEMPLATES, renderTemplateFiles, type DesignDocTemplate } from '../shared/templates.js';
import { DESIGN_DOC_MIGRATIONS } from './schema.js';
import type { PeerOperationOrigin } from '../shared/peer-contract.js';
import { templateBundleSchema, templateInputSchema, type TemplateInput } from '../shared/template-bundle.js';
import { MAX_TEMPLATES, MAX_TEMPLATE_BUNDLE_BYTES, MAX_TEMPLATE_LABEL_LENGTH } from '../shared/limits.js';

/** Ids per SQL `IN (...)` batch, kept well under SQLite's bound-variable limit. */
const ID_CHUNK = 500;

// A development build recorded peer-sync migrations before the released navigation
// migration existed. Move that complete lineage aside so the host can apply index 2.
const LEGACY_PEER_SYNC_MIGRATION_HASHES = [
  '0e5d810d8f1a4bb65a824698f308f5974bc08a3a9da2fade6f420b7fae1523a4',
  '1772c965b891ad3733a7a09f309a446618ddf2cdfb8d1ce110a2c0931f1d9452',
  'aa5f8a86522e9269645d9cb75152b25ac056de47ec4a51b7c275e8fff2340847',
  '18dcdf7f9c7f9f11aba3cf208e1762756c22ba77200ad996ac66bd3141a0e2af',
  '3c30314de2fbe9d7cb7636a36bec1932e966921f3ab14d7280fac45261d590a5',
  'c3fbd92f3bde8ad54b4e9cda5c900ec160f595855e7916c62fba72e74bfa69a0',
  'e83e0a9271c8ff8868d43ec06cb9d40dd360fa1da2d6f7dabe2227ce8ec914a5'
] as const;

export function repairLegacyPeerSyncMigrationIndexes(db: PluginDatabase): void {
  const migrationBookExists = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_zcc_migrations'"
  ).get();
  if (!migrationBookExists) return;
  const rows = db.prepare('SELECT id, statement_hash FROM _zcc_migrations WHERE id >= 2 ORDER BY id').all() as Array<{
    id: number;
    statement_hash: string | null;
  }>;
  if (rows.length !== LEGACY_PEER_SYNC_MIGRATION_HASHES.length
    || !rows.every((row, index) => row.id === index + 2 && row.statement_hash === LEGACY_PEER_SYNC_MIGRATION_HASHES[index])) {
    return;
  }
  const shift = db.prepare('UPDATE _zcc_migrations SET id = ? WHERE id = ?');
  db.transaction(() => {
    for (const row of [...rows].reverse()) shift.run(row.id + 1, row.id);
  });
}

/** Built-ins shipped before offered ids were recorded. Frozen: never add to it; new built-ins need only a templates.ts entry. */
const LEGACY_OFFERED_BUILTINS: readonly string[] = ['technical', 'product', 'adr', 'api', 'report', 'html-design', 'blank'];
const OFFERED_KEY = 'templates.offered';

/** An agent whose thread has no title yet. Never stored over a real title. */
export const AGENT_FALLBACK_LABEL = 'Agent';
/** A terminal session (CLI Agent) calling the CLI: there is no thread to link. */
export const CLI_AGENT_LABEL = 'CLI agent';

export type DesignDocErrorCode = 'not_found' | 'conflict' | 'invalid' | 'limit';

export class DesignDocError extends Error {
  constructor(
    readonly code: DesignDocErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'DesignDocError';
  }
}

export interface ListFilter {
  /** Docs of this project plus global (project-less) docs. Omit for every doc. */
  projectId?: string | null;
  /** Only received docs whose foreign project id is not mapped to a local project. Ignores `projectId`. */
  unassigned?: boolean;
  /** Drop unassigned received docs (the complement of `unassigned`); used by the all-projects view. Ignored when `unassigned` is set. */
  excludeUnassigned?: boolean;
  query?: string;
  /** Also match `query` inside file contents. Default true; typeahead turns it off. */
  contents?: boolean;
  /** `active` hides archived docs; `all` shows everything. Default `all`. */
  status?: DocStatus | 'active' | 'all';
  limit?: number;
  /** Number of matching docs to skip before returning a page. */
  offset?: number;
}

export interface CreateDocInput {
  title: string;
  summary?: string;
  projectId?: string | null;
  tags?: string[];
  status?: DocStatus;
  template?: string;
  /** Initial files; when given they replace the template's files. */
  files?: Array<{ path: string; content: string; encoding?: 'utf8' | 'base64' }>;
  entryPath?: string;
}

export interface UpdateDocInput {
  expectedRevision?: number;
  /** Required when paired. Null explicitly asserts that no peer head exists. */
  expectedHead?: string | null;
  title?: string;
  summary?: string;
  status?: DocStatus;
  tags?: string[];
  entryPath?: string;
  projectId?: string | null;
  /** Doc id or slug this doc is an alternative to; null clears it. */
  alternativeTo?: string | null;
}

export interface WriteFileInput {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64';
  baseRevision?: number;
  baseFileId?: string | null;
  note?: string;
}

export interface WriteResult extends DesignDocFileMeta {
  docId: string;
  created: boolean;
}

export interface DesignDocMutation {
  docId: string;
  kind: string;
  payload: unknown;
  statusBefore?: DocStatus;
  statusAfter?: DocStatus;
  origin?: PeerOperationOrigin;
}

interface DocRow {
  kind: 'doc' | 'template';
  template_key: string | null;
  template_origin: string | null;
  template_order: number | null;
  id: string;
  slug: string;
  title: string;
  summary: string;
  status: string;
  project_id: string | null;
  tags: string;
  entry_path: string;
  revision: number;
  created_at: number;
  updated_at: number;
  created_by: string;
  updated_by: string;
  pinned_at: number | null;
  alternative_to: string | null;
  file_count?: number;
  project_locked?: number;
  open_comments?: number;
  head?: string | null;
  last_comment?: string | null;
}

interface FileRow {
  sync_id: string;
  doc_id: string;
  path: string;
  content: string;
  encoding: string;
  size: number;
  revision: number;
  updated_at: number;
  updated_by: string;
}

interface RevisionRow {
  turn_key?: string;
  id: number;
  doc_id: string;
  path: string;
  revision: number;
  op: string;
  content: string;
  encoding: string;
  size: number;
  note: string | null;
  renamed_from: string | null;
  actor: string;
  created_at: number;
}

interface CommentRow {
  id: string;
  doc_id: string;
  path: string | null;
  quote: string | null;
  body: string;
  author: string;
  status: string;
  created_at: number;
  resolved_at: number | null;
  parent_id: string | null;
}

interface ThreadRow {
  thread_id: string;
  title: string;
  role: string;
  last_activity_at: number;
}

const ROLE_RANK: Record<ThreadRole, number> = { assistant: 1, reviewer: 2, editor: 3, author: 4 };

/** Characters of the newest open comment carried in each summary. */
const COMMENT_EXCERPT_LENGTH = 160;

export const DOC_ONLY = `kind = 'doc'`;
export const TEMPLATE_ONLY = `kind = 'template'`;
export type DocKind = 'doc' | 'template';

const RECEIVED_PROJECT_LOCKED =
  'This doc came from a peer, so its project belongs to the peer. Use "Map to a Project…" in the Design Docs panel to file it on this machine.';

// docs-kind: allow Correlated file counts inherit the outer docs kind predicate.
const SUMMARY_COLUMNS = `d.*,
  (SELECT h.head_id FROM sync_doc_heads h WHERE h.doc_id = d.id
    AND h.repo_id = (SELECT repo_id FROM sync_repositories ORDER BY created_at LIMIT 1)) AS head,
  (SELECT COUNT(*) FROM doc_files f WHERE f.doc_id = d.id) AS file_count,
  EXISTS (SELECT 1 FROM sync_doc_references pr WHERE pr.doc_id = d.id AND pr.project_json <> 'null'
    AND json_extract(pr.project_json, '$') IS NOT d.project_id) AS project_locked,
  (SELECT COUNT(*) FROM doc_comments c WHERE c.doc_id = d.id AND c.status = 'open' AND c.parent_id IS NULL) AS open_comments,
  (SELECT json_object('body', substr(c.body, 1, ${COMMENT_EXCERPT_LENGTH}), 'author', c.author, 'at', c.created_at)
    FROM doc_comments c LEFT JOIN doc_comments p ON p.id = c.parent_id
    WHERE c.doc_id = d.id AND COALESCE(p.status, c.status) = 'open'
    ORDER BY c.created_at DESC, c.rowid DESC LIMIT 1) AS last_comment`;

export interface DesignDocStoreOptions {
  now?: () => number;
  randomId?: (prefix: string) => string;
  /** History kept per doc before the oldest snapshots go; tests lower it. */
  maxHistoryBytes?: number;
  onMutation?: (mutation: DesignDocMutation) => void;
}

export class DesignDocStore {
  private mutationDepth = 0;
  private mutationOrigin: PeerOperationOrigin = 'local-authoring';
  private pendingMutations = new Map<string, DesignDocMutation>();
  private readonly onMutation?: (mutation: DesignDocMutation) => void;
  private readonly now: () => number;
  private readonly randomId: (prefix: string) => string;
  private readonly maxHistoryBytes: number;
  /** Local-only deleted-project names and foreign-project aliases; degrades to nothing if its tables cannot be created. */
  readonly projectRefs: DesignDocProjectRefs;

  constructor(
    private readonly db: PluginDatabase,
    options: DesignDocStoreOptions = {}
  ) {
    this.onMutation = options.onMutation;
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? ((prefix) => `${prefix}${randomBytes(6).toString('hex')}`);
    this.maxHistoryBytes = options.maxHistoryBytes ?? MAX_HISTORY_BYTES_PER_DOC;
    repairLegacyPeerSyncMigrationIndexes(db);
    db.migrate(DESIGN_DOC_MIGRATIONS);
    this.projectRefs = new DesignDocProjectRefs(db, { now: this.now });
    // docs-kind: allow Startup backfill repairs file identities for both kinds without peer capture.
    db.prepare("UPDATE doc_files SET sync_id = 'f_' || lower(hex(randomblob(16))) WHERE sync_id IS NULL").run();
    // Creation APIs are synchronous. A fresh database must therefore have a registry before callers use it.
    if (this.countTemplates() === 0) this.insertMissingBuiltinTemplates();
  }

  // ── Docs ──────────────────────────────────────────────────────────────

  listTemplates(): DesignDocTemplate[] {
    return this.listTemplateRecords().map(({ docId: _docId, origin: _origin, ...template }) => template);
  }

  /** Every template with its row id and origin, from two queries however many templates exist. */
  listTemplateRecords(): Array<DesignDocTemplate & { docId: string; origin: 'builtin' | 'user' }> {
    const rows = this.db.prepare(`SELECT * FROM docs WHERE ${TEMPLATE_ONLY} ORDER BY template_order, template_key`).all() as DocRow[];
    const filesByDoc = new Map<string, Array<Pick<FileRow, 'path' | 'content' | 'encoding'>>>();
    // docs-kind: allow Files are joined to template rows only.
    const files = this.db.prepare(`SELECT f.doc_id, f.path, f.content, f.encoding FROM doc_files f JOIN docs d ON d.id = f.doc_id
      WHERE d.${TEMPLATE_ONLY} ORDER BY f.path`).all() as Array<Pick<FileRow, 'path' | 'content' | 'encoding'> & { doc_id: string }>;
    for (const file of files) {
      const list = filesByDoc.get(file.doc_id) ?? [];
      list.push(file);
      filesByDoc.set(file.doc_id, list);
    }
    return rows.map((row) => ({
      ...this.templateOf(row, filesByDoc.get(row.id) ?? []),
      docId: row.id,
      origin: row.template_origin?.startsWith('builtin:') ? 'builtin' as const : 'user' as const
    }));
  }

  templateNew(input: unknown, actor: DocActor): DesignDocDetail {
    const raw = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    return this.db.transaction(() => this.insertTemplate(sanitizeTemplateInput({
      key: this.randomId('custom_'), label: raw.label ?? 'New template', description: raw.description ?? '',
      entryPath: raw.entryPath ?? 'README.md', files: raw.files ?? [{ path: 'README.md', content: '# {{title}}\n\n{{summary}}\n' }]
    }), actor));
  }

  templateDuplicate(ref: unknown, actor: DocActor): DesignDocDetail {
    const source = this.toTemplate(this.requireTemplate(ref));
    return this.db.transaction(() => this.insertTemplate(sanitizeTemplateInput({
      ...source, key: this.randomId('custom_'), label: this.uniqueCopyName(source.label), description: source.description
    }), actor));
  }

  templateFromDoc(ref: unknown, actor: DocActor): DesignDocDetail {
    const doc = this.get(ref);
    return this.db.transaction(() => this.insertTemplate(sanitizeTemplateInput({
      key: this.randomId('custom_'), label: this.uniqueCopyName(doc.title), description: doc.summary,
      entryPath: doc.entryPath, files: this.readAllFiles(doc.id)
    }), actor));
  }

  templateUpdateMeta(ref: unknown, patch: unknown, actor: DocActor): DesignDocDetail {
    const row = this.requireTemplate(ref);
    const raw = patch && typeof patch === 'object' ? patch as Record<string, unknown> : {};
    if (Object.keys(raw).some((key) => !['label', 'description', 'entryPath'].includes(key))) {
      throw new DesignDocError('invalid', 'template metadata accepts only label, description, entryPath');
    }
    const sanitized = sanitizeTemplateInput({ ...this.toTemplate(row), key: row.template_key,
      label: raw.label ?? row.title, description: raw.description ?? row.summary, entryPath: raw.entryPath ?? row.entry_path });
    this.db.prepare(`UPDATE docs SET title = ?, summary = ?, entry_path = ?, revision = revision + 1,
      updated_at = ?, updated_by = ? WHERE ${TEMPLATE_ONLY} AND id = ?`)
      .run(sanitized.label, sanitized.description, sanitized.entryPath, this.now(), JSON.stringify(actor), row.id);
    return this.get(row.id, 'template');
  }

  templateDelete(ref: unknown): void {
    this.db.transaction(() => {
      const row = this.requireTemplate(ref);
      if (this.countTemplates() <= 1) throw new DesignDocError('invalid', 'cannot delete the last template');
      this.deleteTemplateRows(row.id);
    });
  }

  templatesRestoreBuiltins(): DesignDocTemplate[] {
    this.insertMissingBuiltinTemplates();
    return this.listTemplates();
  }

  /** `unbounded` skips the size cap: purge compares against the full bundle, which may exceed what a user can import. */
  templatesExport(keys?: string[], unbounded = false): string {
    const templates = keys === undefined ? this.listTemplates() : [...new Set(keys)].map((key) => this.toTemplate(this.requireTemplate(key)));
    const text = JSON.stringify({ kind: 'zcc-design-doc-templates', version: 1,
      templates: templates.map(({ id, ...template }) => ({ ...template, key: id })) }, null, 2);
    if (!unbounded && Buffer.byteLength(text) > MAX_TEMPLATE_BUNDLE_BYTES) throw new DesignDocError('limit', 'template bundle is too large');
    return text;
  }

  templatesImport(text: unknown, actor: DocActor): DesignDocDetail[] {
    return this.templatesImportReport(text, actor).imported;
  }

  /**
   * Templates are identified by content, not key or label: an incoming template whose content digest matches an existing
   * template (or an earlier bundle entry) is skipped, so export-then-import is a no-op. Different content under a taken key
   * is added as a renamed copy.
   */
  templatesImportReport(text: unknown, actor: DocActor): { imported: DesignDocDetail[]; skipped: number } {
    if (typeof text !== 'string') throw new DesignDocError('invalid', 'bundleText must be a string');
    if (Buffer.byteLength(text) > MAX_TEMPLATE_BUNDLE_BYTES) throw new DesignDocError('limit', 'template bundle is too large');
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new DesignDocError('invalid', 'malformed template bundle JSON'); }
    const parsed = templateBundleSchema.safeParse(value);
    if (!parsed.success) throw new DesignDocError('invalid', parsed.error.message);
    const templates = parsed.data.templates.map(sanitizeTemplateInput);
    return this.db.transaction(() => {
      const known = new Set(this.listTemplates().map(templateDigest));
      const imported: DesignDocDetail[] = [];
      let skipped = 0;
      for (let template of templates) {
        const digest = templateDigest(template);
        if (known.has(digest)) { skipped++; continue; }
        known.add(digest);
        if (this.templateByKey(template.key)) template = { ...template, key: this.randomId('custom_'), label: this.uniqueCopyName(template.label) };
        imported.push(this.insertTemplate(template, actor));
      }
      return { imported, skipped };
    });
  }

  purgeTemplates(expectedBundle: string): void {
    this.db.transaction(() => {
      if (this.templatesExport(undefined, true) !== expectedBundle) throw new DesignDocError('conflict', 'templates changed during export; retry purge');
      for (const row of this.db.prepare(`SELECT id FROM docs WHERE ${TEMPLATE_ONLY}`).all() as Array<{ id: string }>) this.deleteTemplateRows(row.id);
    });
  }

  private uniqueCopyName(label: string): string {
    const labels = new Set((this.db.prepare(`SELECT title FROM docs WHERE ${TEMPLATE_ONLY}`).all() as Array<{ title: string }>).map((row) => row.title));
    for (let index = 1; ; index++) {
      const suffix = index === 1 ? ' (copy)' : ` (copy ${index})`;
      const candidate = label.slice(0, MAX_TEMPLATE_LABEL_LENGTH - suffix.length) + suffix;
      if (!labels.has(candidate)) return candidate;
    }
  }

  private insertTemplate(input: ReturnType<typeof sanitizeTemplateInput>, actor: DocActor): DesignDocDetail {
    if (this.countTemplates() >= 1000) throw new DesignDocError('limit', 'template capacity reached');
    const id = this.randomId('ddt_'), at = this.now(), actorJson = JSON.stringify(actor);
    const order = (this.db.prepare(`SELECT COALESCE(MAX(template_order), -1) + 1 AS n FROM docs WHERE ${TEMPLATE_ONLY}`).get() as { n: number }).n;
    this.db.prepare(`INSERT INTO docs (id, slug, title, summary, status, tags, entry_path, created_at, updated_at,
      created_by, updated_by, kind, template_key, template_order)
      VALUES (?, ?, ?, ?, 'draft', '[]', ?, ?, ?, ?, ?, 'template', ?, ?)`)
      .run(id, this.uniqueSlug(id), input.label, input.description, input.entryPath, at, at, actorJson, actorJson, input.key, order);
    for (const file of input.files) {
      this.insertFile(id, file, 1, at, actorJson);
      this.recordRevision(id, file.path, 1, 'create', file, actorJson, at);
    }
    return this.get(id, 'template');
  }

  // docs-kind: id-checked
  private deleteTemplateRows(id: string): void {
    this.requireTemplate(id);
    for (const table of ['doc_files', 'doc_revisions', 'doc_comments', 'doc_threads', 'sync_file_generations', 'sync_file_identity_generations']) {
      this.db.prepare(`DELETE FROM ${table} WHERE doc_id = ?`).run(id);
    }
    this.db.prepare(`DELETE FROM docs WHERE ${TEMPLATE_ONLY} AND id = ?`).run(id);
  }

  templateByKey(key: unknown): DesignDocTemplate | null {
    if (typeof key !== 'string' || !key.trim()) return null;
    const row = this.db.prepare(`SELECT * FROM docs WHERE ${TEMPLATE_ONLY} AND template_key = ?`).get(key.trim()) as DocRow | undefined;
    return row ? this.toTemplate(row) : null;
  }

  /**
   * Offers each built-in once per install: any id in DESIGN_DOC_TEMPLATES not yet recorded as offered is inserted
   * (if absent) and then recorded. Later releases add a built-in by adding a templates.ts entry; a template the
   * user deleted stays deleted because its id is already recorded.
   */
  async seedBuiltinTemplates(kv: Pick<PluginKvStorage, 'get' | 'set'>): Promise<void> {
    let offered = await kv.get<string[]>(OFFERED_KEY);
    if (!Array.isArray(offered)) offered = (await kv.get<boolean>('templates.seed.v1')) ? [...LEGACY_OFFERED_BUILTINS] : [];
    if (this.countTemplates() === 0) offered = [];
    const seen = new Set(offered);
    const fresh = new Set(DESIGN_DOC_TEMPLATES.map((template) => template.id).filter((id) => !seen.has(id)));
    if (fresh.size > 0) this.insertMissingBuiltinTemplates(fresh);
    await kv.set(OFFERED_KEY, [...new Set([...offered, ...DESIGN_DOC_TEMPLATES.map((template) => template.id)])]);
  }

  private countTemplates(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS count FROM docs WHERE ${TEMPLATE_ONLY}`).get() as { count: number }).count;
  }

  private insertMissingBuiltinTemplates(only?: ReadonlySet<string>): void {
    const actor = JSON.stringify({ kind: 'user', label: 'Zana', threadId: null } satisfies DocActor);
    const at = this.now();
    this.db.transaction(() => {
      for (const [order, template] of DESIGN_DOC_TEMPLATES.entries()) {
        if (only && !only.has(template.id)) continue;
        const origin = `builtin:${template.id}`;
        // docs-kind: allow Template registry insert is template-only by literal kind value.
        const exists = this.db.prepare(`SELECT 1 FROM docs WHERE ${TEMPLATE_ONLY} AND template_origin = ?`).get(origin);
        if (exists) continue;
        if (this.countTemplates() >= 1000) throw new DesignDocError('limit', 'template capacity reached');
        const id = this.randomId('ddt_');
        const key = this.templateByKey(template.id) ? this.randomId('builtin_') : template.id;
        const { files: prepared, entryPath } = sanitizeTemplateInput({ key, label: template.label, description: template.description,
          entryPath: template.entryPath ?? defaultEntryPath(template.files), files: template.files });
        this.db.prepare(
          `INSERT INTO docs (id, slug, title, summary, status, project_id, tags, entry_path, revision,
            created_at, updated_at, created_by, updated_by, kind, template_key, template_origin, template_order)
           VALUES (?, ?, ?, ?, 'draft', NULL, '[]', ?, 1, ?, ?, ?, ?, 'template', ?, ?, ?)`
        ).run(id, this.uniqueSlug(`template-${template.id}`), template.label, template.description, entryPath, at, at, actor, actor, key, origin, order);
        for (const file of prepared) this.insertFile(id, file, 1, at, actor);
      }
    });
  }

  private listWhere(filter: ListFilter): { where: string[]; params: unknown[] } {
    const where: string[] = [`d.${DOC_ONLY}`];
    const params: unknown[] = [];
    const aliases = this.projectRefs.available;
    if (filter.unassigned) {
      where.push(`d.project_id IS NULL AND ${FOREIGN_REF_EXISTS}${aliases ? ` AND NOT ${MAPPED_TO_ANY}` : ''}`);
    } else if (filter.projectId !== undefined) {
      if (filter.projectId === null) {
        // Genuinely global: no project and no foreign project reference.
        where.push(`d.project_id IS NULL AND NOT ${FOREIGN_REF_EXISTS}`);
      } else {
        where.push(`(d.project_id = ? OR (d.project_id IS NULL AND (NOT ${FOREIGN_REF_EXISTS}${aliases ? ` OR ${MAPPED_TO_PROJECT}` : ''})))`);
        params.push(filter.projectId);
        if (aliases) params.push(filter.projectId);
      }
    }
    if (filter.excludeUnassigned && !filter.unassigned) {
      where.push(`NOT (d.project_id IS NULL AND ${FOREIGN_REF_EXISTS}${aliases ? ` AND NOT ${MAPPED_TO_ANY}` : ''})`);
    }
    const status = filter.status ?? 'all';
    if (status === 'active') where.push(`d.status <> 'archived'`);
    else if (status !== 'all') {
      if (!isDocStatus(status)) throw new DesignDocError('invalid', `unknown status ${JSON.stringify(status)}`);
      where.push('d.status = ?');
      params.push(status);
    }
    const query = typeof filter.query === 'string' ? filter.query.trim() : '';
    if (query) {
      // LIKE ignores ASCII case by itself. Keep the query as typed: lowercasing
      // it in JS would miss "Été", which SQLite cannot fold.
      const like = `%${escapeLike(query)}%`;
      // docs-kind: allow Correlated content search inherits list's outer doc-only predicate.
      const contents =
        filter.contents === false
          ? ''
          : ` OR EXISTS (SELECT 1 FROM doc_files f WHERE f.doc_id = d.id AND f.encoding = 'utf8'
          AND f.content LIKE ? ESCAPE '\\')`;
      where.push(`(d.title LIKE ? ESCAPE '\\' OR d.summary LIKE ? ESCAPE '\\'
        OR d.slug LIKE ? ESCAPE '\\' OR d.tags LIKE ? ESCAPE '\\'${contents})`);
      params.push(like, like, like, like);
      if (contents) params.push(like);
    }
    return { where, params };
  }

  count(filter: ListFilter = {}): number {
    const { where, params } = this.listWhere(filter);
    // docs-kind: allow The WHERE list always starts with d.DOC_ONLY.
    return (this.db.prepare(`SELECT COUNT(*) AS count FROM docs d WHERE ${where.join(' AND ')}`).get(...params) as { count: number }).count;
  }

  /**
   * One total over every project and status (archived and unmapped included), so two synced computers show the same
   * number, with the unmapped docs counted in it and again on their own (R10).
   */
  counts(): DocCounts {
    const byStatus: Record<string, number> = Object.fromEntries(DOC_STATUSES.map((status) => [status, 0]));
    // docs-kind: allow The WHERE list always starts with d.DOC_ONLY.
    for (const row of this.db.prepare(`SELECT d.status AS status, COUNT(*) AS n FROM docs d WHERE d.${DOC_ONLY} GROUP BY d.status`).all() as Array<{ status: string; n: number }>) {
      byStatus[row.status] = row.n;
    }
    const byProject: Record<string, number> = {};
    // docs-kind: allow The WHERE list always starts with d.DOC_ONLY.
    for (const row of this.db.prepare(`SELECT d.project_id AS id, COUNT(*) AS n FROM docs d WHERE d.${DOC_ONLY} AND d.project_id IS NOT NULL GROUP BY d.project_id`).all() as Array<{ id: string; n: number }>) {
      byProject[row.id] = row.n;
    }
    return { total: Object.values(byStatus).reduce((sum, n) => sum + n, 0), byStatus, byProject, unmapped: this.count({ unassigned: true, status: 'all' }) };
  }

  list(filter: ListFilter = {}): DesignDocSummary[] {
    const { where, params } = this.listWhere(filter);
    const aliases = this.projectRefs.available;
    const limit = clampLimit(filter.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    const offset = clampOffset(filter.offset);
    // docs-kind: allow The WHERE list always starts with d.DOC_ONLY.
    const sql = `SELECT ${SUMMARY_COLUMNS} FROM docs d
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY d.updated_at DESC, d.id LIMIT ? OFFSET ?`;
    const rows = this.db.prepare(sql).all(...params, limit, offset) as DocRow[];
    const mapped = aliases ? this.aliasedProjects(rows.filter((row) => row.project_id === null).map((row) => row.id)) : new Map<string, string>();
    const foreign = filter.unassigned && aliases ? this.foreignProjectIds(rows.map((row) => row.id)) : new Map<string, string>();
    return rows.map((row) => {
      const summary = toSummary(row);
      const local = mapped.get(row.id);
      const base = local ? { ...summary, projectId: local } : summary;
      const foreignId = foreign.get(row.id);
      return foreignId === undefined ? base : { ...base, foreignProjectId: foreignId };
    });
  }

  /** Foreign project id per received doc, for grouping unassigned lists. Non-string or oversized ids are dropped. */
  private foreignProjectIds(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (let index = 0; index < ids.length; index += ID_CHUNK) {
      const chunk = ids.slice(index, index + ID_CHUNK);
      const rows = this.db.prepare(`SELECT r.doc_id AS id, json_extract(r.project_json, '$') AS fid FROM sync_doc_references r
        WHERE r.project_json <> 'null' AND r.doc_id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ id: string; fid: unknown }>;
      for (const row of rows) {
        if (typeof row.fid === 'string' && row.fid.length > 0 && row.fid.length <= MAX_FOREIGN_ID_LENGTH) out.set(row.id, row.fid);
      }
    }
    return out;
  }

  /** Effective project of received docs: the local project their foreign id is mapped to. */
  private aliasedProjects(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (let index = 0; index < ids.length; index += ID_CHUNK) {
      const chunk = ids.slice(index, index + ID_CHUNK);
      const rows = this.db.prepare(`SELECT r.doc_id AS id, a.local_project_id AS local FROM sync_doc_references r
        JOIN dd_project_aliases a ON a.foreign_project_id = json_extract(r.project_json, '$')
        WHERE ${ALIAS_LIVE} AND r.doc_id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ id: string; local: string }>;
      for (const row of rows) out.set(row.id, row.local);
    }
    return out;
  }

  /** Look up a doc by id or slug; `null` when absent. */
  find(ref: unknown): DesignDocSummary | null {
    const row = this.findRow(ref);
    return row ? toSummary(row) : null;
  }

  /**
   * Where a doc sits for visibility checks, computed by id (no list scan, no row cap): its own project,
   * else the local project its foreign id is mapped to. `global` docs have neither a project nor a
   * foreign reference; `unassigned` received docs have a foreign reference and no live mapping.
   * Null for an unknown id or a template.
   */
  scopeOf(id: string): { projectId: string | null; global: boolean; unassigned: boolean } | null {
    const row = this.db.prepare(`SELECT project_id FROM docs WHERE ${DOC_ONLY} AND id = ?`).get(id) as { project_id: string | null } | undefined;
    if (!row) return null;
    if (row.project_id !== null) return { projectId: row.project_id, global: false, unassigned: false };
    const ref = this.db.prepare(`SELECT project_json FROM sync_doc_references WHERE doc_id = ?`).get(id) as { project_json: string } | undefined;
    if (!ref || ref.project_json === 'null') return { projectId: null, global: true, unassigned: false };
    const local = this.projectRefs.available ? this.aliasedProjects([id]).get(id) : undefined;
    return local ? { projectId: local, global: false, unassigned: false } : { projectId: null, global: false, unassigned: true };
  }

  /** Like `find`, but throws a `not_found` error the agent can act on. */
  summary(ref: unknown): DesignDocSummary {
    return toSummary(this.requireRow(ref));
  }

  // docs-kind: id-checked
  get(ref: unknown, kind: DocKind = 'doc'): DesignDocDetail {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const files = (
      this.db
        .prepare(
          'SELECT doc_id, sync_id, path, encoding, size, revision, updated_at, updated_by FROM doc_files WHERE doc_id = ?'
        )
        .all(row.id) as FileRow[]
    )
      .map(toFileMeta)
      .sort((a, b) => comparePaths(a.path, b.path));
    const comments = toComments(
      this.db.prepare('SELECT * FROM doc_comments WHERE doc_id = ? ORDER BY created_at, rowid').all(row.id) as CommentRow[]
    );
    const threads = (
      this.db
        .prepare(
          'SELECT thread_id, title, role, last_activity_at FROM doc_threads WHERE doc_id = ? ORDER BY last_activity_at DESC'
        )
        .all(row.id) as ThreadRow[]
    ).map(toThreadLink);
    return { ...toSummary(row), files, comments, threads };
  }

  create(input: CreateDocInput, actor: DocActor, origin: 'local-authoring' | 'import' = 'local-authoring'): DesignDocDetail {
    const title = cleanTitle(input.title);
    const summary = cleanSummary(input.summary ?? '');
    const tags = cleanTags(input.tags ?? []);
    const status = input.status ?? 'draft';
    if (!isDocStatus(status)) throw new DesignDocError('invalid', `unknown status ${JSON.stringify(status)}`);

    let files: Array<{ path: string; content: string; encoding?: 'utf8' | 'base64' }>;
    let templateEntry: string | undefined;
    if (input.files && input.files.length > 0) {
      files = input.files;
    } else {
      const template = input.template !== undefined ? this.templateByKey(input.template)
        : this.templateByKey(DEFAULT_TEMPLATE_ID) ?? this.listTemplates()[0];
      if (!template) {
        throw new DesignDocError('invalid', `unknown template ${JSON.stringify(input.template)}`);
      }
      files = renderTemplateFiles(template, { title, summary });
      templateEntry = template.entryPath;
    }
    if (files.length > MAX_FILES_PER_DOC) {
      throw new DesignDocError('limit', `a design doc holds at most ${MAX_FILES_PER_DOC} files`);
    }
    const prepared = files.map((file) => prepareContent(file.path, file.content, file.encoding));
    const seen = new Set<string>();
    for (const file of prepared) {
      const key = file.path.toLowerCase();
      if (seen.has(key)) throw new DesignDocError('invalid', `duplicate file path ${file.path}`);
      seen.add(key);
    }
    const total = prepared.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_DOC_BYTES) {
      throw new DesignDocError('limit', `a design doc holds at most ${formatBytes(MAX_DOC_BYTES)}`);
    }
    // A site opens on its home page; a written doc on its README.
    const entryPath = input.entryPath
      ? normalizePath(input.entryPath)
      : (templateEntry ??
        prepared.find((file) => file.path.toLowerCase() === 'readme.md')?.path ??
        prepared.find((file) => file.path.toLowerCase() === 'index.html')?.path ??
        prepared.find((file) => fileKindOf(file.path) === 'markdown')?.path ??
        prepared[0]!.path);
    if (!prepared.some((file) => file.path === entryPath)) {
      throw new DesignDocError('invalid', `entryPath ${entryPath} is not one of the doc's files`);
    }

    const id = this.randomId('dd_');
    const at = this.now();
    const actorJson = JSON.stringify(actor);
    this.db.transaction(() => {
      const slug = this.uniqueSlug(slugify(title));
      this.db
        .prepare(
          `INSERT INTO docs (id, slug, title, summary, status, project_id, tags, entry_path, revision,
            created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
        )
        .run(
          id,
          slug,
          title,
          summary,
          status,
          input.projectId ?? null,
          JSON.stringify(tags),
          entryPath,
          at,
          at,
          actorJson,
          actorJson
        );
      for (const file of prepared) {
        this.insertFile(id, file, 1, at, actorJson);
        this.recordRevision(id, file.path, 1, 'create', file, actorJson, at, { note: 'Created' });
      }
      if (actor.threadId) this.linkThreadRow(id, actor.threadId, actor.label, 'author', at);
      this.notifyMutation({ docId: id, kind: 'create', payload: null, statusAfter: status, origin });
    });
    return this.get(id);
  }

  // docs-kind: id-checked
  private toTemplate(row: DocRow): DesignDocTemplate {
    this.requireTemplate(row.id);
    const files = this.db.prepare('SELECT path, content, encoding FROM doc_files WHERE doc_id = ? ORDER BY path').all(row.id) as Array<Pick<FileRow, 'path' | 'content' | 'encoding'>>;
    return this.templateOf(row, files);
  }

  private templateOf(row: DocRow, files: Array<Pick<FileRow, 'path' | 'content' | 'encoding'>>): DesignDocTemplate {
    return {
      id: row.template_key!,
      label: row.title,
      description: row.summary,
      files: files.map((file) => ({ path: file.path, content: file.content, ...(file.encoding === 'base64' ? { encoding: 'base64' as const } : {}) })),
      entryPath: row.entry_path
    };
  }

  /** Trusted server import paths use one aggregate boundary, never renderer origin flags. */
  importFiles(ref: unknown, files: WriteFileInput[], actor: DocActor, entryPath?: string): WriteResult[] {
    return this.aggregate(() => {
      const expectedHead = this.summary(ref).head;
      const results = this.writeFiles(ref, files, actor);
      if (entryPath !== undefined) this.update(ref, { entryPath, expectedHead }, actor);
      return results;
    }, 'import');
  }

  createImported(input: CreateDocInput, actor: DocActor, thread?: { id: string; title: string }): DesignDocDetail {
    return this.aggregate(() => {
      const doc = this.create(input, actor, 'import');
      if (thread) this.linkThread(doc.id, thread.id, thread.title, 'assistant');
      return this.get(doc.id);
    }, 'import');
  }

  update(ref: unknown, patch: UpdateDocInput, actor: DocActor): DesignDocSummary {
    const row = this.requireRow(ref);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      params.push(cleanTitle(patch.title));
    }
    if (patch.summary !== undefined) {
      sets.push('summary = ?');
      params.push(cleanSummary(patch.summary));
    }
    if (patch.status !== undefined) {
      if (!isDocStatus(patch.status)) {
        throw new DesignDocError('invalid', `unknown status ${JSON.stringify(patch.status)}`);
      }
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.tags !== undefined) {
      sets.push('tags = ?');
      params.push(JSON.stringify(cleanTags(patch.tags)));
    }
    if (patch.entryPath !== undefined) {
      const entryPath = normalizePath(patch.entryPath);
      if (!this.fileRow(row.id, entryPath)) {
        throw new DesignDocError('invalid', `entryPath ${entryPath} is not one of the doc's files`);
      }
      sets.push('entry_path = ?');
      params.push(entryPath);
    }
    // Setting the project it already has is a no-op; it must not rewrite the replicated project reference either.
    // A mapped received doc lists under its local project while its own binding stays null; a client echoing
    // that listed project back with an edit is not asking to move it.
    const echoesMapping = patch.projectId !== undefined && row.project_id === null && patch.projectId === this.scopeOf(row.id)?.projectId;
    const moveProject = patch.projectId !== undefined && patch.projectId !== row.project_id && !echoesMapping;
    if (moveProject) {
      sets.push('project_id = ?');
      params.push(patch.projectId);
    }
    // alternative_to is local list navigation (like pinned_at): it is not a replicated semantic change.
    if (patch.alternativeTo !== undefined) {
      sets.push('alternative_to = ?');
      params.push(patch.alternativeTo === null ? null : this.alternativeTarget(row, patch.alternativeTo));
    }
    this.db.transaction(() => {
      const before = this.requireRow(row.id);
      // Local-only navigation (alternativeTo) never replicates, so it needs no peer head; any other field does.
      const replicated = sets.some((set) => !set.startsWith('alternative_to ='));
      if (replicated && this.isPaired() && patch.expectedHead === undefined) {
        throw new DesignDocError('conflict', 'expectedHead is required for paired metadata updates; re-read the doc');
      }
      if (patch.expectedHead !== undefined) {
        if (patch.expectedHead !== null && (typeof patch.expectedHead !== 'string' || !patch.expectedHead.trim())) {
          throw new DesignDocError('invalid', 'expectedHead must be a non-empty string or null');
        }
        if (patch.expectedHead !== (before.head ?? null)) {
          throw new DesignDocError('conflict', 'design doc head changed; re-read the doc before updating metadata');
        }
      }
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== before.revision) {
        throw new DesignDocError('conflict', 'Document changed. Review the latest revision before approving.');
      }
      // A same-value projectId alongside other fields is an echo and is ignored; a bare project request is a move attempt.
      const bareMove = patch.projectId !== undefined && Object.entries(patch)
        .every(([key, value]) => key === 'projectId' || key === 'expectedHead' || value === undefined);
      if ((moveProject || bareMove) && this.isReceivedProjectLocked(row.id)) {
        throw new DesignDocError('invalid', RECEIVED_PROJECT_LOCKED);
      }
      if (sets.length === 0) return;
      const references = this.db.prepare('SELECT project_json FROM sync_doc_references WHERE doc_id = ?')
        .get(row.id) as { project_json: string } | undefined;
      const projectReferenceChanged = moveProject && references && JSON.parse(references.project_json) !== patch.projectId;
      this.db.prepare(`UPDATE docs SET ${sets.join(', ')} WHERE ${DOC_ONLY} AND id = ?`).run(...params, row.id);
      if (moveProject) this.db.prepare('UPDATE sync_doc_references SET project_json = ? WHERE doc_id = ?')
        .run(JSON.stringify(patch.projectId), row.id);
      const after = this.requireRow(row.id);
      const semanticChange = !!projectReferenceChanged || ['title', 'summary', 'status', 'tags', 'entry_path', 'project_id'].some((key) =>
        before[key as keyof DocRow] !== after[key as keyof DocRow]);
      if (patch.status === 'approved') {
        this.db.prepare('INSERT OR REPLACE INTO review_approvals VALUES (?,?,?)')
          .run(row.id, before.revision, this.reviewSignature(row.id));
      } else if (patch.status) {
        this.db.prepare('DELETE FROM review_approvals WHERE doc_id=?').run(row.id);
      }
      if (!semanticChange && this.isPaired()) return;
      this.touch(row.id, actor);
      if (semanticChange) this.notifyMutation({ docId: row.id, kind: 'update', payload: null,
        statusBefore: before.status as DocStatus, statusAfter: after.status as DocStatus });
    });
    return toSummary(this.requireRow(row.id));
  }

  /**
   * True when the doc's logical project (as replicated from a peer) is foreign to this machine's binding:
   * moving it would rewrite the peer's project. Locally created docs and docs whose binding equals the
   * logical project are movable.
   */
  isReceivedProjectLocked(docId: string): boolean {
    const row = this.db.prepare(`SELECT d.project_id AS project_id, r.project_json AS project_json FROM docs d
      JOIN sync_doc_references r ON r.doc_id = d.id WHERE d.${DOC_ONLY} AND d.id = ?`).get(docId) as { project_id: string | null; project_json: string } | undefined;
    if (!row) return false;
    const logical = JSON.parse(row.project_json) as string | null;
    return logical !== null && logical !== row.project_id;
  }

  /** Pin a doc to the top of the list, or unpin it. Not an edit: revision and "updated" stay put. */
  setPinned(ref: unknown, pinned: boolean): DesignDocSummary {
    const row = this.requireRow(ref);
    if (pinned !== (row.pinned_at !== null)) {
      this.db.prepare(`UPDATE docs SET pinned_at = ? WHERE ${DOC_ONLY} AND id = ?`).run(pinned ? this.now() : null, row.id);
    }
    return toSummary(this.requireRow(row.id));
  }

  /**
   * Delete a doc with its files, history, comments and thread links. While paired, the `delete-doc` mutation
   * (same transaction, after the rows are gone) records a sync tombstone that deletes it on paired computers too.
   */
  // docs-kind: id-checked
  remove(ref: unknown, actor: DocActor = { kind: 'user', label: 'You', threadId: null }): void {
    const row = this.requireRow(ref);
    // Without a sync observer no tombstone is recorded, so a paired delete would silently resurrect on the next sync.
    if (!this.onMutation && this.isPaired()) throw new DesignDocError('conflict', 'Paired design docs cannot be deleted while sync capture is unavailable.');
    this.db.transaction(() => {
      this.db.prepare(`UPDATE docs SET alternative_to = NULL WHERE ${DOC_ONLY} AND alternative_to = ?`).run(row.id);
      for (const table of ['doc_files', 'doc_revisions', 'doc_comments', 'doc_threads', 'sync_doc_references', 'sync_history_order']) {
        this.db.prepare(`DELETE FROM ${table} WHERE doc_id = ?`).run(row.id);
      }
      this.db.prepare(`DELETE FROM docs WHERE ${DOC_ONLY} AND id = ?`).run(row.id);
      this.notifyMutation({ docId: row.id, kind: 'delete-doc', payload: { actor } });
    });
  }

  /** True when this database is in a sync group, so a delete also reaches paired computers. */
  isPaired(): boolean {
    return !!this.db.prepare('SELECT 1 FROM sync_repositories WHERE group_id IS NOT NULL AND roster_epoch > 0 LIMIT 1').get();
  }

  // ── Files ─────────────────────────────────────────────────────────────

  readFile(ref: unknown, rawPath: unknown, kind: DocKind = 'doc'): DesignDocFile {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const path = normalizePath(rawPath);
    const file = this.fileRow(row.id, path);
    if (!file) throw this.missingFile(row.id, path);
    return { ...toFileMeta(file), content: file.content, encoding: file.encoding === 'base64' ? 'base64' : 'utf8' };
  }

  /** Every file with content, sorted, for bundles and exports. */
  // docs-kind: id-checked
  readAllFiles(ref: unknown, kind: DocKind = 'doc'): DesignDocFile[] {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    return (this.db.prepare('SELECT * FROM doc_files WHERE doc_id = ?').all(row.id) as FileRow[])
      .map((file) => ({
        ...toFileMeta(file),
        content: file.content,
        encoding: file.encoding === 'base64' ? ('base64' as const) : ('utf8' as const)
      }))
      .sort((a, b) => comparePaths(a.path, b.path));
  }

  // docs-kind: id-checked
  writeFile(ref: unknown, input: WriteFileInput, actor: DocActor, kind: DocKind = 'doc'): WriteResult {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const prepared = prepareContent(input.path, input.content, input.encoding);
    const note = cleanNote(input.note);
    return this.db.transaction(() => {
      const existing = this.fileRow(row.id, prepared.path);
      checkBaseRevision(prepared.path, existing, input.baseRevision, input.baseFileId);
      if (!existing) this.assertCanAdd(row.id, prepared.path);
      this.assertDocBudget(row.id, prepared.size - (existing?.size ?? 0));
      const at = this.now();
      const actorJson = JSON.stringify(actor);
      let revision: number;
      if (existing) {
        if (existing.content === prepared.content && existing.encoding === prepared.encoding) {
          return { ...toFileMeta(existing), docId: row.id, created: false };
        }
        revision = existing.revision + 1;
        this.db
          .prepare(
            `UPDATE doc_files SET content = ?, encoding = ?, size = ?, revision = ?, updated_at = ?, updated_by = ?
              WHERE doc_id = ? AND path = ?`
          )
          .run(prepared.content, prepared.encoding, prepared.size, revision, at, actorJson, row.id, prepared.path);
      } else {
        revision = this.nextRevisionFor(row.id, prepared.path);
        this.insertFile(row.id, prepared, revision, at, actorJson);
      }
      this.recordRevision(row.id, prepared.path, revision, existing ? 'write' : 'create', prepared, actorJson, at, {
        note
      });
      this.touch(row.id, actor, at);
      if (row.kind === 'doc' && actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'editor', at);
      this.notifyMutation({ docId: row.id, kind: existing ? 'write' : 'create-file', payload: null });
      const meta = toFileMeta(this.fileRow(row.id, prepared.path)!);
      return { ...meta, docId: row.id, created: !existing };
    });
  }

  /** Several files as one change: every write lands, or none does. */
  writeFiles(ref: unknown, files: WriteFileInput[], actor: DocActor): WriteResult[] {
    const row = this.requireRow(ref);
    return this.aggregate(() => files.map((file) => this.writeFile(row.id, file, actor)));
  }

  /** Exact-match string edits, applied in order — the same contract as an agent Edit tool. */
  editFile(
    ref: unknown,
    input: { path: string; edits: TextEdit[]; baseRevision?: number; baseFileId?: string | null; note?: string },
    actor: DocActor,
    kind: DocKind = 'doc'
  ): WriteResult {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const path = normalizePath(input.path);
    if (!Array.isArray(input.edits) || input.edits.length === 0) {
      throw new DesignDocError('invalid', 'edits must be a non-empty array');
    }
    if (input.edits.length > MAX_EDITS_PER_CALL) {
      throw new DesignDocError('limit', `at most ${MAX_EDITS_PER_CALL} edits per call`);
    }
    return this.db.transaction(() => {
      const existing = this.fileRow(row.id, path);
      if (!existing) throw this.missingFile(row.id, path);
      if (existing.encoding === 'base64') {
        throw new DesignDocError('invalid', `${path} is a binary file; write it whole instead of editing`);
      }
      checkBaseRevision(path, existing, input.baseRevision, input.baseFileId);
      const content = applyEdits(existing.content, input.edits, path);
      return this.writeFile(
        row.id,
        { path, content, baseRevision: existing.revision, baseFileId: existing.sync_id, note: input.note },
        actor,
        kind
      );
    });
  }

  // docs-kind: id-checked
  deleteFile(
    ref: unknown,
    rawPath: unknown,
    actor: DocActor,
    options: { baseRevision?: number; baseFileId?: string | null; note?: string } = {},
    kind: DocKind = 'doc'
  ): void {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const path = normalizePath(rawPath);
    this.db.transaction(() => {
      const existing = this.fileRow(row.id, path);
      if (!existing) throw this.missingFile(row.id, path);
      checkBaseRevision(path, existing, options.baseRevision, options.baseFileId);
      const count = this.fileCount(row.id);
      if (count <= 1) throw new DesignDocError('invalid', 'a design doc must keep at least one file');
      const at = this.now();
      const actorJson = JSON.stringify(actor);
      this.db.prepare('DELETE FROM doc_files WHERE doc_id = ? AND path = ?').run(row.id, path);
      this.recordRevision(row.id, path, existing.revision + 1, 'delete', existing, actorJson, at, {
        note: cleanNote(options.note)
      });
      if (row.entry_path === path) {
        const next = this.firstFilePath(row.id);
        this.db.prepare(`UPDATE docs SET entry_path = ? WHERE kind = ? AND id = ?`).run(next, kind, row.id);
      }
      this.touch(row.id, actor, at);
      if (row.kind === 'doc' && actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'editor', at);
      this.notifyMutation({ docId: row.id, kind: 'delete-file', payload: null });
    });
  }

  // docs-kind: id-checked
  renameFile(
    ref: unknown,
    rawFrom: unknown,
    rawTo: unknown,
    actor: DocActor,
    options: { baseRevision?: number; baseFileId?: string | null; note?: string } = {},
    kind: DocKind = 'doc'
  ): WriteResult {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const from = normalizePath(rawFrom);
    const to = normalizePath(rawTo);
    if (from === to) throw new DesignDocError('invalid', 'renameTo must differ from path');
    return this.db.transaction(() => {
      const existing = this.fileRow(row.id, from);
      if (!existing) throw this.missingFile(row.id, from);
      checkBaseRevision(from, existing, options.baseRevision, options.baseFileId);
      if (isBinaryKind(fileKindOf(from)) !== isBinaryKind(fileKindOf(to))) {
        throw new DesignDocError('invalid', `cannot rename ${from} to ${to}: the file type would change encoding`);
      }
      const clash = this.caseInsensitiveClash(row.id, to, from);
      if (clash) throw new DesignDocError('conflict', `${clash} already exists in this design doc`);
      const at = this.now();
      const actorJson = JSON.stringify(actor);
      const note = cleanNote(options.note);
      const deletedRevision = existing.revision + 1;
      this.db.prepare('DELETE FROM doc_files WHERE doc_id = ? AND path = ?').run(row.id, from);
      this.recordRevision(row.id, from, deletedRevision, 'delete', existing, actorJson, at, {
        note: note ?? `Renamed to ${to}`
      });
      const revision = this.nextRevisionFor(row.id, to);
      const moved = { path: to, content: existing.content, encoding: existing.encoding, size: existing.size };
      this.insertFile(row.id, moved, revision, at, actorJson);
      this.db.prepare('UPDATE doc_files SET sync_id = ? WHERE doc_id = ? AND path = ?').run(existing.sync_id, row.id, to);
      this.recordRevision(row.id, to, revision, 'rename', moved, actorJson, at, { note, renamedFrom: from });
      // Comments follow the file so they stay anchored (and filterable) after a move.
      this.db.prepare('UPDATE doc_comments SET path = ? WHERE doc_id = ? AND path = ?').run(to, row.id, from);
      if (row.entry_path === from) {
        this.db.prepare(`UPDATE docs SET entry_path = ? WHERE kind = ? AND id = ?`).run(to, kind, row.id);
      }
      this.touch(row.id, actor, at);
      if (row.kind === 'doc' && actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'editor', at);
      this.notifyMutation({ docId: row.id, kind: 'rename-file', payload: null });
      return { ...toFileMeta(this.fileRow(row.id, to)!), docId: row.id, created: true };
    });
  }

  // ── History ───────────────────────────────────────────────────────────

  history(ref: unknown, options: { path?: string; limit?: number } = {}, kind: DocKind = 'doc'): DesignDocRevision[] {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const limit = clampLimit(options.limit, 50, MAX_HISTORY_LIMIT);
    const columns = 'r.id, r.doc_id, r.path, r.revision, r.op, r.size, r.note, r.renamed_from, r.actor, r.created_at, t.turn_key';
    const source = 'doc_revisions r LEFT JOIN review_turns t ON t.revision_id=r.id LEFT JOIN sync_history_order o ON o.doc_id = r.doc_id AND o.history_id = r.sync_id';
    const order = 'ORDER BY o.position IS NULL DESC, o.position DESC, r.id DESC LIMIT ?';
    const rows = options.path
      ? (this.db
          .prepare(`SELECT ${columns} FROM ${source} WHERE r.doc_id = ? AND r.path = ? ${order}`)
          .all(row.id, normalizePath(options.path), limit) as RevisionRow[])
      : (this.db
          .prepare(`SELECT ${columns} FROM ${source} WHERE r.doc_id = ? ${order}`)
          .all(row.id, limit) as RevisionRow[]);
    return rows.map(toRevision);
  }

  revisionContent(ref: unknown, revisionId: unknown, kind: DocKind = 'doc'): DesignDocRevision & { content: string; encoding: 'utf8' | 'base64' } {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const revision = this.revisionRow(row.id, revisionId);
    return {
      ...toRevision(revision),
      content: revision.content,
      encoding: revision.encoding === 'base64' ? 'base64' : 'utf8'
    };
  }

  /**
   * Write a past snapshot back as the newest revision (recreating a deleted
   * file). `baseRevision` is the file's revision the caller saw, 0 if absent.
   */
  restoreRevision(ref: unknown, revisionId: unknown, actor: DocActor, options: { baseRevision?: number; baseFileId?: string | null } = {}, kind: DocKind = 'doc'): WriteResult {
    const row = kind === 'template' ? this.requireTemplate(ref) : this.requireRow(ref);
    const revision = this.revisionRow(row.id, revisionId);
    return this.aggregate(() => this.writeFile(
      row.id,
      {
        path: revision.path,
        content: revision.content,
        encoding: revision.encoding === 'base64' ? 'base64' : 'utf8',
        baseRevision: options.baseRevision,
        baseFileId: options.baseFileId,
        note: `Restored revision ${revision.revision}`
      },
      actor,
      kind
    ), 'restore-undo');
  }

  private turnKey?: string;

  /** A synchronous tool mutation only. Never hold attribution across an await. */
  withTurn<T>(key: string | undefined, action: () => T): T {
    const previous = this.turnKey;
    this.turnKey = key;
    try { return action(); } finally { this.turnKey = previous; }
  }

  private reviewSignature(id: string): string {
    const { title, summary, tags, entryPath, files } = this.get(id);
    return createHash('sha256').update(JSON.stringify([title, summary, tags, entryPath,
      files.map(f => [f.path, f.fileId, f.revision])])).digest('hex');
  }

  reviewInfo(ref: unknown): ReviewInfo {
    const row = this.requireRow(ref);
    const approval = this.db.prepare('SELECT revision, signature FROM review_approvals WHERE doc_id=?')
      .get(row.id) as { revision: number; signature: string } | undefined;
    const checkpoints = this.db.prepare(`SELECT c.id,c.title,c.revision,c.created_at AS createdAt,
      (SELECT count(*) FROM review_snapshots WHERE checkpoint_id=c.id) AS files
      FROM review_checkpoints c WHERE doc_id=? ORDER BY c.id DESC LIMIT 5`).all(row.id) as ReviewInfo['checkpoints'];
    return { checkpoints, approval: approval && row.status === 'approved'
      ? { revision: approval.revision, current: approval.signature === this.reviewSignature(row.id) } : null };
  }

  // docs-kind: id-checked
  saveCheckpoint(ref: unknown, title: string, revision: number): void {
    this.db.transaction(() => {
      const row = this.requireRow(ref);
      if (row.revision !== revision) throw new DesignDocError('conflict', 'Document changed before checkpoint.');
      if (!title.trim() || title.length > 80) throw new DesignDocError('invalid', 'Use a name of 1–80 characters.');
      this.db.prepare('INSERT INTO review_checkpoints(doc_id,title,created_at,revision,entry_path) VALUES (?,?,?,?,?)')
        .run(row.id, title.trim(), this.now(), row.revision, row.entry_path);
      const { id } = this.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number };
      this.db.prepare(`INSERT INTO review_snapshots SELECT ?,path,content,encoding FROM doc_files WHERE doc_id=?`).run(id,row.id);
      this.db.prepare(`DELETE FROM review_checkpoints WHERE doc_id=? AND id NOT IN
        (SELECT id FROM review_checkpoints WHERE doc_id=? ORDER BY id DESC LIMIT 5)`).run(row.id,row.id);
    });
  }

  restoreCheckpoint(ref: unknown, checkpoint: number, revision: number, actor: DocActor): void {
    this.aggregate(() => {
      const row = this.requireRow(ref);
      if (row.revision !== revision) throw new DesignDocError('conflict', 'Document changed. Review the checkpoint again.');
      const target = this.db.prepare('SELECT title,entry_path FROM review_checkpoints WHERE doc_id=? AND id=?')
        .get(row.id, checkpoint) as { title: string; entry_path: string } | undefined;
      if (!target) throw new DesignDocError('not_found', 'Checkpoint is no longer available.');
      const files = this.db.prepare('SELECT path,content,encoding FROM review_snapshots WHERE checkpoint_id=? LIMIT ?')
        .all(checkpoint, MAX_FILES_PER_DOC) as Array<{ path: string; content: string; encoding: 'base64' | 'utf8' }>;
      const note = 'Restored checkpoint ' + target.title;
      // Keep files added after a checkpoint. Deletion must remain explicit.
      for (const file of files) this.writeFile(row.id, { ...file, note }, actor);
      if (target.entry_path !== row.entry_path) this.update(row.id, { entryPath: target.entry_path, expectedHead: row.head ?? null }, actor);
    }, 'restore-undo');
  }

  decideSuggestion(ref: unknown, id: string, accept: boolean, revision: number, actor: DocActor): void {
    this.aggregate(() => {
      const row = this.requireRow(ref);
      if (row.revision !== revision) throw new DesignDocError('conflict', 'Review the latest document before deciding.');
      const comment = this.commentById(row.id, id);
      const text = replacement(comment.body);
      if (text === null || !comment.path || !comment.quote || comment.status !== 'open') {
        throw new DesignDocError('invalid', 'No open suggestion at this passage.');
      }
      if (accept) {
        const file = this.readFile(row.id, comment.path);
        const index = file.content.indexOf(comment.quote);
        if (index < 0 || index !== file.content.lastIndexOf(comment.quote) || file.encoding !== 'utf8') {
          throw new DesignDocError('conflict', 'The passage must match the source exactly once. Edit it manually.');
        }
        this.editFile(row.id, { path: file.path, baseRevision: file.revision, baseFileId: file.fileId,
          edits: [{ oldText: comment.quote, newText: text }], note: 'Accepted suggestion' }, actor);
      }
      this.setCommentStatus(row.id, id, 'resolved', actor, accept ? 'Accepted suggestion.' : 'Rejected suggestion.');
    });
  }

  /** Undo a complete turn or refuse the entire request. Never roll back an
   * intervening writer, a peer replacement, or an incomplete/pruned turn. */
  undoTurn(ref: unknown, key: string, revision: number, actor: DocActor, reviewedIds: number[]): void {
    this.aggregate(() => {
      const row = this.requireRow(ref);
      const fail = () => new DesignDocError('conflict', 'This turn has changed or is incomplete. Review individual revisions.');
      if (row.revision !== revision) throw fail();
      const rows = this.db.prepare(`SELECT r.id,r.path,r.revision,r.op,r.renamed_from,t.file_id,t.incomplete
        FROM review_turns t JOIN doc_revisions r ON r.id=t.revision_id AND r.doc_id=t.doc_id
        WHERE t.doc_id=? AND t.turn_key=? ORDER BY r.id DESC LIMIT ?`)
        .all(row.id, key, MAX_HISTORY_LIMIT + 1) as Array<RevisionRow & { file_id: string | null; incomplete: number }>;
      const reviewed = new Set(reviewedIds);
      if (!rows.length || rows.length > MAX_HISTORY_LIMIT || rows.length !== reviewed.size ||
          rows.some(r => r.incomplete || !reviewed.has(r.id))) throw fail();
      const plans: Array<() => void> = [];
      for (const path of new Set(rows.map(r => r.path))) {
        const edits = rows.filter(r => r.path === path);
        const current = this.fileRow(row.id, path);
        const history = this.history(row.id, { path, limit: MAX_HISTORY_LIMIT });
        if (edits.some((r, i) => history[i]?.id !== r.id)) throw fail();
        const last = edits[0], first = edits[edits.length - 1];
        if (last.op === 'delete') {
          if (current || edits.length !== 1) throw fail();
          if (rows.some(r => r.renamed_from === path)) continue;
          const deleted = this.revisionContent(row.id, last.id);
          plans.unshift(() => this.writeFile(row.id, { path, content: deleted.content, encoding: deleted.encoding, baseRevision: 0, baseFileId: null, note: 'Undo agent deletion' }, actor));
          continue;
        }
        if (!current || current.sync_id !== last.file_id || current.revision !== last.revision) throw fail();
        const base = { baseRevision: current.revision, baseFileId: current.sync_id, note: 'Undo agent turn' };
        if (first.op === 'create') {
          plans.push(() => this.deleteFile(row.id, path, actor, base));
        } else if (first.op === 'rename' && first.renamed_from && edits.length === 1) {
          plans.unshift(() => this.renameFile(row.id, path, first.renamed_from!, actor, base));
        } else {
          const before = history[edits.length];
          if (!before || before.revision !== first.revision - 1 || edits.some(e => e.op !== 'write')) throw fail();
          const snapshot = this.revisionContent(row.id, before.id);
          plans.push(() => this.writeFile(row.id, { path, ...base, content: snapshot.content, encoding: snapshot.encoding }, actor));
        }
      }
      for (const apply of plans) apply();
    }, 'restore-undo');
  }

  // ── Comments ──────────────────────────────────────────────────────────

  addComment(
    ref: unknown,
    input: { body: string; path?: string | null; quote?: string | null; fileId?: string },
    actor: DocActor
  ): DesignDocComment {
    const row = this.requireRow(ref);
    const body = cleanCommentBody(input.body);
    const path = input.path ? normalizePath(input.path) : null;
    if (path && !this.fileRow(row.id, path)) throw this.missingFile(row.id, path);
    const quote = typeof input.quote === 'string' && input.quote.trim() ? input.quote.trim().slice(0, MAX_QUOTE_LENGTH) : null;
    const id = this.randomId('c_');
    const at = this.now();
    this.db.transaction(() => {
      if (input.fileId && (!path || this.fileRow(row.id, path)?.sync_id !== input.fileId)) {
        throw new DesignDocError('conflict', 'The original file has been replaced. Check the comment target.');
      }
      this.insertComment(row.id, { id, parentId: null, path, quote, body }, actor, at);
      this.touchReview(row.id);
      if (actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'reviewer', at);
      this.notifyMutation({ docId: row.id, kind: 'comment', payload: null });
    });
    return this.commentById(row.id, id);
  }

  /** Answer a comment in its thread; returns the comment with every reply. */
  addReply(ref: unknown, commentId: unknown, rawBody: unknown, actor: DocActor): DesignDocComment {
    const row = this.requireRow(ref);
    const body = cleanCommentBody(rawBody);
    const at = this.now();
    let rootId = '';
    this.db.transaction(() => {
      rootId = this.rootComment(row, commentId).id;
      this.insertComment(row.id, { id: this.randomId('c_'), parentId: rootId, path: null, quote: null, body }, actor, at);
      this.touchReview(row.id);
      if (actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'reviewer', at);
      this.notifyMutation({ docId: row.id, kind: 'reply', payload: null });
    });
    return this.commentById(row.id, rootId);
  }

  /** Resolve or reopen a comment; `note` is added as a reply in the same step. */
  setCommentStatus(
    ref: unknown,
    commentId: unknown,
    status: CommentStatus,
    actor: DocActor,
    note?: string | null
  ): DesignDocComment {
    const row = this.requireRow(ref);
    if (status !== 'open' && status !== 'resolved') {
      throw new DesignDocError('invalid', `unknown comment status ${JSON.stringify(status)}`);
    }
    const reply = typeof note === 'string' && note.trim() ? cleanCommentBody(note) : null;
    const at = this.now();
    let rootId = '';
    this.db.transaction(() => {
      rootId = this.rootComment(row, commentId).id;
      this.db
        .prepare('UPDATE doc_comments SET status = ?, resolved_at = ? WHERE doc_id = ? AND id = ?')
        .run(status, status === 'resolved' ? at : null, row.id, rootId);
      if (reply) {
        this.insertComment(row.id, { id: this.randomId('c_'), parentId: rootId, path: null, quote: null, body: reply }, actor, at);
      }
      this.touchReview(row.id);
      if (actor.threadId) this.linkThreadRow(row.id, actor.threadId, actor.label, 'reviewer', at);
      this.notifyMutation({ docId: row.id, kind: 'comment-status', payload: null });
    });
    return this.commentById(row.id, rootId);
  }

  /** Delete a reply, or a comment together with its replies. */
  deleteComment(ref: unknown, commentId: unknown, actor: DocActor): void {
    const row = this.requireRow(ref);
    const id = String(commentId ?? '');
    this.db.transaction(() => {
      const result = this.db.prepare('DELETE FROM doc_comments WHERE doc_id = ? AND id = ?').run(row.id, id);
      if (result.changes === 0) throw new DesignDocError('not_found', `comment ${id} not found in ${row.slug}`);
      this.db.prepare('DELETE FROM doc_comments WHERE doc_id = ? AND parent_id = ?').run(row.id, id);
      this.touchReview(row.id);
      this.notifyMutation({ docId: row.id, kind: 'delete-comment', payload: null });
    });
  }

  // ── Agent threads ─────────────────────────────────────────────────────

  linkThread(ref: unknown, threadId: string, title: string, role: ThreadRole): void {
    const row = this.requireRow(ref);
    this.db.transaction(() => {
      this.linkThreadRow(row.id, threadId, title, role, this.now());
      this.notifyMutation({ docId: row.id, kind: 'thread-link', payload: null });
    });
  }

  unlinkThread(ref: unknown, threadId: string): void {
    const row = this.requireRow(ref);
    this.db.transaction(() => {
      const result = this.db.prepare('DELETE FROM doc_threads WHERE doc_id = ? AND thread_id = ?').run(row.id, threadId);
      const references = this.removeThreadReference(row.id, threadId);
      if (result.changes || references) this.notifyMutation({ docId: row.id, kind: 'thread-unlink', payload: null });
    });
  }

  /** Refresh a linked thread's title/activity; returns the docs it is linked to. */
  touchThread(threadId: string, title: string | null): string[] {
    const docIds = this.docsForThread(threadId);
    if (docIds.length === 0) return docIds;
    const at = this.now();
    const cleanTitle = title?.trim().slice(0, MAX_TITLE_LENGTH) ?? '';
    this.db.transaction(() => {
      this.db
        .prepare(
           `UPDATE doc_threads SET last_activity_at = ?, title = CASE WHEN ? <> '' THEN ? ELSE title END
             WHERE thread_id = ? AND doc_id IN (SELECT id FROM docs WHERE ${DOC_ONLY})`
        )
        .run(at, cleanTitle, cleanTitle, threadId);
      for (const docId of docIds) this.notifyMutation({ docId, kind: 'thread-touch', payload: null });
    });
    return docIds;
  }

  /** Drop a deleted thread from every doc; returns the docs it was linked to. */
  forgetThread(threadId: string): string[] {
    const docIds = this.docsForThread(threadId);
    if (docIds.length) this.db.transaction(() => {
      this.db.prepare(`DELETE FROM doc_threads WHERE thread_id = ? AND doc_id IN (SELECT id FROM docs WHERE ${DOC_ONLY})`).run(threadId);
      for (const docId of docIds) {
        this.removeThreadReference(docId, threadId);
        this.notifyMutation({ docId, kind: 'thread-forget', payload: null });
      }
    });
    return docIds;
  }

  private docsForThread(threadId: string): string[] {
    return (
      this.db.prepare(`SELECT doc_id FROM doc_threads JOIN docs d ON d.id = doc_id WHERE d.${DOC_ONLY} AND thread_id = ?`).all(threadId) as Array<{ doc_id: string }>
    ).map((row) => row.doc_id);
  }

  private removeThreadReference(docId: string, threadId: string): number {
    return this.db.prepare(`UPDATE sync_doc_references SET threads_json =
      (SELECT json_group_array(json(value)) FROM json_each(threads_json) WHERE json_extract(value, '$.thread_id') <> ?)
      WHERE doc_id = ? AND EXISTS (SELECT 1 FROM json_each(threads_json) WHERE json_extract(value, '$.thread_id') = ?)`)
      .run(threadId, docId, threadId).changes;
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private notifyMutation(mutation: DesignDocMutation): void {
    if (this.db.prepare(`SELECT 1 FROM docs WHERE ${TEMPLATE_ONLY} AND id = ?`).get(mutation.docId)) return;
    const next = { ...mutation, origin: mutation.origin ?? this.mutationOrigin };
    if (this.mutationDepth) {
      const previous = this.pendingMutations.get(next.docId);
      this.pendingMutations.set(next.docId, { ...next, statusBefore: previous?.statusBefore ?? next.statusBefore });
    } else this.onMutation?.(next);
  }

  private aggregate<T>(fn: () => T, origin = this.mutationOrigin): T {
    const previous = this.pendingMutations, oldOrigin = this.mutationOrigin;
    this.pendingMutations = new Map(previous);
    this.mutationOrigin = origin;
    this.mutationDepth++;
    try {
      const result = this.db.transaction(() => {
        const result = fn();
        if (this.mutationDepth === 1) {
          for (const mutation of this.pendingMutations.values()) this.onMutation?.(mutation);
          this.pendingMutations.clear();
        }
        return result;
      });
      // A committed savepoint contributes to its parent; failed children never do.
      if (this.mutationDepth > 1) {
        for (const [docId, mutation] of this.pendingMutations) previous.set(docId, mutation);
      }
      return result;
    } finally {
      this.pendingMutations = previous;
      this.mutationOrigin = oldOrigin;
      this.mutationDepth--;
    }
  }

  private findRow(ref: unknown): DocRow | null {
    if (typeof ref !== 'string' || !ref.trim()) return null;
    const value = ref.trim();
    return (
      (this.db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM docs d WHERE d.${DOC_ONLY} AND (d.id = ? OR d.slug = ?) LIMIT 1`).get(
        value,
        value.toLowerCase()
      ) as DocRow | undefined) ?? null
    );
  }

  /** Resolve an `alternativeTo` ref for `row`. Alternatives nest one level deep. */
  private alternativeTarget(row: DocRow, ref: string): string {
    const target = this.requireRow(ref);
    if (target.id === row.id) throw new DesignDocError('invalid', 'a doc cannot be an alternative to itself');
    if (target.alternative_to !== null) {
      throw new DesignDocError('invalid', `${target.slug} is itself an alternative; point at the doc it is an alternative to (${target.alternative_to})`);
    }
    const own = this.db.prepare(`SELECT COUNT(*) AS n FROM docs WHERE ${DOC_ONLY} AND alternative_to = ?`).get(row.id) as { n: number };
    if (own.n > 0) {
      throw new DesignDocError('invalid', `${row.slug} has its own alternatives; detach them before making it an alternative`);
    }
    return target.id;
  }

  private requireRow(ref: unknown): DocRow {
    const row = this.findRow(ref);
    if (!row) {
      throw new DesignDocError(
        'not_found',
        `design doc ${JSON.stringify(ref)} not found; list docs to get a valid id or slug`
      );
    }
    return row;
  }

  requireTemplate(ref: unknown): DocRow {
    const row = typeof ref === 'string' && ref.trim()
      ? this.db.prepare(`SELECT * FROM docs WHERE ${TEMPLATE_ONLY} AND (id = ? OR template_key = ?) LIMIT 1`)
        .get(ref.trim(), ref.trim()) as DocRow | undefined
      : undefined;
    if (!row) throw new DesignDocError('not_found', `template ${JSON.stringify(ref)} not found; list templates to get a valid key`);
    return row;
  }

  private fileRow(docId: string, path: string): FileRow | null {
    return (
      // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
      (this.db.prepare('SELECT * FROM doc_files WHERE doc_id = ? AND path = ?').get(docId, path) as
        | FileRow
        | undefined) ?? null
    );
  }

  private fileCount(docId: string): number {
    // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
    return (this.db.prepare('SELECT COUNT(*) AS n FROM doc_files WHERE doc_id = ?').get(docId) as { n: number }).n;
  }

  private firstFilePath(docId: string): string {
    // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
    const paths = (this.db.prepare('SELECT path FROM doc_files WHERE doc_id = ?').all(docId) as Array<{ path: string }>)
      .map((file) => file.path)
      .sort(comparePaths);
    return (
      paths.find((path) => path.toLowerCase() === 'readme.md') ??
      paths.find((path) => fileKindOf(path) === 'markdown') ??
      paths[0]!
    );
  }

  private missingFile(docId: string, path: string): DesignDocError {
    const available = (
      // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
      this.db.prepare('SELECT path FROM doc_files WHERE doc_id = ? ORDER BY path LIMIT 40').all(docId) as Array<{
        path: string;
      }>
    ).map((file) => file.path);
    return new DesignDocError('not_found', `${path} not found; files: ${available.join(', ') || '(none)'}`);
  }

  private caseInsensitiveClash(docId: string, path: string, except?: string): string | null {
    // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
    const clash = this.db
      .prepare('SELECT path FROM doc_files WHERE doc_id = ? AND lower(path) = lower(?) AND path <> ? LIMIT 1')
      .get(docId, path, except ?? '') as { path: string } | undefined;
    return clash?.path ?? null;
  }

  private assertCanAdd(docId: string, path: string): void {
    const clash = this.caseInsensitiveClash(docId, path);
    if (clash) throw new DesignDocError('conflict', `${clash} already exists with different letter case`);
    if (this.fileCount(docId) >= MAX_FILES_PER_DOC) {
      throw new DesignDocError('limit', `a design doc holds at most ${MAX_FILES_PER_DOC} files`);
    }
  }

  private assertDocBudget(docId: string, delta: number): void {
    if (delta <= 0) return;
    const total = (
      // docs-kind: allow Private file helper receives ids only from kind-checked store methods.
      this.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM doc_files WHERE doc_id = ?').get(docId) as { n: number }
    ).n;
    if (total + delta > MAX_DOC_BYTES) {
      throw new DesignDocError('limit', `a design doc holds at most ${formatBytes(MAX_DOC_BYTES)} of files`);
    }
  }

  /** A recreated path continues the numbering it had before it was deleted. */
  private nextRevisionFor(docId: string, path: string): number {
    const last = this.db
      .prepare('SELECT MAX(revision) AS n FROM doc_revisions WHERE doc_id = ? AND path = ?')
      .get(docId, path) as { n: number | null };
    return (last.n ?? 0) + 1;
  }

  private insertFile(
    docId: string,
    file: { path: string; content: string; encoding: string; size: number },
    revision: number,
    at: number,
    actorJson: string
  ): void {
    // docs-kind: allow New ids are minted by create; existing ids come from kind-checked store methods.
    this.db
      .prepare(
        `INSERT INTO doc_files (doc_id, path, content, encoding, size, revision, updated_at, updated_by, sync_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(docId, file.path, file.content, file.encoding, file.size, revision, at, actorJson, `f_${randomBytes(16).toString('hex')}`);
  }

  private recordRevision(
    docId: string,
    path: string,
    revision: number,
    op: RevisionOp,
    file: { content: string; encoding: string; size: number },
    actorJson: string,
    at: number,
    extra: { note?: string | null; renamedFrom?: string | null } = {}
  ): void {
    this.db
      .prepare(
        `INSERT INTO doc_revisions (doc_id, path, revision, op, content, encoding, size, note, renamed_from, actor, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        docId,
        path,
        revision,
        op,
        file.content,
        file.encoding,
        file.size,
        extra.note ?? null,
        extra.renamedFrom ?? null,
        actorJson,
        at
      );
    if (this.turnKey) {
      this.db.prepare(`INSERT INTO review_turns(revision_id,doc_id,turn_key,file_id)
        VALUES(last_insert_rowid(),?,?,?)`)
        .run(docId, this.turnKey, this.fileRow(docId, path)?.sync_id ?? null);
    }
    const keep =
      file.encoding === 'base64'
        ? MAX_BINARY_REVISIONS_PER_FILE
        : file.size > LARGE_TEXT_FILE_BYTES
          ? MAX_LARGE_TEXT_REVISIONS_PER_FILE
          : MAX_TEXT_REVISIONS_PER_FILE;
    this.db
      .prepare(
        `DELETE FROM doc_revisions WHERE doc_id = ? AND path = ? AND id NOT IN (
          SELECT r.id FROM doc_revisions r LEFT JOIN sync_history_order o ON o.doc_id = r.doc_id AND o.history_id = r.sync_id
          WHERE r.doc_id = ? AND r.path = ? ORDER BY o.position IS NULL DESC, o.position DESC, r.id DESC LIMIT ?)`
      )
      .run(docId, path, docId, path, keep);
    this.pruneHistoryBytes(docId);
  }

  private pruneHistoryBytes(docId: string): void {
    const total = (
      this.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM doc_revisions WHERE doc_id = ?').get(docId) as {
        n: number;
      }
    ).n;
    if (total <= this.maxHistoryBytes) return;
    // Keep each path's newest snapshot: it is the one just recorded, the only
    // copy of a deleted file, and what later revision numbers continue from.
    const rows = this.db
      .prepare(
        `WITH ordered AS (
          SELECT r.id, r.size, o.position, ROW_NUMBER() OVER (PARTITION BY r.path
            ORDER BY o.position IS NULL DESC, o.position DESC, r.id DESC) AS newest
          FROM doc_revisions r LEFT JOIN sync_history_order o ON o.doc_id = r.doc_id AND o.history_id = r.sync_id
          WHERE r.doc_id = ?)
        SELECT id, size FROM ordered WHERE newest <> 1 ORDER BY position IS NULL ASC, position ASC, id ASC`
      )
      .all(docId) as Array<{ id: number; size: number }>;
    let excess = total - this.maxHistoryBytes;
    const drop = this.db.prepare('DELETE FROM doc_revisions WHERE id = ?');
    for (const row of rows) {
      if (excess <= 0) break;
      drop.run(row.id);
      excess -= row.size;
    }
  }

  private touch(docId: string, actor: DocActor, at = this.now()): void {
    const kind = this.db.prepare(`SELECT kind FROM docs WHERE kind IN ('doc', 'template') AND id = ?`).get(docId) as { kind: DocKind };
    this.db
      .prepare(`UPDATE docs SET revision = revision + 1, updated_at = ?, updated_by = ? WHERE kind = ? AND id = ?`)
      .run(at, JSON.stringify(actor), kind.kind, docId);
  }

  /** Review activity changes the doc but not its content, so "last edited by" stays put. */
  private touchReview(docId: string): void {
    this.db.prepare(`UPDATE docs SET revision = revision + 1 WHERE ${DOC_ONLY} AND id = ?`).run(docId);
  }

  private linkThreadRow(docId: string, threadId: string, title: string, role: ThreadRole, at: number): void {
    const existing = this.db
      .prepare('SELECT role, title FROM doc_threads WHERE doc_id = ? AND thread_id = ?')
      .get(docId, threadId) as { role: ThreadRole; title: string } | undefined;
    const nextRole = existing && (ROLE_RANK[existing.role] ?? 0) >= ROLE_RANK[role] ? existing.role : role;
    const fresh = title.trim();
    const nextTitle = (fresh === AGENT_FALLBACK_LABEL ? '' : fresh) || existing?.title || fresh;
    this.db
      .prepare(
        `INSERT INTO doc_threads (doc_id, thread_id, title, role, last_activity_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (doc_id, thread_id) DO UPDATE SET title = excluded.title, role = excluded.role,
          last_activity_at = excluded.last_activity_at`
      )
      .run(docId, threadId, nextTitle.slice(0, MAX_TITLE_LENGTH), nextRole, at);
    this.db
      .prepare(
        `DELETE FROM doc_threads WHERE doc_id = ? AND thread_id NOT IN (
          SELECT thread_id FROM doc_threads WHERE doc_id = ? ORDER BY last_activity_at DESC LIMIT ?)`
      )
      .run(docId, docId, MAX_THREAD_LINKS_PER_DOC);
  }

  private revisionRow(docId: string, revisionId: unknown): RevisionRow {
    const id = Number(revisionId);
    const row = Number.isInteger(id)
      ? (this.db.prepare('SELECT * FROM doc_revisions WHERE doc_id = ? AND id = ?').get(docId, id) as
          | RevisionRow
          | undefined)
      : undefined;
    if (!row) throw new DesignDocError('not_found', `revision ${String(revisionId)} not found`);
    return row;
  }

  private commentById(docId: string, id: string): DesignDocComment {
    const rows = this.db
      .prepare('SELECT * FROM doc_comments WHERE doc_id = ? AND (id = ? OR parent_id = ?) ORDER BY created_at, rowid')
      .all(docId, id, id) as CommentRow[];
    return toComments(rows)[0]!;
  }

  /** The top-level comment `commentId` names; replies are refused with a pointer to their thread. */
  private rootComment(row: DocRow, commentId: unknown): CommentRow {
    const id = String(commentId ?? '');
    const comment = this.db.prepare('SELECT * FROM doc_comments WHERE doc_id = ? AND id = ?').get(row.id, id) as
      | CommentRow
      | undefined;
    if (!comment) throw new DesignDocError('not_found', `comment ${id} not found in ${row.slug}`);
    if (comment.parent_id) {
      throw new DesignDocError('invalid', `${id} is a reply; use its comment ${comment.parent_id} instead`);
    }
    return comment;
  }

  private insertComment(
    docId: string,
    comment: { id: string; parentId: string | null; path: string | null; quote: string | null; body: string },
    actor: DocActor,
    at: number
  ): void {
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM doc_comments WHERE doc_id = ?').get(docId) as { n: number };
    if (count.n >= MAX_COMMENTS_PER_DOC) {
      throw new DesignDocError(
        'limit',
        `a design doc holds at most ${MAX_COMMENTS_PER_DOC} comments and replies; delete resolved ones first`
      );
    }
    this.db
      .prepare(
        `INSERT INTO doc_comments (id, doc_id, parent_id, path, quote, body, author, status, created_at, resolved_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL)`
      )
      .run(comment.id, docId, comment.parentId, comment.path, comment.quote, comment.body, JSON.stringify(actor), at);
  }

  private uniqueSlug(base: string): string {
    const taken = new Set(
      (
        // docs-kind: allow Slug uniqueness is a database-wide constraint, including internal template slugs.
        this.db.prepare(`SELECT slug FROM docs WHERE slug = ? OR slug LIKE ? ESCAPE '\\'`).all(
          base,
          `${escapeLike(base)}-%`
        ) as Array<{ slug: string }>
      ).map((row) => row.slug)
    );
    if (!taken.has(base)) return base;
    for (let suffix = 2; ; suffix += 1) {
      const candidate = `${base}-${suffix}`;
      if (!taken.has(candidate)) return candidate;
    }
  }
}

// ── Pure helpers ────────────────────────────────────────────────────────

/**
 * Content identity of a template: description, entry path and every file's path, encoding and bytes. Key and label are
 * excluded so a renamed copy created by an earlier import is recognised as the same template on re-import.
 */
export function templateDigest(template: {
  description: string; entryPath?: string | undefined; files: ReadonlyArray<{ path: string; content: string; encoding?: string | undefined }>
}): string {
  const files = [...template.files].map((file) => ({ path: file.path, encoding: file.encoding === 'base64' ? 'base64' : 'utf8', content: file.content }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return createHash('sha256').update(JSON.stringify([template.description, template.entryPath ?? null, files])).digest('hex');
}

export function sanitizeTemplateInput(value: unknown): Omit<TemplateInput, 'files'> & {
  files: Array<{ path: string; content: string; encoding: string; size: number }>
} {
  const parsed = templateInputSchema.safeParse(value);
  if (!parsed.success) throw new DesignDocError('invalid', parsed.error.message);
  const input = parsed.data;
  const files = input.files.map((file) => prepareContent(file.path, file.content, file.encoding));
  const paths = new Set<string>();
  for (const file of files) {
    if (paths.has(file.path.toLowerCase())) throw new DesignDocError('invalid', `duplicate file path ${file.path}`);
    paths.add(file.path.toLowerCase());
  }
  if (files.reduce((total, file) => total + file.size, 0) > MAX_DOC_BYTES) throw new DesignDocError('limit', 'template files exceed document budget');
  const entryPath = normalizePath(input.entryPath);
  if (!files.some((file) => file.path === entryPath)) throw new DesignDocError('invalid', 'entryPath is not one of the template files');
  return { ...input, entryPath, files };
}

export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'design-doc';
}

export function applyEdits(content: string, edits: TextEdit[], path: string): string {
  let next = content;
  edits.forEach((edit, index) => {
    const label = edits.length > 1 ? ` (edit ${index + 1})` : '';
    if (!edit || typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') {
      throw new DesignDocError('invalid', `each edit needs string oldText and newText${label}`);
    }
    if (!edit.oldText) throw new DesignDocError('invalid', `oldText must not be empty${label}`);
    if (edit.oldText === edit.newText) throw new DesignDocError('invalid', `oldText and newText are identical${label}`);
    const count = countOccurrences(next, edit.oldText);
    if (count === 0) {
      throw new DesignDocError(
        'conflict',
        `oldText not found in ${path}${label}; re-read the file and match its text exactly, including whitespace`
      );
    }
    if (count > 1 && !edit.replaceAll) {
      throw new DesignDocError(
        'conflict',
        `oldText matches ${count} places in ${path}${label}; include more surrounding text or set replaceAll`
      );
    }
    next = edit.replaceAll ? next.split(edit.oldText).join(edit.newText) : next.replace(edit.oldText, () => edit.newText);
  });
  return next;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function normalizePath(raw: unknown): string {
  try {
    return normalizeDocPath(raw);
  } catch (error) {
    if (error instanceof DesignDocPathError) throw new DesignDocError('invalid', error.message);
    throw error;
  }
}

function prepareContent(
  rawPath: unknown,
  content: unknown,
  encoding: 'utf8' | 'base64' | undefined
): { path: string; content: string; encoding: 'utf8' | 'base64'; size: number } {
  const path = normalizePath(rawPath);
  if (typeof content !== 'string') throw new DesignDocError('invalid', `content for ${path} must be a string`);
  const binary = isBinaryKind(fileKindOf(path));
  const effective = encoding ?? (binary ? 'base64' : 'utf8');
  if (binary && effective !== 'base64') {
    throw new DesignDocError('invalid', `${path} is a binary file; send its bytes base64-encoded`);
  }
  if (!binary && effective !== 'utf8') {
    throw new DesignDocError('invalid', `${path} is a text file; send it as UTF-8 text`);
  }
  if (effective === 'base64') {
    const compact = content.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
      throw new DesignDocError('invalid', `content for ${path} is not valid base64`);
    }
    const size = Buffer.from(compact, 'base64').length;
    if (size > MAX_BINARY_FILE_BYTES) {
      throw new DesignDocError('limit', `${path} exceeds the ${formatBytes(MAX_BINARY_FILE_BYTES)} binary file limit`);
    }
    return { path, content: compact, encoding: 'base64', size };
  }
  const size = Buffer.byteLength(content, 'utf8');
  if (size > MAX_TEXT_FILE_BYTES) {
    throw new DesignDocError(
      'limit',
      `${path} exceeds the ${formatBytes(MAX_TEXT_FILE_BYTES)} file limit; split it into several files`
    );
  }
  return { path, content, encoding: 'utf8', size };
}

function checkBaseRevision(path: string, existing: FileRow | null, baseRevision: number | undefined, baseFileId?: string | null): void {
  if (baseFileId !== undefined) {
    if (baseFileId !== null && (typeof baseFileId !== 'string' || !baseFileId.trim())) {
      throw new DesignDocError('invalid', 'baseFileId must be a non-empty string or null');
    }
    if (baseFileId !== (existing?.sync_id ?? null)) {
      throw new DesignDocError('conflict', `${path} changed since revision ${baseRevision ?? 'read'} (file identity changed); re-read it and reapply your change`);
    }
  }
  if (baseRevision === undefined || baseRevision === null) return;
  if (!Number.isInteger(baseRevision) || baseRevision < 0) {
    throw new DesignDocError('invalid', 'baseRevision must be a non-negative integer');
  }
  const current = existing?.revision ?? 0;
  if (current !== baseRevision) {
    throw new DesignDocError(
      'conflict',
      existing
        ? `${path} changed since revision ${baseRevision} (now ${current}, last edited by ${actorLabel(parseActor(existing.updated_by))}); re-read it and reapply your change`
        : `${path} does not exist (expected revision ${baseRevision}); re-read the doc`
    );
  }
}

function cleanTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!title) throw new DesignDocError('invalid', 'title is required');
  if (title.length > MAX_TITLE_LENGTH) {
    throw new DesignDocError('invalid', `title must be at most ${MAX_TITLE_LENGTH} characters`);
  }
  return title;
}

function cleanSummary(value: unknown): string {
  const summary = typeof value === 'string' ? value.trim() : '';
  if (summary.length > MAX_SUMMARY_LENGTH) {
    throw new DesignDocError('invalid', `summary must be at most ${MAX_SUMMARY_LENGTH} characters`);
  }
  return summary;
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) throw new DesignDocError('invalid', 'tags must be an array of strings');
  const tags: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new DesignDocError('invalid', 'tags must be an array of strings');
    const tag = raw.trim().toLowerCase().replace(/\s+/g, '-');
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) {
      throw new DesignDocError('invalid', `tag ${JSON.stringify(tag)} is longer than ${MAX_TAG_LENGTH} characters`);
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_TAGS) throw new DesignDocError('invalid', `at most ${MAX_TAGS} tags`);
  return tags;
}

function cleanNote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const note = value.replace(/\s+/g, ' ').trim();
  return note ? note.slice(0, MAX_NOTE_LENGTH) : null;
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  const number = typeof value === 'number' ? Math.floor(value) : Number.NaN;
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(number, max);
}

function clampOffset(value: unknown): number {
  const number = typeof value === 'number' ? Math.floor(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function parseActor(raw: string): DocActor {
  try {
    const value = JSON.parse(raw) as Partial<DocActor>;
    return {
      kind: value.kind === 'agent' ? 'agent' : 'user',
      label: typeof value.label === 'string' && value.label ? value.label : 'Unknown',
      threadId: typeof value.threadId === 'string' ? value.threadId : null
    };
  } catch {
    return { kind: 'user', label: 'Unknown', threadId: null };
  }
}

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}

function parseExcerpt(raw: string | null | undefined): CommentExcerpt | null {
  if (!raw) return null;
  // `raw` is built by SQLite json_object() over TEXT columns: always valid JSON with string body/author.
  const value = JSON.parse(raw) as { body: string; author: string; at: unknown };
  return { body: value.body, author: parseActor(value.author), createdAt: Number(value.at) || 0 };
}

function toSummary(row: DocRow): DesignDocSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    status: isDocStatus(row.status) ? row.status : 'draft',
    projectId: row.project_id,
    tags: parseTags(row.tags),
    entryPath: row.entry_path,
    fileCount: Number(row.file_count ?? 0),
    projectLocked: !!row.project_locked,
    openComments: Number(row.open_comments ?? 0),
    lastComment: parseExcerpt(row.last_comment),
    pinnedAt: row.pinned_at ?? null,
    alternativeTo: row.alternative_to ?? null,
    revision: row.revision,
    head: row.head ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: parseActor(row.created_by),
    updatedBy: parseActor(row.updated_by)
  };
}

function toFileMeta(row: FileRow): DesignDocFileMeta {
  return {
    fileId: row.sync_id,
    path: row.path,
    kind: fileKindOf(row.path),
    size: row.size,
    revision: row.revision,
    updatedAt: row.updated_at,
    updatedBy: parseActor(row.updated_by)
  };
}

function toRevision(row: RevisionRow): DesignDocRevision {
  return {
    id: row.id,
    path: row.path,
    revision: row.revision,
    op: (['create', 'write', 'delete', 'rename'] as const).includes(row.op as RevisionOp)
      ? (row.op as RevisionOp)
      : 'write',
    size: row.size,
    note: row.note,
    renamedFrom: row.renamed_from,
    ...(row.turn_key ? { turnKey: row.turn_key } : {}),
    actor: parseActor(row.actor),
    createdAt: row.created_at
  };
}

/** Group rows (ordered oldest first) into top-level comments with their replies. */
function toComments(rows: CommentRow[]): DesignDocComment[] {
  const roots = new Map<string, DesignDocComment>();
  for (const row of rows) {
    if (row.parent_id) continue;
    roots.set(row.id, {
      id: row.id,
      docId: row.doc_id,
      path: row.path,
      quote: row.quote,
      body: row.body,
      author: parseActor(row.author),
      status: row.status === 'resolved' ? 'resolved' : 'open',
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
      replies: []
    });
  }
  for (const row of rows) {
    if (!row.parent_id) continue;
    roots
      .get(row.parent_id)
      ?.replies.push({ id: row.id, body: row.body, author: parseActor(row.author), createdAt: row.created_at });
  }
  return [...roots.values()];
}

function cleanCommentBody(value: unknown): string {
  const body = typeof value === 'string' ? value.trim() : '';
  if (!body) throw new DesignDocError('invalid', 'comment body is required');
  if (body.length > MAX_COMMENT_LENGTH) {
    throw new DesignDocError('limit', `comment body must be at most ${MAX_COMMENT_LENGTH} characters`);
  }
  return body;
}

function toThreadLink(row: ThreadRow): DesignDocThreadLink {
  const role = row.role as ThreadRole;
  return {
    threadId: row.thread_id,
    title: row.title,
    role: role in ROLE_RANK ? role : 'assistant',
    lastActivityAt: row.last_activity_at
  };
}

/** README.md, else index.html, else the first file. */
function defaultEntryPath(files: ReadonlyArray<{ path: string }>): string {
  return files.find((file) => file.path.toLowerCase() === 'readme.md')?.path
    ?? files.find((file) => file.path.toLowerCase() === 'index.html')?.path ?? files[0]!.path;
}
