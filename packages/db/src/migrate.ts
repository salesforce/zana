import type { SqliteDatabase } from './connection.js';
import { BACKGROUND_TASK_EVENT } from './data/conversation-activity-sql.js';
import { CONVERSATION_PRUNING_INDEXES, CONVERSATION_PRUNING_WORK_SCHEMA } from './data/conversation-pruning-sql.js';

const CREATE_TABLES_V1 = [
  `CREATE TABLE hosts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'persistent',
        host_key_hash TEXT NOT NULL,
        destroyed_at INTEGER,
        last_seen_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE TABLE host_sessions (
        id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        instance_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'closed')),
        close_reason TEXT,
        closed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE INDEX host_sessions_host_status_idx ON host_sessions(host_id, status)`,
  `CREATE TABLE environments (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        path TEXT,
        workspace_provision_type TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE INDEX environments_host_idx ON environments(host_id)`,
  `CREATE INDEX environments_project_idx ON environments(project_id)`,
  `CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
        provider_id TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE INDEX threads_host_idx ON threads(host_id)`,
  `CREATE INDEX threads_project_idx ON threads(project_id, updated_at)`,
  `CREATE INDEX threads_environment_idx ON threads(environment_id)`,
  `CREATE TABLE thread_events (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        UNIQUE (thread_id, sequence)
      )`,
  `CREATE INDEX thread_events_thread_seq_idx ON thread_events(thread_id, sequence)`
];

const MIGRATE_V2 = [
  `ALTER TABLE environments ADD COLUMN name TEXT`,
  `ALTER TABLE environments ADD COLUMN managed INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE environments ADD COLUMN is_git_repo INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE environments ADD COLUMN is_worktree INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE environments ADD COLUMN branch_name TEXT`,
  `ALTER TABLE environments ADD COLUMN base_branch TEXT`,
  `ALTER TABLE environments ADD COLUMN default_branch TEXT`,
  `ALTER TABLE environments ADD COLUMN merge_base_branch TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS environments_project_host_path_idx
     ON environments(project_id, host_id, path)
     WHERE path IS NOT NULL`
];

const MIGRATE_V3 = [
  `ALTER TABLE threads RENAME TO legacy_agent_sessions`,
  `ALTER TABLE thread_events RENAME TO legacy_agent_session_events`
];

const MIGRATE_V4 = [
  `CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
        provider_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('idle', 'starting', 'active', 'stopping', 'error')),
        origin_kind TEXT CHECK (origin_kind IS NULL OR origin_kind IN ('fork')),
        visibility TEXT NOT NULL DEFAULT 'visible' CHECK (visibility IN ('visible', 'hidden')),
        title TEXT,
        provider_thread_id TEXT,
        parent_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
        archived_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE INDEX conversation_threads_project_idx ON threads(project_id, updated_at)`,
  `CREATE INDEX conversation_threads_host_idx ON threads(host_id)`,
  `CREATE INDEX conversation_threads_environment_idx ON threads(environment_id)`,
  `CREATE TABLE thread_events (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        UNIQUE (thread_id, sequence)
      )`,
  `CREATE INDEX conversation_thread_events_thread_seq_idx ON thread_events(thread_id, sequence)`
];

const MIGRATE_V6 = [
  `ALTER TABLE hosts ADD COLUMN max_permission_mode TEXT NOT NULL DEFAULT 'full'`,
  `ALTER TABLE hosts ADD COLUMN last_rejected_protocol_version INTEGER`,
  `ALTER TABLE hosts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE hosts ADD COLUMN home_dir TEXT`,
  `UPDATE hosts SET is_primary = 1 WHERE id = (
        SELECT id FROM hosts WHERE destroyed_at IS NULL ORDER BY created_at ASC LIMIT 1
      )`
];

const MIGRATE_V7 = [
  `ALTER TABLE hosts ADD COLUMN ssh_host TEXT`,
  `ALTER TABLE hosts ADD COLUMN ssh_user TEXT`,
  `ALTER TABLE hosts ADD COLUMN ssh_proxy_jump TEXT`
];

