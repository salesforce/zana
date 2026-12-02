# Run a Bot routine from a webhook

A webhook lets another app start a predefined Zana Bot routine. For example, a deployment service can send a failure event and the Bot can summarize it in its chat. Connect saves authenticated events even while your Zana instance is asleep.

## Set up a webhook

1. Sign in to Zana Connect and turn on **Settings → Remote access** on the computer running Zana.
2. Open **Bots → Routines → Add routine**. Choose **AI prompt** and select **Webhook** in **When**.
3. Enter the routine name and the instructions it should follow when an event arrives. Save the routine.
4. Open **Webhook settings → Create webhook**. Copy the URL and the secret to the sending app. The secret is available to copy during setup and after rotation.
5. Select **Test connection** to check delivery without starting a bot run. Enable the routine when the sender is ready.

The Bot uses its configured Project and machine. If you change that destination, recreate the webhook routine to authorize the new destination. **Rotate secret** replaces the credential while keeping the URL and already accepted deliveries. Pausing stops new runs and holds the queue. Once Connect receives the pause, it also stops accepting new deliveries.

## Send an event

Send a JSON object of at most 16 KiB to the webhook URL using HTTP POST. Use a stable `Idempotency-Key` for each event and reuse it when retrying the same event. Connect remembers accepted delivery IDs for 24 hours.

```sh
curl --request POST "$ZANA_WEBHOOK_URL" \
  --header "Authorization: Bearer $ZANA_WEBHOOK_SECRET" \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: deployment-42-failed' \
  --data '{"deployment":"42","status":"failed"}'
```

In GitHub, paste the same URL into **Payload URL**, select **application/json**, and paste the secret into **Secret**. Zana verifies the GitHub signature and uses the signed request body to recognize repeat deliveries. Select the events your routine needs.

The Bot receives the JSON as event data alongside the instructions you saved. The run uses a separate background thread. **Webhook settings** shows how many deliveries are waiting, delivered, or failed. A delivered event reached Zana. Check **Recent runs** for the Bot’s run outcome and its chat for the result.

## Delivery responses

| Response | Meaning |
| --- | --- |
| `202` | Connect saved the delivery or recognized a duplicate. Check **Webhook settings** for delivery status. |
| `401` | The request needs a valid secret or signature. |
| `409` | The routine is paused or the delivery ID was used with different event data. |
| `413` | The payload exceeded 16 KiB. |
| `429` | The rate limit or queue capacity was reached. Retry with the same delivery ID after capacity is available. |
| `503` | Connect could not confirm receipt. Retry with the same delivery ID. |

Connect retries waiting deliveries in order for each routine when Zana or its execution machine reconnects, or when a previous run finishes. Undelivered events expire after 23 hours. Pending payloads are encrypted in Connect and cleared after delivery or terminal failure. Deleting a webhook removes its queued deliveries.

## Run while your laptop sleeps

Set up Zana and Remote access on a primary computer that stays on, and create the Bot and webhook routine on that installation. You can let it run the Bot there or select a connected execution machine in the Bot’s **Settings → Project and access**. Keep both the primary and the selected machine awake. Open the primary’s Zana address from another device to check the results.

If the Bot already lives on your laptop, recreate it and its webhook on the always-on installation, then update the sender with the new URL and secret. See [using Zana on multiple machines](./multiple-devices.md).
