// Match the server's event decoder, including older wrapped events. Do this in
// SQLite so command output, diffs and workflow snapshots never enter V8 merely
// to compute a badge. Each task event carries its complete current state.
export const EVENT_JSON = `CASE
  WHEN NOT json_valid(payload) THEN NULL
  WHEN json_type(payload, '$.type') = 'text'
    AND json_type(payload, '$.threadId') = 'text'
    AND json_type(payload, '$.scope.kind') = 'text' THEN payload
  WHEN json_type(payload, '$.event.type') = 'text'
    AND json_type(payload, '$.event.threadId') = 'text'
    AND json_type(payload, '$.event.scope.kind') = 'text' THEN json_extract(payload, '$.event')
  ELSE NULL END`;

// Share the precise predicate between the partial index and all task readers.
// Exclude unrelated event types first so normal streamed deltas skip JSON work.
export const BACKGROUND_TASK_EVENT = `type IN (
  'item/started', 'item/completed',
  'item/backgroundTask/progress', 'item/backgroundTask/completed',
  'item/delegation/progress', 'item/delegation/completed'
) AND json_extract(${EVENT_JSON}, '$.item.type') IN ('backgroundTask', 'delegation')`;