const MIGRATE_V8 = [
  `CREATE TABLE deferred_thread_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
  `CREATE INDEX deferred_thread_messages_thread_created_idx
     ON deferred_thread_messages(thread_id, created_at, id)`
];

const MIGRATE_V9 = [
  `ALTER TABLE deferred_thread_messages ADD COLUMN status TEXT NOT NULL DEFAULT 'queued'`,
  `ALTER TABLE deferred_thread_messages ADD COLUMN paused INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE deferred_thread_messages ADD COLUMN send_after INTEGER`,
  `ALTER TABLE deferred_thread_messages ADD COLUMN failure_reason TEXT`,
  `ALTER TABLE deferred_thread_messages ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
  `UPDATE deferred_thread_messages SET updated_at = created_at WHERE updated_at = 0`,
  `CREATE INDEX deferred_thread_messages_due_idx
     ON deferred_thread_messages(status, paused, send_after, created_at, id)`
];

const MIGRATE_V10 = [
  `CREATE TABLE thread_execution_state (
        thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        requested_mode TEXT,
        effective_mode TEXT,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE TABLE thread_plans (
        id TEXT PRIMARY KEY,
        root_thread_id TEXT NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'completed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE TABLE thread_plan_revisions (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES thread_plans(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        markdown TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (plan_id, sequence)
      )`,
  `CREATE INDEX thread_plan_revisions_plan_seq_idx ON thread_plan_revisions(plan_id, sequence)`,
  `CREATE TABLE thread_plan_tasks (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES thread_plans(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'blocked', 'completed', 'cancelled')),
        sort_order INTEGER NOT NULL,
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('user', 'provider')),
        provider_key TEXT,
        started_at INTEGER,
        owning_thread_id TEXT,
        latest_activity TEXT,
        blocked_reason TEXT,
        user_edited INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE INDEX thread_plan_tasks_plan_order_idx ON thread_plan_tasks(plan_id, sort_order, id)`,
  `CREATE TABLE thread_plan_references (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES thread_plans(id) ON DELETE CASCADE,
        task_id TEXT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        UNIQUE (plan_id, thread_id, task_id)
      )`
];

const MIGRATE_V11 = [
  `ALTER TABLE threads ADD COLUMN pinned_at INTEGER`,
  `ALTER TABLE threads ADD COLUMN pin_order INTEGER`,
  `CREATE INDEX threads_pinned_idx ON threads(pinned_at, pin_order, updated_at)`,
  `ALTER TABLE deferred_thread_messages ADD COLUMN group_boundary_id TEXT`
];

const MIGRATE_V12 = [
  `ALTER TABLE threads ADD COLUMN origin_plugin_id TEXT`,
  `CREATE INDEX threads_origin_plugin_idx ON threads(origin_plugin_id, visibility, archived_at)`
];

const MIGRATE_V13 = [
  `ALTER TABLE thread_plans ADD COLUMN file_path TEXT`
];

const MIGRATE_V14 = [
  `ALTER TABLE hosts ADD COLUMN default_workspace_path TEXT`
];

const MIGRATE_V15 = [
  `CREATE TABLE thread_tabs (
        thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 0,
        tabs_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`
];

const MIGRATE_V16 = [
  `CREATE TABLE thread_plugin_metadata (
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        plugin_id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        PRIMARY KEY (thread_id, plugin_id)
      )`
];

const MIGRATE_V5 = [
  `CREATE TABLE pending_interactions (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        origin_kind TEXT NOT NULL DEFAULT 'provider' CHECK (origin_kind IN ('provider', 'plugin')),
        turn_id TEXT,
        provider_id TEXT,
        provider_thread_id TEXT,
        provider_request_id TEXT,
        plugin_id TEXT,
        renderer_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending', 'resolving', 'resolved', 'interrupted')),
        payload TEXT NOT NULL,
        resolution TEXT,
        status_reason TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        resolved_at INTEGER,
        updated_at INTEGER NOT NULL
      )`,
  `CREATE UNIQUE INDEX pending_interactions_provider_request_idx
     ON pending_interactions(provider_id, provider_thread_id, provider_request_id)`,
  `CREATE INDEX pending_interactions_thread_created_idx
     ON pending_interactions(thread_id, created_at)`,
  `CREATE INDEX pending_interactions_thread_status_created_idx
     ON pending_interactions(thread_id, status, created_at)`,
  `CREATE INDEX pending_interactions_status_created_idx
     ON pending_interactions(status, created_at)`,
  `CREATE INDEX pending_interactions_plugin_status_created_idx
     ON pending_interactions(plugin_id, status, created_at)`
];

