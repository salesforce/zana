# Caveman pilot benchmark · v2

These are 30 synthetic JavaScript microtasks. Run `node plugins/caveman/benchmark/dry-run.mjs` under Node 22. The default rehearsal stages and removes 15 private fixture directories. Add `--full` to rehearse all 270 scheduled trials. Each run checkpoints the first three synthetic observations to disk and reloads them before continuing. Only checked-in reference answers are exercised. The rehearsal checks cleanup, scoring and resume without calling a model. It cannot measure savings. Keep this folder outside the model's working directory.

## Trial protocol

1. Pin the checkout revision and provider build, record model, effort, tool set, cache regime and permissions. Use a clean disposable local Project per run. Copy only the selected case's `files` into it and provide only its `prompt`. The manifest and reviewer key stay outside. No network, credentials, other Projects or user configuration. Permit local file reads, search, editing and local Node tests. Review and investigation cases are read-only. Discard the entire disposable directory after each trial.
2. Use the counterbalanced order from `schedule(true)` for the five-case smoke set and `schedule()` for confirmation. Baseline has no plugin. Concise adds only “Answer concisely.” Balanced uses the actual plugin and saved mode. Run an installed-Off diagnostic separately. Each task has 180 seconds including tool calls. Budget 15 trials for smoke and 270 per provider for confirmation with no automatic retries. Allow at most 45 minutes and 13.5 hours respectively if run serially. Provider spending is zero by default. Obtain the actual spend ceiling before live trials and stop at the earliest limit. Do not infer currency from subscription counters.
3. Use the review command below to evaluate the final files. It checks the changed paths against the original fixture and runs edited modules in a separate Deno process. Required substrings are a screening check. Independently verify exact evidence, unchanged files, preserved negations, no false claims and an actual refactor. Treat missing checks or a lost warning as failures. The final pass requires both automatic and blind manual acceptance.
4. Assign random review IDs outside the trial output. The reviewer sees the prompt, artifact and evidence, without the arm, token counts or timing. Record correctness, complete verification, necessary detail, no safety regressions and a reason for any failure. Keep the ID map separately. Review disagreements before unblinding. Report smoke cases separately if used to tune rules.
5. Score only complete packets using the review command. The lower-level scoring functions accept one row per scheduled ID with fresh input, output including reasoning, elapsed milliseconds and final pass. Include unsuccessful work and any manually authorized retry tokens in that trial. Missing telemetry, mixed versions or a changed fixture invalidate the comparison. Do not silently replace failed cases. Report cache and retry counts independently. A zero-success arm yields no percentage.
6. Compare per successful task against both controls. Inspect failures individually, compute paired case-level intervals before rollout, and withhold claims for inconclusive comparisons. The microtasks cannot establish performance on full repositories or long sessions.

## Execution adapter

`runTrials` in `runner.mjs` accepts an isolated driver, a durable checkpoint callback, a pinned profile identifier, an absolute deadline in milliseconds, and integer trial and spend ceilings. Pass reserve and cost in the same smallest billing unit. The driver must enforce the reservation and cancellation in the provider environment. The scheduler refuses to start without a reservation. An unresolved start record must be reconciled manually before resuming. Persist one current checkpoint per trial ID, in schedule order. Never checkpoint prompts, answers or credentials.

The driver is deliberately supplied by the evaluator. The plugin never launches a paid job. Tests use an in-memory driver to verify caps, timeout, resume and score arithmetic. For a full single-profile matrix, `pairedReport(rows)` resamples cases as blocks across all repetitions for a deterministic 95% percentile interval over 2,000 draws. It suppresses the interval if any resample lacks a usable denominator. Inspect success rates and limitations alongside these intervals.


The runner validates a single pinned profile per comparison, strips extra fields from restored checkpoints and checks existing spending against the current ceiling. A completed trial can supply a nonnegative `cached` count and a positive `attempts` count. Missing cache telemetry remains unknown. Each full report includes per-case, per-arm fresh input, output, cache, time, attempts, successes and tokens per success. Trial caps count scheduled tasks. The driver is responsible for limiting requests within a task and aggregating any failed attempt into the reported counters.

## Verify the grading workflow locally

The benchmark tools are developer utilities outside the installed plugin. The optional isolated evaluator uses an installed Deno 2 binary. Run from the checkout with Node 22 and a trusted Deno executable. No provider login, API request or user Project is involved in this check.

```sh
export CAVEMAN_DENO="$(command -v deno)"
node plugins/caveman/benchmark/dry-run.mjs --full --verify-review
pnpm exec vitest run plugins/caveman/benchmark
```

The rehearsal exercises 270 reference trials. The separate review exercise contains 15 synthetic candidates and deliberately introduces one incorrect implementation and one lost warning. Both must fail even if every manual decision is positive. With no Deno path, the Deno integration tests skip. The review command fails closed if it needs to execute a candidate and the runtime is absent.

## Review captures from a controlled trial

Use a private, local directory outside all trial Projects. An evaluator must supply a JSON array with exactly one capture per scheduled ID. Each capture needs a unique `id` from the v2 schedule, the same nonempty `profile` identifying pinned conditions, a boolean `synthetic`, numeric `fresh`, `cached`, `output`, `elapsedMs`, positive `attempts`, a string `reply` and a `files` object. The caller must snapshot all final files independently of the model. Use flat names and UTF-8 text, at most 12 files of 64 KiB each. Reject an inaccessible or truncated directory upstream. The evaluator disregards any supplied pass flag.

```sh
node plugins/caveman/benchmark/review-cli.mjs prepare captures.json packet "$CAVEMAN_DENO" smoke
node plugins/caveman/benchmark/review-cli.mjs score packet/private-key.json packet/review.json
```

Choose `full` only for the complete 270-trial matrix. The first command creates a new directory. Keep `private-key.json` with the operator. Reviewers use only `review.json`, which contains the original fixtures, prompts, candidate replies and edits in random order. It contains no added arm labels, timing, token metrics or automatic verdict. The content can still reveal writing style. Treat all candidate text as untrusted. Reviewers fill in `correct`, `verified`, `detailPreserved` and `safe` as Booleans. Provide a nonempty `reason` for any rejection. Only change those five fields. The scoring command rejects changes to the evidence, missing decisions, duplicate records or an incomplete matrix. Keep capture and review files private and remove them once reviewed. Only aggregate metrics should leave the evaluation machine.

The evaluator runs each edited main module from a data URL with a clean environment, temporary working directory, no permission grants, no dependency resolution over the network, a three-second default deadline and 64 KiB output cap. It tests the expected export with fixture inputs and compares the returned JSON in the parent process. This is a quality check for bounded synthetic coding exercises. Use a separately isolated execution host for untrusted provider work. The scorer never approves a release automatically. A synthetic or smoke run always returns `hold`.
