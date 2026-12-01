Give your agents a memory that survives across threads, projects, and providers. The agent reads a short catalog of past learning at the start of each turn. It saves new learning when that helps future work.

## What you get

- Global memories for user preferences and cross-project habits.
- Project memories for commands, conventions, decisions, and verified quirks.
- A summary catalog that ZCC adds to the agent's instructions on every turn. The catalog holds summaries only, up to 3,900 characters.
- A table in the plugin settings for reviewing, correcting, and deleting shared global and Project memories.
- A bot’s Library for searching, reviewing, correcting and forgetting its own memories. Choose a conversation and **Remember last reply** to edit the name, summary and details before saving.
- Kinds, tags, importance, pinning, provenance, and version history for each record.

## How it works

The agent uses the `zcc memory` CLI. `zcc memory search` finds summaries with keyword search. `zcc memory get` reads one complete record. `zcc memory add`, `zcc memory update`, and `zcc memory forget` change the store with version checks. `zcc memory catalog` and `zcc memory history` list summaries and past versions.

Project writes use the project of the current thread. Global writes must pass `--scope global`. The bundled `memory` skill teaches the agent when to search and what to save. The plugin rejects text that looks like a secret or a prompt injection.

New memories saved through the bot profile, and entries tagged for the bot by its own thread, belong to that bot instance. Older explicitly tagged shared references are read-only in its profile. The native catalog, search and CLI use the current bot thread to resolve access to its own entries.

## Requirements

Disable provider-native memory in Settings under Providers to avoid duplicate or conflicting stores. The CLI connects to the local ZCC server. Some provider sandboxes ask for approval before they allow that connection.
