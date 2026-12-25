<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Logger</h1>

<p align="center">
  Write structured application logs with secret redaction, sampling, enrichers, and buffered drains.
</p>

<p align="center">
  <a href="https://senly.dev/docs/logging-and-errors">Documentation</a> · <a href="https://senly.dev/docs/configuration">Configuration</a> · <a href="https://github.com/selemondev/senly/tree/dev/packages/logger">Source</a> · <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement | Supported version     |
| ----------- | --------------------- |
| Node.js     | `24` or later, or Bun |

## Install

| Package manager | Command                           |
| --------------- | --------------------------------- |
| npm             | `npm install @senlys/logger@next` |
| pnpm            | `pnpm add @senlys/logger@next`    |
| Yarn            | `yarn add @senlys/logger@next`    |
| Bun             | `bun add @senlys/logger@next`     |

## Initialize structured logs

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

## Redaction and sampling

Redaction is active by default after enrichers and masks sensitive keys, Bearer tokens, JSON Web Tokens, URL credentials, card numbers, and phone numbers. Email keys stay visible unless `redactEmails` is `true`.

Omit API keys, tokens, passwords, and webhook secrets from log fields. Register runtime secrets of `8` or more characters with `registerSecretValues` to replace exact occurrences with `[redacted]`. Sampling filters external drains while error records, records with `outcome` set to `"failed"`, and HTTP responses with status `400` or higher always pass.

## Log processing

| Import                     | Key exports                                                                                                                                | Purpose                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `@senlys/logger`           | `initRuntimeLogger`, `createAppLogger`, `createConsoleDrain`, `createDrain`, `createEnricher`, `registerSecretValues`, `shouldKeepLog`     | Unified logging, drains, redaction, sampling, and streams    |
| `@senlys/logger/runtime`   | `initRuntimeLogger`, `createAppLogger`, `createRequestLog`, `createPaymentLog`, `createProviderLog`, `createWorkerLog`, `flushRuntimeLogs` | Runtime initialization, scoped loggers, and flushing         |
| `@senlys/logger/drains`    | `createConsoleDrain`, `createDrain`                                                                                                        | Stdout JSON lines and external log service drains            |
| `@senlys/logger/enrichers` | `createEnricher`, `createRuntimeEnricher`                                                                                                  | Record enrichment before redaction                           |
| `@senlys/logger/redact`    | `redactLogValue`, `redactStringValue`, `registerSecretValues`, `ensureGlobalRegExp`                                                        | Sensitive key, registered secret, and string pattern masking |
| `@senlys/logger/sampling`  | `shouldKeepLog`                                                                                                                            | Per-level sampling rates and keep rules                      |
| `@senlys/logger/stream`    | `createLogStream`, `subscribeToLogs`, `getRecentLogs`, `normalizeLogRecord`                                                                | Live event subscriptions and recent in-memory log records    |
| `@senlys/logger/fields`    | `LogFields`, `LogFieldInput`, `LogFieldValue`, `LogLevel`, `LogOutcome`                                                                    | TypeScript types for structured log fields                   |

## Documentation

- [Logging and errors](https://senly.dev/docs/logging-and-errors)
- [Billing configuration](https://senly.dev/docs/configuration)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/logger/LICENSE). © 2026 Senly.
