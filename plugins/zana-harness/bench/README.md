# Harness comparison

From this directory on Node 22 run `node --import tsx offline.mjs`. It uses only synthetic data and exercises the real session tools, including byte-for-byte saved output recovery. Run `python3 -B -m unittest test_live` for the scoring controls. No provider credentials or BB checkout are required.

The optional BB adapter expects a reviewed local ESM bundle of get-bb/bb at ac5d62512f369d487caca0da3648238f9300bcac. Build the exports createCodeMode, createScriptLedger and renderCodemodeBuiltinsSection from plugins/bb-harness/src/code-mode.ts and createServerHarness and PI_CONTEXT from harness.ts, using BB’s dependency patches and Pi 1.12.0. Set ZANA_BB_BUNDLE to its absolute path on a trusted test machine. Missing adapters are skipped. Never run untrusted bundles in CI. The Pi fixture only forwards a caller’s script. It does not generate answers.

## Live tests

On an isolated POSIX test machine with authorized CLI logins, use `python3 -B live.py --live codex > codex.jsonl`. Repeat with claude and opencode, setting ZANA_BENCH_MODEL to the chosen OpenCode provider/model. This incurs model usage. Each client runs two synthetic datasets, three tasks, up to four arms and an 85-second timeout per trial. Claude has two additional spill-file controls with Read enabled. The main arms have no spill-file reader. Set ZANA_BENCH_REPEAT=1 for a separate second pass. Each attempt starts a new process. Provider cache warmth must be assessed from observed cached tokens because local restarts do not clear remote caches.

Run `python3 summary.py codex.jsonl claude.jsonl opencode.jsonl` to report medians, sample sizes and paired differences by client, arm and pass. The three read operations are identical across arms. Direct exposes the individual calls, Zana Code Mode includes job and output controls, and the reduced test arm exposes only the script entry. BB uses its own instructions and structured tool results. The reduced arm is a measurement control and should never be used for production jobs. Only completed calls with the required untruncated reads can score. A correct final line with extra commentary is reported separately. A missing measurement is not a zero. No prompt, raw model answer, tool result body or credential belongs in a published row.

Run `node --import tsx --test check.mjs` to check fixture isolation. To rebuild the optional adapter, use `node build-bb.mjs /path/to/bb /path/to/reviewed/node_modules`. This extracts only the pinned sources from an existing local Git object into a new temporary directory, applies BB’s own patch to a private copy of Pi Code Mode, and prints the bundle path. Supply jpeg-js 0.4.4 and pngjs 7.0.0 in the reviewed dependency directory. The checkout and installed dependencies are left untouched. Remove the printed temporary directory when finished.

For the opt-in discovery experiment, set ZANA_BENCH_CATALOG to the absolute path of a reviewed synthetic DynamicTool JSON array containing the same three read names plus representative action declarations. This rotates only current Code Mode and discovery with the same array, twelve trials per client. The fixture refuses every operation outside its three reads. The schema index is metadata only. Never use private instructions, credentials or real Project data in a test catalog.

## Native provider verification

Build the plugin host using the repository production build, then run `node --conditions=source --import tsx plugins/zana-harness/bench/native.mjs` from the repository root. The default uses synthetic keys, reads the packaged catalogs, starts and reopens a disposable conversation in a new child process, and removes its private directory. No turn is submitted.

For an explicitly approved live run, use a dedicated, non-production account with a provider-enforced budget, isolated from personal accounts. Make only the selected test key available through a secret manager using `ZANA_TEST_OPENAI_API_KEY`, `ZANA_TEST_ANTHROPIC_API_KEY` or `ZANA_TEST_GEMINI_API_KEY`. The live flag also requires `ZANA_TEST_ACCOUNT_CONFIRMED=non-production-with-budget`. Add `--live openai`, `--live anthropic` or `--live google` to the command. Add `--search` only with explicit approval for a billable public query. The program never imports CLI credentials. Providers receive synthetic prompts and images only.

Allow up to five turns per selected provider, each with a 75-second watchdog. Provider billing can include multiple model calls per turn. Set the monetary limit on the test account itself. Missing test keys produce a blocked row. No failed or ambiguous operation is automatically retried. The JSON report includes model and build identity, turn outcomes, timings, observed reads, available token counts and cleanup status. It deliberately omits request bodies and credentials.

For a complete **offline transport simulation**, add `--simulate --search` to the native command. It runs the compiled OpenAI adapter with an in-memory Responses stream, a synthetic credential and a fixed image fixture in a temporary copy of the child. It exercises one program read, a second turn after restarting the child, image transport, a search citation and cancellation. It never calls the public API. The fixture checks the presence of image input and returns a predetermined color. Only live mode uses a randomized image and tests real visual understanding.

## Program capacity

Run `node --import tsx capacity.mjs` from this directory for twelve rounds of eight conversations sharing a four-slot server coordinator. Add `--soak` for 360 rounds. The load generator rotates admission order and cancels one job every third round. It checks capacity, successful completion, cancellation and released slots. Peak RSS is for the single load-generator process, not a fleet of separate daemons.

Run `node --import tsx long-job.mjs` for a 61.5-second delayed read with an 80-second job deadline. Both commands use synthetic data, temporary directories and local SQLite stores. No inference or service connection is involved.
