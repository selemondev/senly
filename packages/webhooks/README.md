<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Sign outgoing webhook deliveries and inspect incoming webhook signatures.
</p>

<p align="center">
  <a href="https://senly.dev/docs/webhooks"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Webhooks builds signed delivery headers, verifies incoming signatures against raw request bodies, matches delivery IDs against a receipt store, and checks destination URLs before dispatch.

## Requirements

Webhooks requires Node.js `24` or later, or Bun.

## Quick start

| Package manager | Install                             |
| --------------- | ----------------------------------- |
| npm             | `npm install @senlys/webhooks@next` |
| pnpm            | `pnpm add @senlys/webhooks@next`    |
| Yarn            | `yarn add @senlys/webhooks@next`    |
| Bun             | `bun add @senlys/webhooks@next`     |

## Inspect a webhook request

Signature inspection reads the raw request body. Pass the unmodified `Request` and the endpoint secret to `verifyWebhookFromRequest`.

`webhook.ts`

```ts
import { verifyWebhookFromRequest } from "@senlys/webhooks";

export async function receive(
	request: Request,
	secret: string,
	processOnce: (id: string, event: unknown) => Promise<void>,
) {
	const result = await verifyWebhookFromRequest(request, { secret });
	if (!result.ok) return new Response("Invalid signature", { status: 401 });

	await processOnce(result.id, result.event);
	return new Response(null, { status: 204 });
}
```

If `result.ok` is `false`, `receive` returns HTTP `401` and stops before processing the event. If `result.ok` is `true`, `receive` passes `result.id` and `result.event` to `processOnce` and returns HTTP `204`. Store `result.id` to deduplicate retried deliveries before updating account state.

## Delivery helpers

| Function                        | Purpose                                            |
| ------------------------------- | -------------------------------------------------- |
| `signPayload`                   | Sign a payload for delivery                        |
| `webhookDeliveryHeaders`        | Build delivery and signature headers               |
| `processWebhookOnce`            | Match a delivery against a receipt store           |
| `validateWebhookDestinationUrl` | Inspect a destination URL before sending a request |

## Documentation

- [Webhook deliveries](https://senly.dev/docs/webhooks)
- [Local webhook testing](https://senly.dev/docs/cli/local-webhooks)
- [Idempotency](https://senly.dev/docs/concepts/idempotency)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/webhooks/LICENSE). © 2026 Senly.
