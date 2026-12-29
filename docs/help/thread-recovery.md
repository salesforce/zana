# Retry a thread message or recover a window

## When a send loses its reply

If your connection drops, check the thread before selecting **Send** again. Each
deliberate send creates a new request, even if the text is identical.

For scripts, generate one key per message and save it before the first attempt.
If the response is lost, repeat the command with the same key and message.

```sh
zcc thread tell --idempotency-key review-42-1 THREAD_ID "Review the latest patch"
```

In the Control SDK, pass `{ idempotencyKey: 'review-42-1' }` as the second
argument to `thread.send`. HTTP clients can use the `Idempotency-Key` header
or the `idempotencyKey` JSON field on thread send and reply. Use 1–128 ASCII
letters, digits, periods, underscores, colons or hyphens.

For the same caller and thread, matching retries share the in-progress request.
The server remembers success for one minute after acceptance. Changing the
payload while reusing a key returns HTTP 409. The receipt is local to one server
process. Check the thread before retrying after a restart, a switch to another
host or the end of that minute.

## When a desktop window crashes

Zana tries to reload the window after half a second, then two seconds, then
eight seconds. After three attempts in five minutes, choose **Reload** to try
again or **Cancel** to stop. A crash can discard unsent drafts.
