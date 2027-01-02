# Zana Harness

Zana Harness is an experimental provider for text conversations with optional image input. It runs on the Zana server and keeps a durable conversation database. A registered Project determines which tools and data the thread can use. The Project’s machine can be offline while the agent talks to a model or uses a server-based tool.

## Start a conversation

1. In **Plugins**, enable **Zana Harness**. It ships disabled. Open its **Settings** and find **Model accounts**.
2. Choose **Add API key** beside OpenAI, Anthropic or Google. Enter an account label and key, then choose **Save key**. Zana encrypts the saved credentials using this device’s protected storage. If protected storage is unavailable, use the server environment option below.
3. Optionally choose a **Default model**. Start a new thread, choose a Project and select **Zana Harness** in the provider picker. After you enable or disable a provider, reopening the picker checks for changes. Use **Reload models** to retry a failed discovery.
4. Ask a text question, such as “List my enabled schedules, then report the three with the most open errors.” If a tool needs a connected service, that service must also be available.

## Manage model accounts

The selected account for each provider is the default for new threads. Existing threads keep their account across restarts. To switch, choose a model labeled with the desired account in the thread picker. A switch applies on a new turn. Finish running work first. A removed account requires a new choice. A thread bound to a server environment credential continues to use that source.

The CLI and SDK accept the same qualified model identifier shown in the provider catalog, including the opaque account suffix, through the existing model option. Use the entire identifier. Credentials stay in protected storage. A model without a suffix uses the thread’s saved route or the initial default.

**Refresh models** reads the catalog of configured providers. The catalog lists models bundled with Zana Harness. Your provider checks account access on the first request. If a request is rejected, check the selected account, key and model access. A CLI subscription alone does not supply API credentials. Requests can incur API charges.

### Retry an API quota refusal

For OpenAI Responses, Anthropic Messages and Google Gemini streaming requests, **Quota fallback account** allows one retry on another saved API key from the same service. It starts off. Choose a key only within the same approved billing scope. This applies to all Projects using that default account. An explicit thread choice, a ChatGPT subscription or a pool route excludes fallback.

The first request must return HTTP 429 before streaming or any tool action. If the alternate account accepts, follow-up model calls after a tool use that account for the rest of the turn. The completed routing entry shows the alternate account label and model input and output tokens when available. The next turn starts with the original account. A rejected alternate request is shown as failed. If both accounts are limited, the error includes the earliest reported retry time when available. Lost responses require manual inspection. There is no automatic retry loop. Select **Off** to revoke future fallback.

### Sign in with ChatGPT on a local desktop

