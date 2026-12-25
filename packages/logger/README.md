<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Logger</h1>

<p align="center">
  Record billing events and filter sensitive data from logs.
</p>

<p align="center">
  <a href="https://senly.dev/docs/logging-and-errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/logger">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Logger writes structured logs for TypeScript apps. Attach a customer ID or payment ID to an event to follow it across requests.

## Features

- **[Log destinations](https://senly.dev/docs/logging-and-errors)** · Write one JSON record per line or send logs to an external service.
- **[Redaction](https://senly.dev/docs/logging-and-errors)** · Mask tokens, card numbers, phone numbers, and registered secrets.
- **[Sampling](https://senly.dev/docs/configuration)** · Send a sample of routine events to an external service and keep all errors.
- **[Event details](https://senly.dev/docs/logging-and-errors)** · Add fields to events before the logger masks sensitive values.

## Getting Started

Use Node.js 24 or later, or Bun. Keep credentials out of log messages. Set `redactEmails` to `true` to mask email fields.

```sh
npm install @senlys/logger@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/logger@next`
- Yarn · `yarn add @senlys/logger@next`
- Bun · `bun add @senlys/logger@next`

</details>

Call `await log.flush()` before the app exits. See [logging and errors](https://senly.dev/docs/logging-and-errors) to configure log destinations.

<details>
<summary>Initialize structured logs</summary>

Call `initRuntimeLogger` once before processing requests, register runtime secrets with `registerSecretValues`, and write a structured checkout event.

`src/logger.ts`

```ts
import {
	createAppLogger,
	createConsoleDrain,
	createRuntimeEnricher,
	initRuntimeLogger,
	registerSecretValues,
} from "@senlys/logger";

registerSecretValues([process.env.WEBHOOK_SECRET]);

await initRuntimeLogger("checkout-service", {
	drain: createConsoleDrain(),
	environment: process.env.NODE_ENV ?? "development",
	enrichers: [
		createRuntimeEnricher({ service: "checkout-service", version: "1.0.0" }),
	],
	redact: { keys: ["national_id"], redactEmails: true },
	sampling: { rates: { debug: 0, info: 100 }, keep: [{ domain: "payment" }] },
	pipeline: false,
	silent: true,
});

const log = createAppLogger({ runtime: { version: "1.0.0" } });

log.info("Checkout started", {
	actor: { customerId: "cus_01923f3a-7c2e-7000-8000-000000000001" },
	payment: {
		paymentIntentId: "pi_01923f3a-7c2e-7000-8000-000000000001",
		amount: 4900,
		currency: "USD",
	},
});

await log.flush();
```

The console drain writes one JSON line with the message, runtime metadata, customer ID, payment intent ID, and USD amount in minor units. Before process exit, await `log.flush()` or `flushRuntimeLogs()` to deliver buffered records. To connect Logger to Core, pass the `logger` option with a `createDrain` callback to `createSenly` with `version` set to `"2026-11-26"`. See [Billing configuration](https://senly.dev/docs/configuration) for drain and batching options.

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
