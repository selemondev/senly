<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Sign webhook deliveries and detect repeat requests.
</p>

<p align="center">
  <a href="https://senly.dev/docs/webhooks">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Webhooks helps you tell whether a webhook came from the expected sender and whether you have already processed it.

## Features

- **[Outgoing signatures](https://senly.dev/docs/webhooks)** · Sign the request body and add the signature to the delivery headers.
- **[Signature inspection](https://senly.dev/docs/webhooks)** · Compare the signature with one calculated from the original request body and the endpoint secret.
- **[Retries](https://senly.dev/docs/concepts/idempotency)** · Store each delivery ID to avoid processing the same delivery twice.
- **[Destination URLs](https://senly.dev/docs/webhooks)** · Inspect each destination URL before your app sends a webhook request.

## Getting Started

Use Node.js 24 or later, or Bun. Keep the endpoint secret on the server.

```sh
npm install @senlys/webhooks@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/webhooks@next`
- Yarn · `yarn add @senlys/webhooks@next`
- Bun · `bun add @senlys/webhooks@next`

</details>

Pass the original request to `verifyWebhookFromRequest` before reading the body. See the [webhook guide](https://senly.dev/docs/webhooks) for signing and delivery options.

<details>
<summary>Inspect a webhook request</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