On an eligible local installation, choose **Sign in with ChatGPT** and **Continue with ChatGPT**. Complete the official browser flow on the same computer within three minutes. Eligible requests use your ChatGPT plan or credits. Review usage and revoke access in [ChatGPT settings](https://chatgpt.com/settings/usage). The picker lists compatible models visible to the connected account. Hosted search in this plugin requires a separate OpenAI API key route. Use **Reconnect ChatGPT** to restore a grant. Removing a plan clears the local credentials and attempts remote revocation. If remote revocation fails, disconnect the app in ChatGPT settings.

This integration uses the [open-source sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) with a local callback. Hosted deployments require their own authorization. Claude.ai subscription login is unavailable for third-party applications under [Anthropic’s authentication policy](https://code.claude.com/docs/en/legal-and-compliance). Use a separate Anthropic API key.

### Configure keys on the server

You can also supply credentials to the server process through your secret manager. Restart the server after changing its environment. An active saved key takes precedence over the corresponding environment key. Never paste credentials into chat or save them in a Project.

| Model service | Server environment variable |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic | `ANTHROPIC_API_KEY` |
| Google | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |

An optional `ZANA_HARNESS_MODEL` sets the server default using a listed, qualified model ID. An explicit choice in **Default model** takes precedence. Choose **Server default** to clear that override. The selected model controls available reasoning levels.

The CLI uses the same provider identity and the same server authorization as the composer.

```sh
zcc thread spawn --project <project-id> --provider zana-harness --prompt "Summarize open schedule failures" --wait
```

## Use images and web search

Both features start off. Choose them in the plugin’s **Settings**.

- **Send uploaded images to the model** enables the attachment button for models that accept images. Refresh the model picker after changing this setting. Attach up to four PNG, JPEG or WebP images from the composer, at most 4 MiB combined. Zana reads the uploaded files from this Project’s server attachment storage and sends their image bytes to the selected model service. It rejects arbitrary disk paths, other Projects’ upload references and remote URLs. The provider’s conversation database can retain images.
- **Web search with OpenAI** allows the selected OpenAI model to call `web_search` with a public query. Each invocation can incur search and model charges. Zana sends the query to the OpenAI Responses API and requests one search. It sends the query without the conversation. The default has no fallback. The search has a 30-second deadline and returns at most six citations. Check the linked sources before relying on the answer.

- **Web search with Anthropic** enables Claude search independently. Queries stay with the selected service by default, even when both search providers are enabled.
- **Retry rate-limited OpenAI searches with Anthropic** is a separate opt-in. With both providers enabled, an OpenAI HTTP 429 can send the same public query to Anthropic once using Claude Sonnet 4.6. Both services can charge you. A timeout, denial or empty result stops the request. Both attempts share one 30-second deadline. Turning off either provider or the retry option blocks the fallback.

Web search requires an API key for each enabled service and a model with hosted search support. If a call fails, check account access or select another supported OpenAI model. A failed search does not establish that no results exist.

## Choose how tools are called

The plugin’s **How the agent uses tools** field offers three choices. Use a fresh thread after changing it to compare behavior.

| Choice | Available tools |
| --- | --- |
| Code Mode | Eligible reads are called through JavaScript. This is the default inside Zana Harness. |
| Programs and direct tools | The model can call eligible reads individually or from a program. |
| Direct tools | The model calls individual tools. Program and job controls are unavailable. |

Ordinary actions and tools that must stay visible remain direct. The separate [Codex experiment](codex-code-mode.md) has its own settings. The agent can discover groups with `api()`, inspect method schemas with `api("scheduler")`, and call tools with `await tools.schedule_list({})`. For example, a `zana_program` body can join two reads.

```js
const [list, runs] = await Promise.all([
  tools.schedule_list({}),
  tools.schedule_runs({limit: 100})
])
if (runs.truncated) return {incomplete: true, total: runs.total}
return list.schedules
  .filter(s => s.enabled)
  .map(s => ({name: s.name, count: runs.rows.filter(r => r.scheduleId === s.id).length}))
  .sort((a, b) => b.count - a.count)
  .slice(0, 3)
```

The sandbox provides no direct filesystem, network, credential or process access. The server checks tool selection, session identity and policy. A plugin can opt a safe read into a namespace. Programs cannot choose another thread or Project. A direct action can still have real effects and follows its normal controls.

### Discover direct actions on demand

In **Code Mode**, turn on **Discover direct actions on demand** to load less frequent actions only when needed. The agent can list them with `zana_discover({})`, follow `nextOffset` as `offset`, then inspect a name before calling `zana_action`. For example, inspect `library_read` and use its input schema. Required tools, program controls and approvals stay available. The server checks the original action and its arguments. This experiment starts off and leaves the mixed and direct modes unchanged. Turn it off to restore the full list.

### Read Project information

Use `await tools.zana({method: "help"})` to discover the Project and thread operations. Ask for a method’s arguments with `await tools.zana({method: "help", args: "threads.search"})`. Direct mode offers the same methods through `project_overview`.

`self` identifies the current thread and `projects.get` returns the current Project’s name and ID. `threads.list`, `threads.search` and `threads.get` return summaries of visible, unarchived threads in that Project. Search matches titles only. When `hasMore` is true, pass `next` as `before` even if a search page is empty. `threads.count` groups up to 500 threads by status and flags any remaining rows. These methods do not return conversation bodies. Use `threads.sections` for a provider breakdown, `threads.listRunning` for active work and `threads.children` or `threads.childSummary` for direct children. `threads.backgroundTasks` and `threads.conversationOutline` return task metadata and turn boundaries for the current thread or a visible direct child.

**Read completed child answers** separately enables `threads.output` for the same scope. It returns up to five recent assistant answers, each limited to 4,096 characters. Answers may contain sensitive data. Inspect `truncated` and pass each page’s `next` as `before` to the same method and target. Tool payloads and user prompts are excluded.

On a connected Project machine, `project_files_list` finds relative paths. To let the model read selected text files, turn on **Read project text (experimental)** and start a fresh thread. The direct tool `project_file_read` accepts a relative path to one UTF-8 source or documentation file up to 32 KiB inline. For files up to 2 MiB, request `range: {offset: 0}` and follow `nextOffset` with the same `revision`. Offsets and lengths count UTF-8 bytes. A partial page is never a complete file. If the revision changes, restart at zero. Hidden, sensitive, generated, binary and linked files are excluded. Files can still contain secrets. Enable this only for Projects whose contents you can send to the model provider. The feature requires an updated macOS or Linux host.

A registered Project can live under a hidden folder such as `~/code/.worktrees/feature`. The Harness can read ordinary source files there when you enable Project text access. Reviewed edits and attachment saves use the same checkout rule and still need their own approvals. Common source modules such as `src/auth.ts`, `src/token.ts` and `src/env.ts` are eligible. Credential data such as `token.json`, hidden paths **inside** the Project, credential stores such as `~/.ssh` and `~/.aws`, and Git internals remain protected.

## Resume work and inspect output

The server stores per-thread conversations and program state outside the Project. A resumed thread reuses its own provider ID and database. If a server restart interrupts a model turn, Zana reconciles the original request ID. It does not blindly repeat a tool with an unknown outcome. Check the target service before retrying an interrupted action. A manual stop cancels the pending turn.

A program can keep up to 64 KiB of JSON state with `store(key, value)` and `load(key)`. Failed or partial calculations leave state unchanged. Programs can return up to 256 KiB. Results above 8 KiB return a preview and an output ID. Direct tool text over 50 KiB or 2,000 lines also returns an output ID when it fits the 16 MiB storage limit.

In any mode, call `script_output({id: outputId, offset: 0})` and follow `nextOffset` to read pages of up to 32 KiB without rerunning the tool. Offsets count UTF-16 code units. Use `search` or `grep` for literal text. Each conversation retains its 20 newest large outputs.

By default a program runs for up to 60 seconds and 32 calls. After 30 seconds it returns a job ID and keeps running. Set `yield_after_ms` to change the wait, or use zero or `background: true` to start in the background. Set `yield_after_ms: null` for a foreground-only call with a 15-second deadline and 12 calls. Up to four jobs can run at once. Use a short, non-sensitive `description` to identify each job.

Use `jobs_list`, `jobs_output` and `jobs_stop` in the conversation. Ordinary Stop interrupts the current turn and preserves detached jobs. From the CLI, use `zcc thread background list <id>` and `zcc thread background stop <id> <itemId>` for one job. Use `zcc thread background stop <id> --force` to interrupt the turn and stop all its jobs. A resumed job can reuse completed reads from its journal. Time offline counts toward the deadline. An unresolved read, a changed call sequence, an expired deadline or a conflicting state update can fail the job.

For scheduled checks that do not need a model on each run, use [Code Mode Bot routines](bot-conversations.md#code-mode-routines). A Bot may choose Zana Harness for its authorized agent turns.

## Limits of this experiment

- Machine tools use the registered Project machine. Commands and file changes require separate desktop approval and an eligible local Project. Switching machines and provisioning checkouts are unavailable.
- This version handles text, queued follow-ups, interruption, resume and compaction. File uploads for transfer are separate from model input. Direct MCP clients, session forks and in-flight steering are unsupported.
- An idle provider child can be released and recreated for the next turn. Server data and the Project binding must remain available. The server does not move the conversation database to another machine.
- Disabling the plugin stops its runtime. Re-enable it before resuming its threads. Choosing another provider for a new thread does not transfer conversation history.

## Compare tool modes

Run `node --import tsx plugins/zana-harness/bench/offline.mjs` from the repository root with Node 22 for deterministic checks on synthetic data. The [benchmark instructions](../../plugins/zana-harness/bench/README.md) describe the optional BB adapter and separately enabled live Codex, Claude Code and OpenCode runs. Live tests can incur model charges. They test how clients use the tools. Native provider validation requires its own test account.

## Optional account pool

Set **Approved account pool origin** only for a trusted HTTPS service. Enter its origin without a trailing slash. A compatible account-pool plugin must be installed. Refresh models and choose an entry labeled **Account pool** to opt a thread into the pool. The broker controls eligibility, billing and failover. A lost pool connection never switches to a direct key. To stop using the pool, select a direct model and clear the approved origin.

The first adapter targets OpenAI-compatible streaming Responses requests. The service named `zana-account-pool` exposes `catalog({version:1})` and `acquire({version:1,projectId,threadId,session,model})`. The catalog returns version 1, a generation string, the approved origin and a model ID array. The lease adds the same session ID, a short-lived bearer token and an expiry in epoch milliseconds. The endpoint must support HTTPS POST to `/v1/responses`, preserve the session binding, enforce expiry and report actual usage. The plugin keeps leases in memory and validates availability at turn boundaries. The service must reject revoked tokens immediately. No managed service is installed by Zana Harness.

## Optional model updates

Leave **Trusted model catalog URL** blank to stay offline. A configured HTTPS JSON URL receives conditional requests at startup, on **Refresh models** and every 27 to 33 minutes. Only use a source you control. The service receives no account information. The last validated snapshot remains usable when fetching or saving an update fails. Clearing the URL restores bundled models.

A version 1 catalog has an increasing integer `revision` and up to 48 entries in `models`. Each entry declares a supported provider, ID, name, context and output limits, image and reasoning support, retirement flag and per-million-token costs. The plugin validates the complete file against `plugins/zana-harness/src/remote-catalog.ts`. New rows inherit a bundled adapter. A catalog cannot change a network endpoint, install code, add credentials or override existing bundled models. A retired entry leaves the picker. Select a supported replacement if a restored thread used that model.

## Approved MCP connections

A compatible shared gateway can expose `mcp_catalog`, `mcp_read` and `mcp_action` to Zana Harness. Without that service these tools stay hidden. Catalog pages include the connection label, transport, opaque handle, generation and argument schema. Pass the handle and generation together. Only an operation the gateway classifies as a read can run inside a program. The direct action path requires a reviewed gateway operation. Inspect the result at the destination before retrying any interrupted action.

The optional service contract is `Gateway` in `plugins/zana-harness/src/gateway.ts`, registered as `zana-mcp-gateway`. The gateway owns authentication, approved connection selection, user confirmation, transport routing, cancellation and final authorization. Each handler must resolve the current thread and Project against the authenticated session and recheck its handle before dispatch. An MCP manifest alone does not install this service.

## Read skills

Use `skill_read` or `await tools.skill_read({source: "server", query: "release"})` for eligible server skills. Use source `machine` for the registered machine’s Pi and shared agent skill folders. Choose the returned ID and source to read the instructions. Add a relative `resource` for a referenced text file. Compare the returned version between pages and follow `nextOffset` as `offset`. If the skill changes, search again.

The index provides up to 20 entries per page and scans at most 512 candidate directories. A file can contain up to 256 KiB. Skill instructions do not grant access, run scripts or change permissions. Manual and disabled entries stay out of automatic discovery. Server skills work when a machine is offline. Machine discovery requires a matching host on protocol 57.

## Review actions

The direct `thread_rename` tool can request a new title for the current visible thread. Review the thread and exact title on the desktop before approving. An unavailable approval surface, changed target or expired approval prevents the rename. This tool is excluded from programs and background jobs.

Each request has an operation UUID. Reuse the same UUID and arguments to check a lost reply while the receipt is available. A conflicting request is refused. An unconfirmed action needs inspection before another attempt. Receipts store an action name, a fingerprint, outcome and time without the request text. At 2,048 receipts in a thread, Zana frees space using the oldest completed or denied command receipts older than five minutes. Pending, uncertain and non-command records are preserved. If no records qualify, new actions wait for capacity. To undo an approved rename, review another rename to the previous title.

## Delegate a bounded task

A visible top-level conversation can request a visible child using the direct `delegate_work` action. Choose a listed model and give a short purpose and single-line task. The approval shows the request and model. The child uses the same provider and Project, has a restricted set of read tools and cannot delegate again. The initial turn allows up to four model steps and can incur charges. Up to two delegated children can be active at once. **Child starts per parent each hour** allows four starts in a rolling hour by default. Set it to zero to block new starts while keeping Stop available. These limits count starts and model steps. Charges depend on token use.

Use `threads.children` and `threads.childSummary` to inspect the results. A completed child sends one display-only notice without starting a paid turn. On restart, Zana checks saved completions for visible, unarchived parents and children in the same Project. It restores missing receipts and notices without repeating the task. To stop a child, use `delegate_work` with action `stop`, the child ID and a new operation UUID. Parent Stop does not stop children. Inspect the child list before retrying an unconfirmed start.

## Request a command

**Request Project commands** is off by default. Enable it for a trusted local Project and start a new visible thread. The direct `project_command` tool requests approval for each command. Read the machine, directory and full command before approving. The command runs with your OS user permissions and can access files and the network beyond the initial working directory. It uses a temporary home directory and a minimal environment.

Commands run on macOS and Linux. Enter a single line of visible text. Unicode and repeated spaces work. The approval displays consecutive quoted segments, with each repeated space shown as `\u0020`. The shell receives the exact original text. Control characters, invisible formatting and commands too large to preview are refused.

The default deadline is 30 seconds and the maximum is 90 seconds. Each stream returns up to 64 KiB. The host rejects starts delivered more than two minutes after dispatch. At 2,048 command receipts it reclaims records older than five minutes, keeping running commands and recent stop requests. A burst of recent commands can temporarily fill the available space.

After an interrupted reply, use the original operation UUID with `control: "status"`. An expired receipt can return an unknown result. Check the actual effect before retrying. A request whose server receipt has expired requires fresh approval. Disable **Request Project commands** to prevent new requests.

## Review text edits

**Request reviewed file edits** is separate from shell and read access. It starts off. Use `project_edit` with a fresh operation UUID and a relative path to create a new text file or change a small file. For a change, read a complete range starting at byte zero and supply its revision. An exact edit must match just once. The desktop shows the proposed change using escaped text. Split large changes into smaller exact edits when the preview would exceed the approval sheet.

Files are limited to 32 KiB. A changed revision, a linked path or an existing creation target prevents the change. Review the returned revision. To reverse an edit, read the new revision and request a separate change swapping the before and after text. This action never deletes files or resets the checkout.

## Save a thread attachment

Enable **Save Project attachments** to let a visible thread list its recent stored uploads with `project_attachment` and request a copy to the registered Project machine. File references use the existing structured `localFile` input. The model receives a file notice rather than the file body. Sending an image to the model is a separate setting.

The tool lists up to 24 uploads from the latest 30 requests. Review the exact source, destination, machine and byte count. The destination must be a new file in an existing directory. Data travels in 64 KiB chunks with a 4 MiB maximum and an integrity check before publication. A copy grants no permission to run or parse it. After an uncertain result inspect the destination before retrying.

## Inspect uploaded images

When image input is enabled and the active model can see images, use `project_image({})` to list recent image references for this thread and pass an ID to view one. A foreground script can also use the tool with `yield_after_ms: null`. The script gets dimensions and a scoped image reference. The model gets image bytes and the timeline uses the matching Project image. Background scripts cannot publish pictures.

The server validates actual image content, limits decoded images to 25 megapixels and resizes eligible large inputs to at most 2,048 pixels on the longest edge. It applies orientation and keeps transparency where possible. Inputs above 12 MiB, animated images and invalid data are refused. The original upload is unchanged. The 4 MiB combined model input limit still applies.

## Longer programs

A normal job still has 60 seconds. To allow longer work, set **Maximum program duration in seconds** between 60 and 3,600 and request `timeout_ms` on a program that can yield. The original absolute deadline includes sleep and restarts. CPU bursts, read count and output limits still apply. Use **Concurrent programs on this server** for the shared limit, eight by default, with at most four jobs per thread. Inline programs share these slots and run for at most 15 seconds. A shorter requested timeout also applies. Full capacity refuses work instead of queuing it. Independent state keys merge at completion. Conflicting writes to the same key fail.

## Yield and inspect a job

In a yieldable program, `await yieldControl()` hands the current execution to the background and returns its ID. `await notify(value)` also yields and records a short progress value. Keep progress non-sensitive. Each job accepts at most one notice per minute, 1,024 bytes per notice and 16 notices total. Check the returned `sent` flag. Notices appear in the thread without starting another model request. Inline-only calls with `yield_after_ms: null` cannot yield.

Call `jobs_output` with `id`, `offset`, optional `max_bytes` up to 32,768 and `wait_ms` up to 5,000. Each page contains notice lines followed by the final JSON result. Pass the UTF-16 `nextOffset` unchanged. The offset can stay the same while work continues. Stop paging once it becomes null. A large result may include a separate `script_output` ID.

## Summarize idle conversations

**Summarize long idle threads** is off by default. Enable it only if you accept a background model charge. The initial policy covers Anthropic threads with observed cached input and a known context window. Zana requests long cache retention but a future cache hit is never guaranteed.

The first check is ten minutes after an eligible answer. The size threshold starts at 250,000 input tokens and is capped at 70% of the model window. Active jobs, queued messages and unanswered approvals defer the check. A new request supersedes it. Zana checks again after waiting for admission and drops an ineligible summary without queuing it. Checks stop at 50 minutes, after archival or when you turn the feature off. An interrupted summary is never retried automatically. Manual compaction remains available.
