# Trigger a bot routine with a webhook

Open your bot’s **Overview**, choose **Add routine**, and select **Webhook** under **When**. Choose **App or script** for a Bearer credential or **GitHub** for a signing secret.

Enter the JSON fields the bot should receive, such as `repository.name, release.tag_name`, and write the instructions for the report. The optional event name matches the JSON `event` field for apps or scripts and the event header for GitHub. On each delivery, Zana sends only the selected scalar fields to its text-only Claude assistant and posts the report in the bot’s **Home**. This uses the configured Claude CLI login. The report step has no tools or Project access.

## Set up from the CLI

A bot’s Home can create a webhook for that bot. A regular Zana agent thread can create one for a bot in the same Project. From a thread, the CLI manages the webhook routines that thread created. The Bots panel can manage all webhooks for a bot.

```sh
zcc bots webhook add release-scout --name "Build summary" \
  --fields "build.id,build.status,build.summary" --event build.finished \
  --prompt "Summarize the build result in two lines." --json
```

The command returns an ID, URL, and one-time secret. Save the secret in the sending system’s credential store. Use `--sender github` to get a GitHub signing secret. `zcc bots webhook list release-scout --json` shows recent delivery receipts. Use `pause`, `resume`, `rotate`, or `remove` with the bot name and webhook ID to manage it. Rotation keeps the URL and replaces the old secret immediately.

## Test and send an event

For an app or script, supply the URL and Bearer secret through your integration’s environment. Add `&test=1` to the URL to test delivery without running the report.

```sh
curl --fail-with-body "$WEBHOOK_URL&test=1" \
  -H "Authorization: Bearer $WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: build-setup-test-1" \
  --data '{}'
```

Send a live event to the URL without the test parameter and use an ID unique to that event.

```sh
curl --fail-with-body "$WEBHOOK_URL" \
  -H "Authorization: Bearer $WEBHOOK_SECRET" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: build-2948" \
  --data '{"event":"build.finished","build":{"id":"2948","status":"passed","summary":"22 checks passed"}}'
```

A `202 Accepted` includes a delivery receipt. Open **Recent deliveries** in the routine for its outcome. Reuse the same delivery ID when retrying the same event. Zana deduplicates receipts for 24 hours and accepts JSON bodies up to 64 KiB. If an inference was interrupted and its outcome is uncertain, the receipt shows **Outcome uncertain**. An accepted live event can expire while Zana is closed.

## Receive a GitHub webhook over HTTPS

The URL in the Bots panel is a loopback URL. To receive events from GitHub.com, use an HTTPS reverse proxy that forwards a dedicated POST route to the webhook URL on the Zana computer. Keep the Zana product listener bound to loopback and route only the selected webhook through the proxy. Set a 64 KiB request cap at the proxy and preserve the original request body and GitHub signature headers. Use the local port displayed in the setup panel.

For example, within an existing owner-operated NGINX HTTPS site:

```nginx
location = /hooks/release-scout {
    limit_except POST { deny all; }
    client_max_body_size 64k;

    proxy_set_header Host 127.0.0.1:8780;
    proxy_set_header Origin "";
    proxy_pass http://127.0.0.1:8780/api/v1/plugins/bots/http/webhook?id=REPLACE_WITH_WEBHOOK_ID;
}
```

In GitHub’s webhook configuration, use the public URL, select `application/json`, paste the signing secret, and choose the events you want. GitHub’s setup ping records **Test received**. The forwarding example requires Zana to be running when GitHub delivers. Use GitHub’s delivery history to redeliver events missed while Zana was closed.
