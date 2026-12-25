# Cutover drain

## Signal

You are moving payments to a new deployment, a new database or a new receiving account.

## What Senly already did

Senly keeps watching every open payment attempt until it settles or expires. It sends each webhook until the endpoint accepts it.

## Steps

1. Stop new payments on the old deployment. Follow the "Stop a token or a network" runbook.
2. Keep the old deployment running.
3. Wait until the old deployment has no open attempts and no pending webhooks. Check both in Studio.
4. Resolve every held receipt in the review queue.
5. Run **`senly doctor`** on the old deployment and confirm the `receipts` check passes.
6. Switch traffic to the new deployment, then shut down the old one.
