# Codex skill loading

## Duplicate skill entries

When a new Codex thread starts, Zana checks for matching single-file copies in the machine’s shared agent skills folder. If a Zana plugin copy has the same name and identical file contents as a skill in the thread’s managed snapshot, Codex can hide the shared copy for that session. Neither file is changed. Direct Codex sessions and other providers keep their existing catalogs.

Zana skips this optimization for existing native skill rules, manual skills, linked files, additional resources, different versions, and clients that cannot confirm their settings. A new thread checks the current files again.
