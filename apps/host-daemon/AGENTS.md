# host-daemon — launch & spawn notes

## Spawn-plan assembly in PtyManager.create()

Local-spawn argv/env assembly lives in `PtyManager.create()` and dispatches through the per-profile `LaunchProvider`. `@zana-ai/zcc-spawn-plan` is the pure helper library it draws on (monolithic `buildSpawnPlan` was retired when providers took over identity + layering).

**Invariants:**

1. **Assembly precedence order is exact and observable.** Base profile args → AppConfig globals (in args) → sessionIdArgs → claudeMcpArgs → projectSettings → PERSONA → hookArgs → per-tab extraArgs. Then `mergeAllowedTools(argv, inboxAllow)` from `argv-utils.ts` folds every `--allowedTools` into one last-wins flag. Reordering any layer changes spawned argv.

   **Persona MCP allowlist** (`persona.mcpServers`, exclusive: absent = all, `[]` = only `zcc-inbox`, list = those plus `zcc-inbox`; a context filter, not a security boundary) applies inside the existing layers and does not reorder them. Claude interactive: `prepareSessionMcpFile` writes a per-session `<tmpdir>/zcc-session-mcp/<sessionId>.json` (0600, removed on session end) built from sanitised user and project definitions (credential fields stripped, allowlisted names plus `zcc-inbox` only) and passed through `claudeMcpArgs` with strict MCP config. Claude isolated: the same allowlist filters the generated automated config. Codex and OpenCode have no clear-all switch, so `mcp-allowlist-disable.ts` disables unlisted user servers by name (names only; no definition or credential is read or emitted). Matching is always `mcpAllowlistCovers`. Harnesses without MCP support and SSH sessions ignore the allowlist. Auth stays with the harness.

2. **Golden-argv net is the regression contract.** `apps/host-daemon/src/__tests__/pty-golden-argv.test.ts` snapshots `create()`'s `{command, args, env}` (UUIDs normalized to `<SID>`) across profile × persona × projectSettings × scheduled × overseer × pinned-session × heap-ceiling matrix. A diff in that `.snap` means you changed launch behavior — regenerate only if intended.

3. **Historical import surface preserved via re-exports.** `pty.ts` re-exports `personaArgs_build`, `cleanExtraArgs`, `extractPinnedSessionId`, `applyHeapCeiling`, `buildAutoModeSettings` so test files importing from `../pty.js` keep working. New code should import spawn-plan helpers from `@zana-ai/zcc-spawn-plan` directly.

4. **`buildRemoteCmd` shares the same pure helpers** (`resolveLaunch`, `computeAutoModeActive`, `resolveEffectiveModel`, `personaArgs_build`, `projectSettingsArgs`, `cleanExtraArgs`, `buildHookSettings`) but assembles its own remote precedence. A change to a shared helper touches both local and remote spawn paths; keep them in lockstep (see `pty.ts createRemote()` remote-parity hot-zone note).

5. **Session identity env is main-authorized.** `ZCC_PROJECT_ID` (and `ZCC_THREAD_ID` only when main supplies a binding) are set from the spawn context in `create()`/`createRemote()`; ambient values inherited from a parent session are cleared first. Both ride the tmux identity env file (`SESSION_IDENTITY_ENV_KEYS`) so a pane never inherits the tmux server snapshot. The env is a hint: `GET /api/v1/sessions/self` authenticates by session credential.

   Known limit: main-owned local PTYs have no thread binding and are not product-server terminal records, so `ZCC_THREAD_ID` is unset for them and `/sessions/self` answers 404 (the CLI falls back to the spawn-time env). Native tool policy requests from such a PTY carry `sessionId` (the PTY id) and `surface: 'pty'`; the plugin-facing `threadId` then equals the session id and is not a thread record. A PTY main does bind to a thread sends that `threadId`.

**Why:** Dispatching through providers eliminated duplicate identity logic; precedence order is the observable contract; pure helpers enable remote/local sharing.

**When changing:**
- Run `apps/host-daemon/src/__tests__/pty-golden-argv.test.ts` and regenerate snapshots only if the argv change was intended.
- Verify both local (`create()`) and remote (`buildRemoteCmd`) paths if touching a shared helper.

## Launch IDENTITY registry-dispatched

Launch identity is registry-dispatched via `apps/host-daemon/src/harness/registry.ts`, the `MAIN_MODULES` analogue for interactive harnesses (Rule 6). Per-profile launch identity — concrete provider id, tab title, capability descriptor, base command/args — lives only in per-harness folders (`harness/claude/`, `harness/shell/`, …) + the registry (`HARNESS_REGISTRATIONS`), never re-inlined in core launch logic.

