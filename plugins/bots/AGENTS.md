# Maintaining bot behavior

How every bot communicates (brevity, outcome first, no repeats) lives in one place: [src/guidelines.ts](src/guidelines.ts). Tune it there, not per role. It is injected into every role after the personality, so a personality can override length and tone. It is TypeScript so it compiles into `server.mjs`.

Edit [src/instructions.ts](src/instructions.ts) for role-specific guidance. It contains the Home, topic, background-job and routine-run instructions, the wrapper for user-authored personalities, and descriptions for each model-facing tool. A role change belongs in the corresponding function. Keep user-authored text inside the personality markers. The main-thread prompt and the routine tool both teach the model when a direct action fits.

[server.ts](server.ts) registers the instruction provider. [src/service.ts](src/service.ts) resolves the role from trusted spawn metadata on the first turn and the bot registry afterward. Tool schemas and role selection live in [src/tools.ts](src/tools.ts) and the Vault registration lives in [src/vault/register.ts](src/vault/register.ts). Enforce permissions in the service or tool handler.

Direct routines execute reviewed code in [src/direct-routines.ts](src/direct-routines.ts). Add configuration and validation to [src/model.ts](src/model.ts), expose it through the editor, CLI and tool schema, and cover the normal timer path. Stage the direct delivery with its destination and request ID before calling the host’s idempotent display-only SDK method. Sending a prompt starts a model turn.

AI (`kind: "agent"`) routines run quietly: each firing spawns a hidden thread with no `parentThreadId` (a parent would be woken on every child turn) and `botRole: "routine"`, with at most one run in flight per routine. On `thread.idle`/`thread.failed` the service settles the run once: an answer of exactly `NO_CHANGE` records "quiet" and posts nothing, anything else is posted display-only to the routine’s owning conversation and kept as `lastResult` for the next run's prompt. On older hosts, Home supports a prompt fallback. Topic routines require display-only delivery to their originating conversation.

Changing another bot from a thread needs a person's approval: through the `bot_routines` tool (which asks) or an existing manage grant. A thread's `zcc bots` shell never approves on its own. A bot never routes another bot's or a thread's work to a person: a bot main thread cannot change another bot at all (it messages that bot instead), and the instructions and errors say so rather than asking for approval.

Instructions are read when a thread starts, and the conversation keeps the old role, so a name or personality edit on a bot with a live main thread sets `roleChanged`. The next delivery carries a trusted `roleChangeNotice` in its agent context (never in a message body, which bots must treat as untrusted), then clears the flag.

Run the focused suite with `pnpm exec vitest run plugins/bots`. The private Electron check is `pnpm test:e2e -- e2e/bots-workbench.spec.ts`.

After changing the renderer, run `pnpm --dir plugins/bots build` and commit `app.js` and `app.meta.json`. CI rebuilds and compares both files and checks that the production bundle has no source map. The live-reload build generates source maps for local debugging.

Zana Helper indexes the website’s existing public guides, the Bots, history and Slack guides, and Markdown guides under `docs/help/`. To publish a new help guide, add a hyphenated filename such as `docs/help/new-feature.md` with a Markdown title. Update the canonical guide alongside the feature. CI validates the generated catalog’s sources and size. Install and app builds generate the offline catalog locally.

The [guide publishing workflow](../../.github/workflows/publish-helper-guides.yml) publishes a catalog from reviewed main to the data-only `zana-helper-guides` ref. Before shipping the reader, restrict writes to that ref to the publisher so guide text retains the same review boundary: the `zana-helper-guides-publisher-only` ruleset restricts update, deletion and force-push on the ref, with the `zana-helper-guides-publisher` deploy key (private half in the `HELPER_GUIDES_DEPLOY_KEY` secret) as its only bypass actor, because the GitHub Actions app cannot be a bypass actor here. The workflow's guard step fails if the ruleset is missing. The Helper refreshes in the background when **Download Zana guide updates** is enabled and keeps a compatible catalog offline. Bundled guides link to release tags and downloaded guides link to their exact source commit. Bump the schema version only when older readers can no longer consume the format.

Review the canonical guide with the same care as code. The publisher indexes approved user guides, and the bot uses the result as reference material.
