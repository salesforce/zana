Delegation presets are user-defined; Tasks ships with none. Before dispatching
work, use `zcc tasks preset list` and create a preset if the required one does
not already exist. Dispatch requires an existing preset.

Create or update the same execution selection exposed in the Tasks UI with
`--provider`, `--model`, `--reasoning`, and optional
`--service-tier default|fast|none`:

```sh
zcc tasks preset create --name "Codex high" --provider codex \
  --model gpt-5.6-sol --reasoning high --service-tier fast \
  --permission auto
```

`preset update` accepts the same flags; `--service-tier none` clears a tier.

When automating, persist one UUID per intended worker before invoking
`zcc tasks dispatch KEY --preset NAME --request-id UUID --json`.
After a timeout inspect `zcc tasks dispatch-status KEY --request-id UUID --json`
on the same installation. Reuse the original ID with the same inputs. Treat
`pending` and `unknown` as unresolved. Never automatically switch keys to
bypass them. Check `comment.deliveryState` after `comment --notify --json`.
Only `accepted` confirms the Thread service accepted the message.
