# Give managed threads shared coding instructions

Use a Markdown file when you want the same guidance to reach managed threads across providers. Zana adds these files when it builds a provider session, including when it starts a fresh session to resume a thread. Editing a file leaves a running session alone.

## Choose a scope

- **All projects on this Zana server.** Write `AGENTS.md` in the server’s data directory. The installed app normally uses `~/.zcc/AGENTS.md`. A development instance normally uses `~/.zcc-dev/AGENTS.md`. The configured data directory takes precedence. This guidance travels with a managed thread to its execution host.
- **One checkout.** Write `.zcc/AGENTS.md` at the root of the project environment on the machine running the thread. A nested working directory still uses that root. Each worktree needs its own copy. Check whether your repository ignores `.zcc/` before relying on Git to distribute the file. Keep unrelated local state private.
- **A short preference in Settings.** Custom Instructions stores one shared value of up to 4,096 characters for all projects on the host. You can also use `zcc instructions get`, `set` and `clear`. These commands manage the setting independently of the files.

For example, a checkout’s `.zcc/AGENTS.md` might contain the following.

```md
Use Node 22. Run the focused tests for each changed package.
When changing a command, update the CLI guide and test its error output.
```

## What the agent receives

Zana keeps existing host and plugin guidance first. It then labels the user file and finally the project file. Treat project content as repository guidance. It grants no permissions and cannot override user instructions. Review it before using an unfamiliar checkout, and keep secrets out of both files.

Zana does not walk parent directories or reread the provider’s own root `AGENTS.md` or `CLAUDE.md`. Native provider discovery remains independent. CLI Agent terminals keep their provider-specific configuration.

Use regular UTF-8 files of at most 16 KiB each. Empty, invalid, unreadable, linked and oversized files are skipped. If an entire section would exceed the 100,000-character session limit, Zana leaves it out to preserve earlier instructions. A restricted skill selection excludes both files. An isolated unattended launch, a legacy remote-tool proxy launch or a resume without a provisioned checkout skips the project file.
