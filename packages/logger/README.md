<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Logger</h1>

<p align="center">
  Write structured application logs with event fields and buffered flushing.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/logging-and-errors"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/logger"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/logger` · Node.js 24+

## Quick start

| Package manager | Install                           |
| --------------- | --------------------------------- |
| `npm`           | `npm install @senlys/logger@next` |
| `pnpm`          | `pnpm add @senlys/logger@next`    |
| `Yarn`          | `yarn add @senlys/logger@next`    |
| `Bun`           | `bun add @senlys/logger@next`     |

## Initialize structured logs

Call `initRuntimeLogger` once before handling requests, then log a checkout event.

```ts
import {
	createAppLogger,
	createConsoleDrain,
	initRuntimeLogger,
} from "@senlys/logger";

await initRuntimeLogger("checkout-service", {
	drain: createConsoleDrain(),
	environment: "development",
	pipeline: false,
	silent: true,
});

const log = createAppLogger({ runtime: { version: "1.0.0" } });
log.info("Checkout started", {
	actor: { customerId: "cus_123" },
	payment: { paymentIntentId: "pi_123" },
});
await log.flush();
```

The output includes the message with the customer and payment intent IDs. Before process exit, await flush to drain buffered records.

Omit API keys, tokens, passwords, and webhook secrets from log fields. Log only non-sensitive IDs and statuses.

## Log processing

| Export                 | Purpose                              |
| ---------------------- | ------------------------------------ |
| `createEnricher`       | Add fields to a log record           |
| `registerSecretValues` | Register values for redaction        |
| `shouldKeepLog`        | Apply a sampling policy              |
| `createDrain`          | Send records to a destination        |
| `createLogStream`      | Create a local event stream          |
| `flushRuntimeLogs`     | Flush pending writes before shutdown |

## Documentation

- [Logging and errors](https://beta.senly.dev/docs/logging-and-errors)
- [Server configuration](https://beta.senly.dev/docs/configuration)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/logger/LICENSE)
