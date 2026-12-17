# Org-string scan

A local check that blocks a push, or reports a tree, when files, commit messages or identities contain strings you do not want in a public repository. The patterns live in a file outside the checkout. The repository ships only the mechanism, this format description and tests with fake patterns, so it never publishes what it is meant to hide.

The scan is separate from Zana verification and the optional TinyNod review (see [Native runtime isolation](native-runtime-isolation.md#pre-push-verification) and [TinyNod local review](tinynod-local-review.md)). It is the first gate in pre-push and runs before either of them, so a blocked push sends nothing to a review gateway.

It never prints a matched value, a pattern, Git's own error output, an error message or a stack trace. Reports name a commit, a file and a line, nothing more. A file name can itself match a pattern, and then the name is the matched value, so it is never printed: a path match shows as `(path #N)` and a content match in such a file shows as `(path matched #N):LINE`. `N` is the file's 1-based position in a Git listing (see [Resolve a path number](#resolve-a-path-number)); it comes from entry order only and reveals nothing about the name. Any unexpected internal error prints one fixed line, `scan failed (internal); failing closed`, and exits 1.

## Where the pattern file lives

The first of these that is set wins.

| Order | Location |
| --- | --- |
| 1 | `ZANA_ORG_SCAN_PATTERNS` (path to the file) |
| 2 | `$XDG_CONFIG_HOME/zana/org-scan-patterns.txt` |
| 3 | `%APPDATA%\zana\org-scan-patterns.txt` (Windows) |
| 4 | `~/.config/zana/org-scan-patterns.txt` |

Rules enforced before the file is read:

- It must not be inside the checkout or its Git directory (after resolving symlinks, including the main checkout when you work in a linked worktree), and must not be tracked.
- It must be a regular file. A directory, FIFO or device is refused without being read. Ownership, mode and size are checked on the opened file, not only on its path.
- On macOS and Linux it must be owned by you and not writable by group or others; otherwise the scan fails closed. Run `chmod 600` on it. If it is only readable by others, the scan warns once.

If the file is missing, or exists but has no patterns after comments, blank lines and `allow-path:` lines (the `empty` state), the pre-push hook prints one notice (a different one for each case) and the push proceeds. Contributors without a file are never blocked. `--tree`, `--range` and `--worktree` exit 2 in both cases.

The scan also warns, naming the directory, if the directory holding the file is writable by group or others and not sticky, because others could then replace the file.

## File format (version 1)

```text
# zana-org-scan v1
# Lines starting with # are comments (only at the start of a line).
example-org
lit:example-org.internal
re:example-org-[0-9]+
allow-path:docs/fixtures/**
ident:Example Person
ident:re:example-org\.invalid$
```

- The `# zana-org-scan v1` header is optional, and trailing whitespace after it is ignored. If line 1 starts with `# zana-org-scan v` it must be exactly that header with major version 1: a malformed header (`v`, `vX`, `v1.0`, `v1 extra`) or a different major version is rejected. The same text on any other line is an ordinary comment.
- Every other line is a pattern. A plain line, or one starting with `lit:`, is a literal. Matching is case-insensitive.
- `re:` starts a regular expression (JavaScript syntax, Unicode mode, case-insensitive).
- `allow-path:<glob>` exempts matching file paths from content and path checks. `*` stays within a directory, `**` crosses directories, `?` is one character. Repeated `**` collapse into one, and a glob with more than 8 wildcards is invalid, to keep matching fast.
- `ident:` patterns are checked only against author and committer name and email, as `Name <email>`. They use `re:` or a literal after the prefix.
- Only a byte-order mark and carriage returns are stripped from the pattern file. Spaces inside or at the end of a line are part of the pattern. A trailing carriage return on scanned text is ignored, so `$` patterns match CRLF files.
- Invalid lines fail the whole file: an empty pattern, a pattern that matches the empty string, a literal shorter than 3 characters, a regular expression that does not compile, a pattern longer than 512 characters, or more than 500 patterns. The error names line numbers only (the first 20, then `and N more`). A pattern file over 1 MiB is rejected with its own message.
- Every line is tested whole, however long, so `^`, `$` and long `re:` matches behave as written. Cost is bounded by the worker's hard time budget (`ZANA_ORG_SCAN_TIMEOUT_MS`), which fails closed.

## Commands

| Command | What it scans |
| --- | --- |
| pre-push hook | What the push adds: added lines of each pushed commit, commit messages (including `Co-authored-by` trailers), annotated tag messages, changed and renamed paths, and author and committer identities (`ident:` patterns only). |
| `pnpm scan:org` | Every file in the `HEAD` tree (`--tree`). |
| `pnpm scan:org:push` | Commits in `origin/main..HEAD` (`--range`). |
| `node scripts/org-string-scan.mjs --worktree` | Tracked files as they are on disk, including uncommitted edits. Opt-in. |

The hook scans commits not already on the remote you are pushing to. If that cannot be determined (an unknown remote, a remote with no remote-tracking refs, or a remote commit you do not have locally), it falls back to excluding what `refs/remotes/origin/main` already has.

Output lines are `<sha12> path:line`, `<sha12> (path matched #N):line`, `<sha12> (path #N)`, or `<sha12> (message|author|committer|tag message)`; tree scans print `path:line`, `(path matched #N):line` or `(path #N)`. A skipped file whose name matches is listed as `(path matched #N)`. The line number is the line in the pushed version of that commit. Control characters, bidirectional controls and line separators in printed paths are shown as `?`. Annotated tags are followed through every nested layer and each message is scanned.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Clean, or the hook skipped because there is no (or an empty) pattern file. |
| 1 | Matches found, or a fail-closed error (invalid, oversized, non-regular or unsafe pattern file, matching time budget exceeded, unexpected Git error, any internal error). `--tree` and `--worktree` also exit 1, with a notice, when run outside a Git repository. A match wins over skipped files: matches plus skips exit 1, not 3. |
| 2 | Nothing scanned: `--tree`, `--range` or `--worktree` with no pattern file, or one with no patterns. |
| 3 | A tree scan skipped files it could not fully read (over the size cap, over the file-count cap, unreadable), and found no matches. The listing shows the first 50 skipped files, then `... and N more skipped`; a skipped file whose own name matches a pattern is listed as `(path matched #N)`. Binary files, Git LFS pointers, symlinks and submodules are counted, not treated as skipped. |

When the commit-count cap or time cap is reached the scan is reported as `SCAN INCOMPLETE` and the push proceeds, so a large push is never blocked by the cap itself. Adjust with `ZANA_ORG_SCAN_MAX_COMMITS` (default 500) and `ZANA_ORG_SCAN_MAX_MS` (default 20000). Matching runs in a worker thread with a hard budget, `ZANA_ORG_SCAN_TIMEOUT_MS` (default 30000); exceeding it fails closed and kills any Git processes the worker started. `ZANA_ORG_SCAN_MAX_FILE_BYTES` (default 1 MiB) and `ZANA_ORG_SCAN_MAX_FILES` (default 100000) bound tree scans.

## Day-0 runbook

Use this when you first create a pattern file, to find values already in the tree.

1. Create the file outside the checkout and `chmod 600` it.
2. Check your uncommitted edits too: `node scripts/org-string-scan.mjs --worktree`.
3. Check what is committed: `pnpm scan:org`. Exit 1 lists every match by file and line.
4. Fix the files, commit, and run `pnpm scan:org:push` before pushing.

5. A `#N` in the output is a position, not a name. Resolve it locally (see below); the result is the matched value, so keep it in your terminal.

The scan does not rewrite history. Values already in earlier commits stay there; handle them separately.

### Resolve a path number

Run these in the repository, replacing `N` with the number. The numbers are positions in the same listing the scanner reads, so they hold until the tree or index changes.

| Scan | Command |
| --- | --- |
| `--tree` (HEAD) | `git ls-tree -r -z --name-only HEAD \| tr '\0' '\n' \| sed -n 'Np'` |
| `--worktree` | `git ls-files -z \| tr '\0' '\n' \| sed -n 'Np'` |
| hook or `--range`, commit `<sha12>` | `git log -1 --format= --cc -p -M --no-color --text <sha12> \| rg '^diff --' \| sed -n 'Np'` |

For commits, `N` is the position among that commit's changed files in the order Git emits them (a rename counts once, under its new name; a merge lists only files with a combined `--cc` diff, which can omit a file that each parent changed in a different hunk, so use the `--cc` command above, not `diff-tree`). The command prints the `diff --git` / `diff --cc` header line at position N, which contains the name. `tr` and `sed` need a POSIX shell; on Windows run the Git command in Git Bash or WSL, or pipe it to `Select-Object -Index (N-1)` after splitting on NUL (for example `(git ls-files -z) -split "`0" | Select-Object -Index (N-1)`). A path containing a newline splits across lines under `tr`; use `-z`-aware tooling for those.

## False positives

1. Make the pattern more specific.
2. Add an `allow-path:` line for the file, in your external pattern file (never in the repo).
3. Last resort: `git push --no-verify`. That skips every pre-push gate, including Zana verification and the TinyNod review, not only this scan.

## Getting the pattern file

The list names the strings it hides, so the repository can never carry it. Maintainers keep one canonical copy in a private internal location and hand it to internal contributors out of band. Copy it to the path above with mode 600, or point `ZANA_ORG_SCAN_PATTERNS` at it. Contributors without the file are not affected: the hook skips with a notice.

Enforcement does not depend on every contributor having the file. CI (#1118) reads the same list from the repository secret `ZANA_ORG_SCAN_PATTERNS_TEXT`, writes it to a private temporary file outside the checkout, and runs `--range` over the commits the PR adds:

- Pull requests from the same repository run the scan in `.github/workflows/org-string-scan.yml` (job "Org string scan"), a plain `pull_request` job. Its log lists locations (commit, file, line), never matched values. An unset secret fails the job rather than passing an unscanned PR.
- Pull requests from forks never receive secrets. `.github/workflows/org-string-scan-handoff.yml` only uploads the PR number and head commit (its `fork-handoff` job). `.github/workflows/org-string-scan-fork.yml`, a `workflow_run` job that GitHub runs from the default branch when the handoff completes, downloads it, fetches the commits from this repository's `refs/pull/N/head` ref and scans them with the secret. It never checks out or runs fork code and discards the scanner's output. Rerun `pnpm scan:org:push` locally to see locations.
- The required check is **"Org string scan (required)"**. For same-repo and Dependabot PRs it is a job of `org-string-scan.yml` that depends on the "Org string scan" job and passes only when that job passed. It is a job of the PR workflow, so it owns its check suite. It has no job-level condition (only `always()`), because a skipped required check counts as passing. A required result re-posted through the checks API can be filed under an unrelated suite: on PR #1224 GitHub filed it under "Dependency review" and the merge box kept showing "Expected — Waiting for status to be reported" although the API and `isRequired` were fine.
- Fork PRs cannot be scanned in the PR workflow (no secrets). There the job "Org string scan (required)" waits (up to 20 minutes, polling every 20 seconds) for a check run named **"Org string scan (fork result)"** on the PR head commit, from GitHub Actions, and passes or fails with it. `org-string-scan-fork.yml` scans from the default branch and posts that result with the workflow token (`scripts/org-string-scan-report.sh`, `CHECK_NAME`, `VERIFY_ATTEMPTS=0`). "Org string scan (fork result)" is not a required check: the required check stays a job of the PR workflow and owns its suite. An earlier design had both the PR job (failing for forks) and the API-posted result share the required name; on fork test PR #1243 the in-PR failure kept showing after the API-posted success, so "the latest result under a name wins" does not hold across check suites. A fork PR awaiting approval has no run, so it stays blocked. If the fork scan job breaks after the handoff, it posts a failing result. If the handoff artifact is missing (kept 7 days), the fork job posts nothing, the required job times out and fails. Push a commit, or close and reopen the PR, to scan again. Failing closed is deliberate: making the job pass or skip for forks would let a fork PR show green before its scan ran.
- Dependabot PRs scan in the PR workflow with the Dependabot secret, like same-repo PRs. Commits that `dependabot-lockfile-sync.yml` pushes with the workflow token do not fire `pull_request`, so that workflow dispatches the scan on every Dependabot PR head that has no result (re-run a failed one from the Actions tab); the job in `org-string-scan-dispatch.yml` carries the required name. That workflow runs only on `workflow_dispatch`, because a job of that name skipped on pull request events would register a skipped check. The dispatched run scans the commit it starts on, so if Dependabot pushes between the sync choosing a head and the run starting, the run scans the newer head and the check lands there. A Dependabot branch cut before `org-string-scan-dispatch.yml` reached main has no such workflow; the sync prints a warning and skips it, and `@dependabot rebase` fixes it. A Dependabot PR can wait up to an hour for its check; run the "Dependabot lockfile sync" workflow from the Actions tab to speed it up.
- The check comes from GitHub Actions, not from a dedicated GitHub App, so it is not pinned to a trusted source: a job with the same name in a PR's own workflow files would also satisfy it. The `main-review` ruleset requires a code-owner review of every diff, which includes any such workflow change, so treat a PR that touches `.github/` as needing that review before merge.
- A head can end up with two results (a failed scan that is later re-run and passes). GitHub evaluates the latest result under the name. Verified on a same-repo test PR: failure then success rolled up as success, a later failure after a success rolled up as failure, and a re-dispatched scan after a failure rolled up as success. So re-running a failed scan from the Actions tab clears it, and a stale success cannot hide a later failure. This was verified for results in the same suite or dispatch runs only; it does not hold for two results in different suites, which is why the fork path no longer posts under the required name.
- A posted check run can exist on the commit yet not count in the merge box. On fork PR #1168 the check was posted 43 seconds after the push and showed "Expected — Waiting for status" for about two hours, until the scan was re-run. The cause is not proven; the timing points at GitHub registering the run against the PR while the push was still settling. `org-string-scan-report.sh` therefore checks, through GraphQL `isRequired`, that every open PR for the commit counts the posted result, and reposts it up to three times (20 seconds apart) if not. If it is still not counted, the reporter job fails with a pointer to re-run the Org string scan workflow. If GitHub links no open PR to the commit yet (the lookup lags, and can be empty for fork heads), the reporter waits and rechecks, then ends with a `::warning::` that the check could not be verified: it never reports that as verified. `VERIFY_ATTEMPTS` and `VERIFY_DELAY_SECONDS` tune this; `VERIFY_ATTEMPTS=0` disables it. The check can still be stuck on a PR from before this fix: re-run the "Org string scan" workflow from the Actions tab.
- To start enforcing it, in the `main-checks` ruleset replace the required check "Org string scan" with "Org string scan (required)" (source: GitHub Actions) once it has posted on a same-repo PR.
- CI sets `ZANA_ORG_SCAN_STRICT=1`: a scan that hit the commit or time cap exits 1 instead of passing, so a huge PR cannot slip past. Locally the cap stays a warning.
- The fork workflow only takes effect once it is on the default branch, so the gate cannot protect the PR that introduces it.
- Fork scans leak one bit per run (pass or fail) about the pattern list, so a fork author could probe it. In repository Settings → Actions → General → "Fork pull request workflows from outside collaborators", choose "Require approval for all outside collaborators" so a maintainer approves every fork run before it executes.
- The secret is a snapshot. After the local pattern file changes, run `gh secret set ZANA_ORG_SCAN_PATTERNS_TEXT < ~/.config/zana/org-scan-patterns.txt`.
- Dependabot PRs run in this repository but GitHub gives them only Dependabot secrets, so the scan in the PR workflow fails with "ZANA_ORG_SCAN_PATTERNS_TEXT is not set" until the same value is stored there too: `gh secret set --app dependabot ZANA_ORG_SCAN_PATTERNS_TEXT < ~/.config/zana/org-scan-patterns.txt`. Refresh both stores together. Without it, "Org string scan (required)" fails on the PR run. `dependabot-lockfile-sync.yml` does not treat that failure as a result: it dispatches the scan on the head (the dispatched run is started by the workflow token, so it reads the Actions secret), and that later result replaces the failure. It dispatches once per head; if that dispatch fails, re-run it from the Actions tab. Lockfile commits the sync pushes do not fire `pull_request`, so they are scanned only by the dispatch.
- A same-repo PR runs its own copy of the workflow and scanner, so someone with write access could change them to leak the secret. Treat write access as trusted, as for any other repository secret.

## What it does not do

A local hook is a convenience, not a control. These all skip it: `--no-verify`, an unset `core.hooksPath`, a fresh clone without hooks, bots, forks, pushes through a web UI or API, and squash merges made on GitHub. Without a pattern file, or with `--no-verify`, the TinyNod review sees an unscanned diff. The enforced version is the CI check described above. It reuses the same matcher and file format (`scripts/org-string-scan/matcher.mjs`). The matcher's `parsePatterns` returns `{ version, patterns, ident, allowPaths, errors, ok }`; a consumer must check `ok` (equivalently `errors`) before trusting `patterns`, because any invalid line invalidates the whole file. Compiled patterns are opaque (`{ line, test(text) }`) and print as `[redacted]`.

Known limits:

- Pure renames report nothing for content; the new path is still checked.
- File paths are checked even for files the scan cannot read (too large, symlinks, over the file cap), but the contents of those files are not.
- Binary files and files marked `-diff` or `binary` in `.gitattributes` are scanned as text in pushes, so their added lines can match. Tree scans still skip files with NUL bytes in the first 8 KiB.
- Authors are not compared with GitHub users.
- The hook reads local refs; stale remote-tracking refs can make the hook scan more or less than a server would see.

## Testing the mechanism

Tests use made-up sentinels such as `ZZ-FAKE-ORG-1` and always point `ZANA_ORG_SCAN_PATTERNS` at a temporary file. Do not add real values to tests, docs or fixtures.
