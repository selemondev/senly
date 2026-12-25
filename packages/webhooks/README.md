<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Signed webhook deliveries for Senly.
</p>

<p align="center">
  <a href="https://senly.dev/docs/webhooks">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Webhooks signs outgoing notifications and authenticates incoming ones.

## Features

- **[Signatures](https://senly.dev/docs/webhooks)** · Detect changes to a notification after the sender signed it.
- **[Delivery times](https://senly.dev/docs/webhooks)** · Reject notifications that arrive outside the allowed time window.
- **[Retries](https://senly.dev/docs/concepts/idempotency)** · Identify repeated deliveries of the same notification.
- **[Destinations](https://senly.dev/docs/webhooks)** · Reject webhook addresses that point to private networks.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Keep signing secrets on the server.

```sh
npm install @senlys/webhooks@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/webhooks@next`
- Yarn · `yarn add @senlys/webhooks@next`
- Bun · `bun add @senlys/webhooks@next`

</details>

### Basic Usage

`src/webhook.ts`

```ts
import { verifyWebhookFromRequest } from "@senlys/webhooks";

export async function readEvent(request: Request, secret: string) {
	const result = await verifyWebhookFromRequest(request, { secret });
	if (!result.ok) throw new Error("Invalid webhook");
	return result.event;
}
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
