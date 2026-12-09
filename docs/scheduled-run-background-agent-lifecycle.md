# Scheduled Run Background-Agent Lifecycle

Hook-capable scheduled runs with `autoCloseOnFinish` now use main-owned Task lifecycle state before closing a session.

On an SSH-backed project, a supported agent sends its Stop hook through Zana’s SSH reverse tunnel, even when the scheduled session runs in the background. Zana closes the finished session so the next scheduled run can start. If the remote host rejects the forward, SSH exits and Scheduler records the failure. Enable remote MCP to let a scheduled Claude agent on SSH file a run report.

1. Parent `Stop` with no pending Task children closes session immediately.
2. Parent `Stop` with pending children marks run finished and defers close for up to 10 minutes.
3. `SubagentStop` reducing count to zero does not close session. Parent can process child result, publish inbox/Slack output, and file `schedule_report`.
4. Later parent `Stop` with zero pending children closes session once.
5. Missing child completion records `error: background subagent timed out` before expected close. Exit-time reconciliation preserves that error.

Non-hook providers retain existing 30-minute watchdog behavior. Parent Stop callbacks remain fire-and-forget.

For a local background Claude run with auto-close enabled, Scheduler also checks for a saved run report and 15 seconds of uninterrupted idle time. This lets it close the terminal when the Stop callback is missing. The fallback waits while tools or subagents are active and leaves API-error recovery, unresolved user input, and sessions opened for interaction alone.