/**
 * Requested vs applied permission policy of an existing thread (#772). No row =
 * applied state unknown, revision 0. Additive; no backfill.
 */
const THREAD_PERMISSION_POLICY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS thread_permission_policy (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    requested_mode TEXT NOT NULL CHECK (requested_mode IN ('accept-edits', 'auto', 'full')),
    applied_mode TEXT CHECK (applied_mode IS NULL OR applied_mode IN ('accept-edits', 'auto', 'full')),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    status TEXT NOT NULL CHECK (status IN ('applying', 'applied', 'applied-next-turn', 'restart-required', 'failed', 'blocked-by-ceiling', 'offline')),
    reason TEXT CHECK (reason IS NULL OR length(reason) <= 200),
    session_id TEXT,
    updated_at INTEGER NOT NULL
  )`
];

function applyVersion(database: SqliteDatabase, version: number, statements: readonly string[]): void {
  database.transaction(() => {
    for (const statement of statements) {
      database.exec(statement);
    }
    database.prepare('INSERT INTO runtime_schema_migrations (version, applied_at) VALUES (?, ?)').run(
      version,
      Date.now()
    );
  })();
}

function hasColumn(database: SqliteDatabase, table: string, column: string): boolean {
  return database.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column) !== undefined;
}

/** Keep one environments row per (project, host, path) so v2's unique index can apply. */
export function collapseDuplicateEnvironmentPaths(database: SqliteDatabase): void {
  const duplicates = database
    .prepare(
      `SELECT project_id AS projectId, host_id AS hostId, path
         FROM environments
        WHERE path IS NOT NULL
        GROUP BY project_id, host_id, path
       HAVING COUNT(*) > 1`
    )
    .all() as Array<{ projectId: string; hostId: string; path: string }>;
  const listIds = database.prepare(
    `SELECT id FROM environments
      WHERE project_id = ? AND host_id = ? AND path = ?
      ORDER BY updated_at DESC, id DESC`
  );
  const retargetThreads = database.prepare(
    'UPDATE threads SET environment_id = ? WHERE environment_id = ?'
  );
  const deleteEnvironment = database.prepare('DELETE FROM environments WHERE id = ?');
  for (const group of duplicates) {
    const ids = listIds.all(group.projectId, group.hostId, group.path) as Array<{ id: string }>;
    const keepId = ids[0]?.id;
    if (!keepId) continue;
    for (const extra of ids.slice(1)) {
      retargetThreads.run(keepId, extra.id);
      deleteEnvironment.run(extra.id);
    }
  }
}

const PLUGIN_INTERACTION_SCHEMA = [
  `CREATE TABLE plugin_interactions (
    id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    correlation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (length(payload_json) <= 65536),
    status TEXT NOT NULL CHECK (status IN ('pending', 'acknowledged', 'ack-timeout', 'resolved', 'cancelled')),
    generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    acknowledged_at INTEGER,
    terminal_at INTEGER,
    expires_at INTEGER,
    UNIQUE (plugin_id, project_id, correlation_id)
  )`,
  'CREATE INDEX plugin_interactions_pending_expiry_idx ON plugin_interactions(status, expires_at, created_at)',
  'CREATE INDEX plugin_interactions_plugin_project_status_idx ON plugin_interactions(plugin_id, project_id, status, updated_at)',
  'CREATE INDEX plugin_interactions_terminal_retention_idx ON plugin_interactions(terminal_at) WHERE terminal_at IS NOT NULL'
] as const;

export function migrate(database: SqliteDatabase): void {
  const bootstrap = 'CREATE TABLE IF NOT EXISTS runtime_schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)';
  database.exec(bootstrap);
  const applied = new Set(
    (database.prepare('SELECT version FROM runtime_schema_migrations').all() as Array<{ version: number }>)
      .map((row) => row.version)
  );
  if (!applied.has(1)) applyVersion(database, 1, CREATE_TABLES_V1);
  if (!applied.has(2)) {
    database.transaction(() => {
      collapseDuplicateEnvironmentPaths(database);
      for (const statement of MIGRATE_V2) database.exec(statement);
      database.prepare('INSERT INTO runtime_schema_migrations (version, applied_at) VALUES (?, ?)').run(
        2,
        Date.now()
      );
    })();
  }
  if (!applied.has(3)) applyVersion(database, 3, MIGRATE_V3);
  if (!applied.has(4)) applyVersion(database, 4, MIGRATE_V4);
  if (!applied.has(5)) applyVersion(database, 5, MIGRATE_V5);
  if (!applied.has(6)) applyVersion(database, 6, MIGRATE_V6);
  if (!applied.has(7)) applyVersion(database, 7, MIGRATE_V7);
  if (!applied.has(8)) applyVersion(database, 8, MIGRATE_V8);
  if (!applied.has(9)) applyVersion(database, 9, MIGRATE_V9);
  if (!applied.has(10)) applyVersion(database, 10, MIGRATE_V10);
  if (!applied.has(11)) applyVersion(database, 11, MIGRATE_V11);
  if (!applied.has(12)) applyVersion(database, 12, MIGRATE_V12);
  if (!applied.has(13)) applyVersion(database, 13, MIGRATE_V13);
  if (!applied.has(14)) applyVersion(database, 14, MIGRATE_V14);
  if (!applied.has(15)) applyVersion(database, 15, MIGRATE_V15);
  if (!applied.has(16)) applyVersion(database, 16, MIGRATE_V16);
  if (!applied.has(17)) applyVersion(database, 17, [
    'CREATE INDEX thread_events_thread_type_seq_idx ON thread_events(thread_id, type, sequence)'
  ]);
  if (!applied.has(18)) applyVersion(database, 18, [
    `CREATE INDEX thread_events_turn_start_idx ON thread_events(
      thread_id,
      COALESCE(json_extract(payload, '$.event.scope.turnId'), json_extract(payload, '$.scope.turnId')),
      sequence
    ) WHERE type = 'turn/started'`
  ]);
  if (!applied.has(19)) applyVersion(database, 19, [
    'ALTER TABLE deferred_thread_messages ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE deferred_thread_messages ADD COLUMN retry_at INTEGER',
    'CREATE INDEX deferred_thread_messages_retry_idx ON deferred_thread_messages(status, paused, retry_at)'
  ]);
  if (!applied.has(20)) applyVersion(database, 20, [
    'CREATE TABLE host_join_codes (hash TEXT PRIMARY KEY, host_id TEXT NOT NULL, expires_at INTEGER NOT NULL, redeemed_at INTEGER)',
    'CREATE INDEX host_join_codes_expiry_idx ON host_join_codes(expires_at)',
    'CREATE INDEX host_join_codes_host_idx ON host_join_codes(host_id)'
  ]);
  if (!applied.has(21)) applyVersion(database, 21, [
    `CREATE TABLE product_terminal_sessions (
      id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL CHECK (length(record_json) <= 2097152)
    )`
  ]);
  if (!applied.has(22)) applyVersion(database, 22, [
    `CREATE TABLE host_event_receipts (
      host_id TEXT PRIMARY KEY REFERENCES hosts(id) ON DELETE CASCADE,
      instance_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      ack_json TEXT NOT NULL
    )`
  ]);
  if (!applied.has(23)) applyVersion(database, 23, [
    `CREATE TABLE conversation_event_outputs (
      event_id TEXT PRIMARY KEY REFERENCES thread_events(id) ON DELETE CASCADE,
      output_path TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`,
    'CREATE INDEX conversation_event_outputs_expiry_idx ON conversation_event_outputs(expires_at)',
    'CREATE TABLE conversation_history_maintenance (key TEXT PRIMARY KEY, thread_id TEXT NOT NULL, sequence INTEGER NOT NULL)',
    `CREATE INDEX thread_events_diff_cleanup_idx ON thread_events(thread_id, sequence)
      WHERE type = 'turn/diff/updated'`
  ]);
  if (!applied.has(24)) applyVersion(database, 24, [
    `CREATE TABLE conversation_event_pruning_cursors (
      policy TEXT PRIMARY KEY, thread_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      upper_sequence INTEGER NOT NULL, phase INTEGER NOT NULL,
      root_id TEXT, capacity_id TEXT
    )`,
    ...CONVERSATION_PRUNING_INDEXES
  ]);
  if (!applied.has(25)) applyVersion(database, 25, [
    // Performance polling must not sort all connections or scan idle history.
    'CREATE INDEX host_sessions_recent_idx ON host_sessions(host_id, created_at)',
    `CREATE INDEX threads_live_host_idx ON threads(host_id)
      WHERE status IN ('starting', 'active', 'stopping')`
  ]);
  if (!applied.has(26)) applyVersion(database, 26, [
    `CREATE TABLE provider_model_catalogs (
      host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      models_json TEXT NOT NULL CHECK (length(models_json) <= 2097152),
      selected_only_models_json TEXT NOT NULL CHECK (length(selected_only_models_json) <= 2097152),
      acp_mode_json TEXT CHECK (acp_mode_json IS NULL OR length(acp_mode_json) <= 262144),
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (host_id, provider_id, scope_key)
    )`,
    'CREATE INDEX provider_model_catalogs_fetched_idx ON provider_model_catalogs(fetched_at)'
  ]);
  if (!applied.has(27)) applyVersion(database, 27, PLUGIN_INTERACTION_SCHEMA);
  if (!applied.has(28)) applyVersion(database, 28, [
    `CREATE TABLE dispatch_admission_generations (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
      overrideable INTEGER NOT NULL DEFAULT 1,
      reason TEXT,
      updated_at INTEGER NOT NULL
    )`
  ]);
  // Candidate builds also used 27 for prompt-history indexes. Repair either
  // upgrade lineage without rewriting migration history or existing data.
  if (!applied.has(29)) applyVersion(database, 29, [
    ...PLUGIN_INTERACTION_SCHEMA.map(statement => statement.replace(/^CREATE (TABLE|INDEX) /, 'CREATE $1 IF NOT EXISTS ')),
    "CREATE INDEX IF NOT EXISTS thread_events_user_history_idx ON thread_events(created_at DESC, id DESC) WHERE type = 'client/turn/requested'",
    "CREATE INDEX IF NOT EXISTS threads_visible_project_idx ON threads(project_id, updated_at DESC) WHERE visibility = 'visible'"
  ]);
  if (!applied.has(30)) applyVersion(database, 30, [
    `CREATE TABLE IF NOT EXISTS conversation_archive_compactions (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      compacted_through INTEGER NOT NULL,
      compacted_at INTEGER NOT NULL
    )`
  ]);
  if (!applied.has(31)) applyVersion(database, 31, CONVERSATION_PRUNING_WORK_SCHEMA);
  // Replayable like 29-31: a repaired lineage may run it over a table that already has the column.
  if (!applied.has(32)) applyVersion(database, 32, [
    // Absolute-epoch edit lease for the queued-message editor. A deadline, not a
    // flag, so an abandoned editor (or a restart) cannot hold the queue forever.
    ...(hasColumn(database, 'deferred_thread_messages', 'edit_held_until')
      ? []
      : ['ALTER TABLE deferred_thread_messages ADD COLUMN edit_held_until INTEGER']),
    `CREATE INDEX IF NOT EXISTS deferred_thread_messages_edit_hold_idx
       ON deferred_thread_messages(edit_held_until) WHERE edit_held_until IS NOT NULL`
  ]);
  // Host name provenance: NULL = legacy unknown, 1 = user-owned, 0 = app/alias-owned.
  if (!applied.has(33)) applyVersion(database, 33,
    hasColumn(database, 'hosts', 'name_user_set') ? [] : ['ALTER TABLE hosts ADD COLUMN name_user_set INTEGER']);
  // Some pre-release builds recorded v33 before applying its ALTER TABLE. Keep
  // this repair separate so opening those databases restores the missing column.
  if (!applied.has(34)) applyVersion(database, 34,
    hasColumn(database, 'hosts', 'name_user_set') ? [] : ['ALTER TABLE hosts ADD COLUMN name_user_set INTEGER']);
  // Other pre-release builds subsequently reused v34 and v35. Migration
  // history alone cannot establish the column, so v36 repairs every lineage
  // that predates this version.
  if (!applied.has(36)) applyVersion(database, 36,
    hasColumn(database, 'hosts', 'name_user_set') ? [] : ['ALTER TABLE hosts ADD COLUMN name_user_set INTEGER']);
  // Threads whose provider session was opened and not released by the user.
  // Thread status only tracks turns, so this is what survives a daemon restart.
  if (!applied.has(37)) applyVersion(database, 37, [
    `CREATE TABLE IF NOT EXISTS thread_open_sessions (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      opened_at INTEGER NOT NULL
    )`
  ]);
  // Thread title provenance: 'prompt' = placeholder the auto-namer may replace,
  // 'auto' = auto-named, 'user' = explicit. NULL (legacy, forks, plugin threads) is fixed.
  if (!applied.has(38)) applyVersion(database, 38,
    hasColumn(database, 'threads', 'title_source') ? [] : ['ALTER TABLE threads ADD COLUMN title_source TEXT']);
  // Branch builds used 33/34 for enrollment capabilities and 35 for host purpose.
  // Keep 35 replayable, including its prerequisites; v39 repairs main/pre-release
  // histories that already recorded those IDs without the peer schema. v37
  // (thread_open_sessions) and v38 (title_source) are owned by main, so the branch
  // replay-repair moved from 37 to 39. Never rewrite history or overwrite persisted
  // capabilities, names, or link uses.
  for (const version of [35, 39]) {
    if (!applied.has(version)) applyVersion(database, version, [
      ...(hasColumn(database, 'hosts', 'enrollment_capability')
        ? []
        : ["ALTER TABLE hosts ADD COLUMN enrollment_capability TEXT NOT NULL DEFAULT 'execution' CHECK (enrollment_capability IN ('execution', 'peer.forward'))"]),
      // Server-minted: a join code decides its redeemed enrollment's capability.
      ...(hasColumn(database, 'host_join_codes', 'enrollment_capability')
        ? []
        : ["ALTER TABLE host_join_codes ADD COLUMN enrollment_capability TEXT NOT NULL DEFAULT 'execution' CHECK (enrollment_capability IN ('execution', 'peer.forward'))"]),
      ...(hasColumn(database, 'hosts', 'purpose_kind')
        ? []
        : ["ALTER TABLE hosts ADD COLUMN purpose_kind TEXT NOT NULL DEFAULT 'execution' CHECK (purpose_kind IN ('execution', 'plugin-link'))"]),
      // Purpose is display metadata, never an authorization source.
      "UPDATE hosts SET purpose_kind = 'plugin-link' WHERE enrollment_capability = 'peer.forward'",
      `CREATE TABLE IF NOT EXISTS host_link_uses (
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        plugin_id TEXT NOT NULL CHECK (length(plugin_id) BETWEEN 1 AND 128),
        scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 256),
        label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
        since INTEGER NOT NULL,
        PRIMARY KEY (host_id, plugin_id, scope)
      )`,
      'CREATE INDEX IF NOT EXISTS host_link_uses_plugin ON host_link_uses(plugin_id)'
    ]);
  }
  if (!applied.has(40)) applyVersion(database, 40, [
    `CREATE TABLE IF NOT EXISTS peer_review_messages (
      id TEXT PRIMARY KEY, owner_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
      body TEXT NOT NULL, transport TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','approved','delivered','discarded')),
      revision INTEGER NOT NULL DEFAULT 1, config_generation INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS peer_review_owner ON peer_review_messages(owner_thread_id, status, created_at)'
  ]);
  if (!applied.has(41)) applyVersion(database, 41, [
    `CREATE TABLE IF NOT EXISTS record_conversations (
       thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
       record_key TEXT NOT NULL UNIQUE, resource_key TEXT NOT NULL, page_json TEXT NOT NULL, first_request_id TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS record_conversations_resource ON record_conversations(resource_key)'
  ]);

  if (!applied.has(42)) applyVersion(database, 42,
    hasColumn(database, 'record_conversations', 'first_dispatch_started') ? []
      : ['ALTER TABLE record_conversations ADD COLUMN first_dispatch_started INTEGER NOT NULL DEFAULT 1']);
  if (!applied.has(43)) applyVersion(database, 43, THREAD_PERMISSION_POLICY_SCHEMA);
  // Local Harness previews used versions 44–47 for thread indexes and server tables.
  // Reconcile both histories once. Never replace or retimestamp an existing record.
  function applyShared(version: number, statements: string[]) {
    if (!applied.has(version)) return applyVersion(database, version, statements);
    database.transaction(() => {
      for (const statement of statements) database.exec(statement);
    })();
  }
  // Activity cards need the latest state of every task, including tasks started
  // before the visible page. Keep unrelated tool output out of that scan.
  if (!applied.has(44) || !applied.has(48)) applyShared(44, [
    `CREATE INDEX IF NOT EXISTS thread_events_background_tasks_idx
      ON thread_events(thread_id, sequence) WHERE ${BACKGROUND_TASK_EVENT}`
  ]);
  // Outline caches key on (latest sequence, event_revision). Appending a
  // delta advances the sequence by itself. Bump the token only when a change
  // could leave the sequence unchanged or allow its reuse. Watch the previous
  // row before INSERT OR REPLACE implicitly deletes it, even across threads.
  // Existing threads can keep a null token until the first such change.
  if (!applied.has(45) || !applied.has(48)) applyShared(45, [
    ...(hasColumn(database, 'threads', 'event_revision') ? [] : ['ALTER TABLE threads ADD COLUMN event_revision TEXT']),
    `CREATE TRIGGER IF NOT EXISTS thread_revision_created AFTER INSERT ON threads
      BEGIN UPDATE threads SET event_revision = hex(randomblob(16)) WHERE id = NEW.id; END`,
    `CREATE TRIGGER IF NOT EXISTS thread_revision_inserted BEFORE INSERT ON thread_events
      WHEN EXISTS (SELECT 1 FROM thread_events WHERE thread_id = NEW.thread_id AND sequence >= NEW.sequence)
        OR EXISTS (SELECT 1 FROM thread_events WHERE id = NEW.id AND thread_id <> NEW.thread_id)
      BEGIN
        UPDATE threads SET event_revision = hex(randomblob(16))
        WHERE id IN (NEW.thread_id, (SELECT thread_id FROM thread_events WHERE id = NEW.id));
      END`,
    `CREATE TRIGGER IF NOT EXISTS thread_revision_deleted AFTER DELETE ON thread_events
      BEGIN UPDATE threads SET event_revision = hex(randomblob(16)) WHERE id = OLD.thread_id; END`,
    `CREATE TRIGGER IF NOT EXISTS thread_revision_updated AFTER UPDATE ON thread_events
      BEGIN UPDATE threads SET event_revision = hex(randomblob(16)) WHERE id IN (OLD.thread_id, NEW.thread_id); END`
  ]);
  // Full scrollback pages are keyed by absolute UTF-16 offset. The session
  // row keeps the most recent fragment and owns removal of all its pages.
  if (!applied.has(46) || !applied.has(48)) applyShared(46, [
    `CREATE TABLE IF NOT EXISTS product_terminal_output_pages (
       session_id TEXT NOT NULL REFERENCES product_terminal_sessions(id) ON DELETE CASCADE,
       start_offset INTEGER NOT NULL CHECK(start_offset >= 0),
       data BLOB NOT NULL CHECK(typeof(data) = 'blob' AND length(data) BETWEEN 2 AND 16384 AND length(data) % 2 = 0),
       PRIMARY KEY(session_id, start_offset)
     ) WITHOUT ROWID`
  ]);
  if (!applied.has(47) || !applied.has(48)) applyShared(47, [
    'CREATE INDEX IF NOT EXISTS threads_created_id_idx ON threads(created_at, id)',
    'CREATE INDEX IF NOT EXISTS threads_origin_created_id_idx ON threads(origin_plugin_id, created_at, id)'
  ]);
  if (!applied.has(48)) applyVersion(database, 48, [
    `CREATE TABLE IF NOT EXISTS server_action_receipts (
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL, action TEXT NOT NULL, fingerprint TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','approved','completed','denied','unconfirmed')),
      result TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL,
      PRIMARY KEY(thread_id,operation_id)
    )`,
    `CREATE TABLE IF NOT EXISTS server_delegations (
      child_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL, created_at INTEGER NOT NULL, reported INTEGER NOT NULL DEFAULT 0,
      UNIQUE(parent_id,operation_id)
    )`,
    `CREATE TABLE IF NOT EXISTS server_idle_compaction (
     thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, identity TEXT NOT NULL,
     model TEXT NOT NULL, sequence INTEGER NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL,
     input_tokens INTEGER NOT NULL, state TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS server_idle_due ON server_idle_compaction(state,due)'
  ]);
}

export { CREATE_TABLES_V1 as SCHEMA_STATEMENTS_V1 };
