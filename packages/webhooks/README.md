<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Sign outgoing webhook deliveries and verify incoming webhook requests.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/webhooks"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/webhooks`

## Quick start

| Package manager | Install                             |
| --------------- | ----------------------------------- |
| `npm`           | `npm install @senlys/webhooks@next` |
| `pnpm`          | `pnpm add @senlys/webhooks@next`    |
| `Yarn`          | `yarn add @senlys/webhooks@next`    |
| `Bun`           | `bun add @senlys/webhooks@next`     |

## Verify a webhook request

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

Verification reads the raw request body to check the signature. When `result.ok` is `false`, reject the request before handling the event.

Deduplicate deliveries with the delivery ID in `result.id` before updating account state.

## Delivery helpers

| Function                        | Purpose                                         |
| ------------------------------- | ----------------------------------------------- |
| `signPayload`                   | Sign a payload for delivery                     |
| `webhookDeliveryHeaders`        | Build delivery and signature headers            |
| `processWebhookOnce`            | Check a delivery against a receipt store        |
| `validateWebhookDestinationUrl` | Validate a destination before sending a request |

## Documentation

- [Webhook deliveries](https://beta.senly.dev/docs/webhooks)
- [Local webhook testing](https://beta.senly.dev/docs/cli/local-webhooks)
- [Idempotency](https://beta.senly.dev/docs/concepts/idempotency)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/webhooks/LICENSE)