Core resolves a profile via `providerFor(profile)` and reads `.title(...)`, `.capabilities(...)`, `.resolveBaseLaunch(...)`. The seam owns only identity; byte-sensitive argv/env/hook assembly stays in `PtyManager.create()` (drawing on `@zana-ai/zcc-spawn-plan` pure helpers).

**Invariants:**

1. **`providerFor` is total over registered profiles.** Every registered profile is served by exactly one provider. The `?? leastCapable` (`LeastCapableProvider`) fallback is a defensive floor for an unknown persisted profile (degrades to the non-featureful shell floor, never crashes the spawn). Adding a harness = one `harness/<id>/` folder + one `HARNESS_REGISTRATIONS` entry in `registry.ts`, zero caller edits.

2. **Providers are stateless value objects.** Registry is a boot-time constant, not rebuilt per `createWindow` (Rule 3: nothing to subscribe/dispose).

3. **`pty.ts` tab title delegates** to `providerFor(profile).title(profile)`, byte-identical to old inline map, asserted by golden-argv net (which snapshots `create()`'s title).

4. **Two source-text guards protect the seam.** `apps/host-daemon/src/__tests__/rule6-launch-provider.guard.test.ts` fails if `'claude-code'` id or a bare launch-profile comparison reappears in `pty.ts`. Existing `packages/domain/src/launch-provider.guard.test.ts` forbids a re-rolled `isClaudeProfile` triplet. Keep the two `-suffix` claude profile literals on separate lines in provider code (a one-line pair trips the dedup guard).

**Why:** Providers own identity so concrete harness ids stay out of core (Rule 6); the seam owns identity only, not argv/env assembly.

**Guards:**
- `apps/host-daemon/src/__tests__/rule6-launch-provider.guard.test.ts` (no `'claude-code'` literal in `pty.ts`)
- `packages/domain/src/launch-provider.guard.test.ts` (no re-rolled `isClaudeProfile` triplet)

**When changing:** Run both guard tests.

## Cursor binary that is Grok Build

`cursor-agent` can be the current Cursor CLI, Grok Build (`--version` prints `grok 2.x ...`), or the older date-versioned CLI. Both are supported; Grok Build is not second-class. The registration's `probeEngine` tags the installed version `grok-engine:<real version>` (`version-floor.ts`, via `installedHarnessVersion`); the number is never rewritten into Cursor's date scheme. `versionFloorDecision(installed, floor, engineFloors)` judges a tagged version only against that engine's reviewed floor, never Cursor's date floor: `CursorProvider.engineEvidenceFloors(evidenceId)` for routing evidence (opening prompt, live-listed models, `auto`/`default`) and `engineExecutionEvidenceFor` in `evidence-registry.ts` for plan / interactive / accept-edits / autonomous. Floor today is `GROK_ENGINE_FLOOR` (2.0.21, the probed build). An id with no engine entry reads unavailable (`no reviewed evidence for Grok Build`): add one only after probing it on Grok Build.

**One product, one picker entry.** Cursor and the standalone `grok` family can be the same product, so pickers show it once. `HarnessVerifyResult.engine` (set by the registration's `probeEngine`, carried over `provider.status` as the optional `engine` field) is the signal; the rule is `harnessPresentation(rows)` in `packages/domain/src/harness-adapter.ts`, driven by a one-line `ENGINE_PRODUCTS` table (no family ids in app logic). The standalone `grok` binary installed: Grok Build is the entry and Cursor is hidden, even when `cursor-agent` is the legacy CLI. Otherwise, when `cursor-agent` is Grok Build: the Cursor entry stays but is labelled "Grok Build", and the absent standalone entry is hidden. Legacy `cursor-agent` with no `grok` binary: Cursor keeps its name. `harnessAdapterDescriptorsFromVerify` applies it as `label` and `supersededBy` on the descriptor. This is presentation only: the hidden family stays registered, enabled, launchable and valid as a saved value (persona `baseProfile`, project `launchDefault`, `defaultHarness`, schedules, goals); pickers display it as the shown family (`presentedFamily` / `presentedProfile`) without rewriting what is stored, so nothing needs migrating. The server thread picker (`buildThreadExecutionOptions`) hides the matching `acp-*` provider the same way but keeps the requested one listed under the shown name; spawn gating (`isThreadProviderOffered`) is unchanged. The CLI agent composer (`LegacyAgentHomeComposer`) and the command palette follow the same rule from the descriptors: the hidden entry is not offered, a saved or remembered pick of it displays as the shown entry (`shownHarnessId`) and still resolves and launches as saved (`withSupersededFamilies`), and the composer waits for the first descriptor load before resolving its harness so a saved pick is not replaced by the default. A Squad seat whose explicit model the engine does not offer throws `UnofferedEngineModelError` (launch-provider.ts), whose `safeMessage` is the `engineModelRejection` text, so admission returns that text instead of the generic `Team route facts could not be evaluated`; other admission failures are unchanged.

Probed on grok 2.0.21 (read-only, not logged in): the parser accepts `--mode {ask,plan}` (value-checked), `--force`, `--yolo`, `--trust`, `--resume [id]`, `--model`, `--plugin-dir`; `--list-models` prints `  * default (default)` (parsed by `cursor-model-catalog.ts`); the opening prompt is a positional argument. Session effect of `--mode plan` / `--force` was NOT run end-to-end (no login), so re-check when a logged-in Grok Build is available. Differences: a remote (ssh) seat is still refused on Grok Build (the remote plugin cannot enforce denies), and a local Grok Build seat's sessions are not resumable. Model levels (low / medium / high) on Grok Build: Cursor's static ids are not in Grok's catalog, so `CursorProvider.engineAdapter('grok')` offers only `auto` / `default` plus the live `--list-models` set. A level whose tier rules match nothing in that set runs on Grok's own default model (`tierFallback`, no `--model`, no `modelPin`); it never denies and never reports a level-specific model. The server preflight re-resolves the level through `withHarnessEngine` using the tagged installed version; `probeEngine` is pure (it only reports the engine for that probe output); no engine is stored on the shared provider, whose `adapter` is always the Cursor catalog, so probing a local Grok Build never changes what a later legacy, remote or other-project launch sees. `engineEvidenceFloors` counts a model as Grok-reviewed only when the launch's own `withHarnessEngine(provider, 'grok')` adapter lists it. Legacy Cursor keeps its static level mapping unchanged. The tag stays host-internal (settings rows and `provider.status` carry only the plain version).

Engine-aware level resolution reaches every site that resolves a `modelLevel` against the Cursor catalog, through one helper, `withInstalledEngine(provider, installedVersion)` (`launch-provider.ts`): the server launch preflight (`execution-routing.ts`: CLI agent, Squad seat, schedule launches), Team snapshot and admission (`resolveSlotModel` in `apps/desktop/src/team-model-routing.ts`), Modern squad slots (`host.ts`) and plugin thread spawn (`resolvePluginThreadRouting`, fed by `installedVersionReader` in `plugin-harness-routing.ts`). A failed or absent version read keeps the shared catalog. An explicit model id on the Grok engine must be `auto`, `default` or an id the binary's own `--list-models` names; any other (a static Cursor id such as `claude-opus-5-high`) is refused at every one of those sites with one message from `engineModelRejection` (`launch-provider.ts`; `Grok Build 2.0.21 does not offer model X; available: ...`). The listing is `discoverEngineModelTargets` (all listed ids, not the folded picker catalog), reached from the server through the `models` CLI-discovery query. An unknown engine, legacy Cursor, or an unavailable/empty/failed listing refuses nothing and keeps the pre-engine path. The save-time `checkPluginHarnessRouting` loop has no host, so it keeps the shared catalog (non-strict, cannot throw). Remote launches cannot reach static Cursor ids (all `scope: ['local']`).

Known gap: the Grok view reads the shared `discoveredModels`. `CursorProvider.engineAdapter('grok')` keeps the `auto` / `default` sentinels plus whatever the provider's shared `discoveredModels` holds, and `registration.refreshCatalog` fills that inventory from the LAST probed binary (one process-wide provider, no per-host or per-cwd key). Which ids count as Grok-listed evidence therefore follows that last refresh: another host, project or binary refreshed in between (or a legacy binary's listing) can change what the Grok view offers, and a launch's own `--list-models` read (`unofferedEngineModel`) is the only per-launch check. Accepted for now and not changed here; a fix keys the inventory by host and binary. Remote launches never use the Grok view (they keep the shared catalog and are not engine-refused), and both an explicit id and a level on a local engine-tagged binary resolve through `withHarnessEngine` in the server preflight.

## OpenCode role/model coupling

OpenCode agent discovery uses bounded temp-file capture (`opencode agent list` + `opencode debug agent`) in `apps/host-daemon/src/harness/opencode/provider.ts`. Its live consumer is launch-time preflight, not the picker: `discoverRoleTargets`, called from `preflightStructuredRouting` in `apps/server/src/services/launch/execution-routing.ts`, validates the picked `--agent` role and blocks the spawn (`role target unavailable`, surfaced as `Structured execution unavailable: …` error toast) when the role is not directly-launchable (non-subagent, non-hidden) agent.

Launch preflight resolves ONLY the picked role: `discovery.roles(roleId)` -> `CliDiscoveryRequest.roleId` (optional, `roles` query only) -> host `discoverRoleTargets({ roleId })` -> `runOpenCodeRoleDiscovery`, which runs `agent list` and `debug agent <roleId>` in parallel (one CLI call of latency; the id must match the agent-heading grammar or no process is spawned). Without `roleId` (catalog/settings, warm-up) the full path runs one `debug agent` per primary agent. A completed full catalog answers later role lookups from cache (`OpenCodeAgentDiscoveryCache.peek`); role-scoped entries are cached per (command, cwd, role) and dropped by a full refresh of that cwd. An older daemon rejects the unknown strict `roleId` key, hence `HOST_RPC_PROTOCOL_VERSION` 54 (now 55 after the #861 prompt-text ops).

**Launch budget (one launch = one 10s control request, `REQUEST_TIMEOUT_MS`).** Version, role and model probes start together in `preflightTerminalExecution` and the server queue is keyed per host AND query, so the worst case is max(), not sum(): model probe <= 6s (`OPENCODE_MODEL_PROBE_TIMEOUT_MS`), role lookup <= 7s (`OPENCODE_DISCOVERY_BUDGET_MS`; cold typical = one CLI call, ~2.4s on a slow telemetry shim), version one CLI call: ~7s worst case. Failures are typed `list-failed` (the `agent list` phase: spawn, timeout, exit, parse), `debug-failed` or `invalid-debug-metadata`, never an opaque timeout; the launch then falls back to static roles. Never reintroduce a sequential `await` between these probes. Full-catalog debug concurrency scales with cores (2-4, `openCodeDebugConcurrency`).

CLI Agent picker no longer runs discovery — it sources native roles from the same ACP session-mode list the Modern composer uses (`catalogEntry.acpMode`, from `acp-opencode` `session/new` `mode` configOption), so both surfaces show identical, plain-named list. A picked mode that maps to a subagent (surfaced as a mode but not directly launchable) is offered in the picker yet rejected at preflight — deliberate.

**A picked native role and a forced catalog `--model` are mutually exclusive — the role wins, carrying no model.** An OpenCode agent pins its own model; forcing a catalog model alongside `--agent <role>` overrides that pin and dies with `ProviderModelNotFoundError` (dead session / exit 64) on any install whose provider inventory differs from a previously saved model selection.

**Enforced at two layers** (forced model reaches argv from more than the composer):

1. Composer (`LegacyAgentHomeComposer` `launch()`) builds `adapterEntry` as role-XOR-model, so per-tab model isn't co-sent.

2. Authoritative gate at argv assembly: resolved native role suppresses the injected `--model` from any source (per-tab / persona / project / global `harnessRouting`), via `provider.nativeRolePinsModel` capability flag (`BaseLaunchProvider` default `false`; `OpenCodeProvider` `true`, Rule-6-clean — no provider literal in core). `pty.ts create()` gates both `modelTarget.contribution` splices on `suppressModelForRole = roleTarget.targetId && provider.nativeRolePinsModel`. Remote paths (`base-provider.ts simpleRemoteExec`, `OpenCodeProvider.buildRemoteCommand`) gate identically.

Composer fix alone was insufficient — observed exit-64 came from global routing (`~/.zcc/config.json harnessRouting.byAdapter.opencode.modelTargetId`), which composer can't clear.

**Launch-boundary fixture** (`e2e/fixtures/bin/opencode`) reproduces the failure: its bare TUI exits 64 when `--model` rides with `--agent` (any model id) or on a retired provider namespace in a bare `--model`, so positive `reviewer` launch passing proves the model was dropped.

**OpenCode model catalog** comes from the installed `opencode models` inventory for the current launch context. The shared adapter has no installation-specific provider IDs, model IDs or portable tier ladder. Provider grouping uses each exact model ID’s namespace; opaque model names do not establish capability tiers. Explicit model IDs and authorized model pins stay verbatim. A missing inventory invents no fallback catalog. Startup repair clears stale saved model/provider pins without guessing replacements across namespaces.

**Why:** Electron child-process runtime differs from Node/shell. Piped stdout truncated at 8192 bytes in observed failure while shell/Vitest returned complete payload. Temp-file capture with explicit bounds + cleanup on every path is the proven mechanism. A native role pins its model; forced model conflicts must be suppressed at spawn, not only at composer.

**When changing discovery, filtering, IPC, launcher, or model catalog, run both:**

1. Deterministic launch-boundary spec:
   ```
   pnpm test:e2e -- e2e/opencode-launch-boundary.spec.ts
   ```
   Proves preflight `discoverRoleTargets` resolves directly-launchable role (spawns) and rejects subagent role (`role target unavailable` toast) at real Electron boundary.

2. Live ACP mode list:
   ```
   ZCC_LIVE_OPENCODE=1 npx playwright test e2e/opencode-agent-picker.spec.ts -g 'actual project agents'
   ```
   Against this actual project + HOME config — proves live ACP mode list reaches picker with plain names.
