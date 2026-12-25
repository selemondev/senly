<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Logger</h1>

<p align="center">
  Structured logs for billing events.
</p>

<p align="center">
  <a href="https://senly.dev/docs/logging-and-errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/logger">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Logger records billing events with customer IDs, payment IDs, and amounts.

## Features

- **[Output](https://senly.dev/docs/logging-and-errors)** · Write one JSON record per line or send logs to an external service.
- **[Sensitive data](https://senly.dev/docs/logging-and-errors)** · Mask phone numbers, card numbers, and tokens.
- **[Sampling](https://senly.dev/docs/configuration)** · Keep every error and record a sample of routine events.
- **[Event details](https://senly.dev/docs/logging-and-errors)** · Include the service name and version with each event.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Keep credentials out of log messages.

```sh
npm install @senlys/logger@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/logger@next`
- Yarn · `yarn add @senlys/logger@next`
- Bun · `bun add @senlys/logger@next`

</details>

Email addresses stay visible by default. See [logging and errors](https://senly.dev/docs/logging-and-errors) to turn on email masking.

### Basic Usage

`src/logger.ts`

```ts
import {
	createAppLogger,
	createConsoleDrain,
	initRuntimeLogger,
} from "@senlys/logger";

await initRuntimeLogger("billing", { drain: createConsoleDrain() });
const log = createAppLogger();

log.info("Checkout started");
await log.flush();
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
