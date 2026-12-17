<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Sign outgoing webhook deliveries and inspect incoming webhook signatures.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/webhooks"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Webhooks supports Node.js 24 or later and Bun. Deno is not supported.

| Package manager | Install                             |
| --------------- | ----------------------------------- |
| `npm`           | `npm install @senlys/webhooks@next` |
| `pnpm`          | `pnpm add @senlys/webhooks@next`    |
| `Yarn`          | `yarn add @senlys/webhooks@next`    |
| `Bun`           | `bun add @senlys/webhooks@next`     |

## Inspect a webhook request

Pass the unmodified `Request` and endpoint secret to `verifyWebhookFromRequest`.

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

Signature inspection reads the raw request body. If `result.ok` is `false`, reject the request before processing the event. Deduplicate deliveries with `result.id` before updating account state.

## Delivery helpers

| Function                        | Purpose                                            |
| ------------------------------- | -------------------------------------------------- |
| `signPayload`                   | Sign a payload for delivery                        |
| `webhookDeliveryHeaders`        | Build delivery and signature headers               |
| `processWebhookOnce`            | Match a delivery against a receipt store           |
| `validateWebhookDestinationUrl` | Inspect a destination URL before sending a request |

## Documentation

- [Webhook deliveries](https://beta.senly.dev/docs/webhooks)
- [Local webhook testing](https://beta.senly.dev/docs/cli/local-webhooks)
- [Idempotency](https://beta.senly.dev/docs/concepts/idempotency)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/webhooks/LICENSE). © 2026 Senly.
