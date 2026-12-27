<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Logger</h1>

<p align="center">
  Structured logging infrastructure for billing systems.
</p>

<p align="center">
  <a href="https://senly.dev/docs/logging-and-errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/logger">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Logger provides structured logging, contextual event records,
sensitive data redaction, and configurable log delivery.

It establishes a consistent logging infrastructure across the Senly
ecosystem while allowing developers to retain control over how
application events are recorded, processed, and delivered.

From checkout sessions and payment operations to background jobs
and application errors, Senly Logger provides the context needed
to observe and diagnose billing infrastructure.

## Features

- **Structured logging** — Represent application events as
  structured, machine-readable records.
- **Contextual information** — Associate events with customers,
  payments, billing amounts, and application metadata.
- **Sensitive data redaction** — Mask phone numbers, card numbers,
  tokens, and other supported sensitive fields.
- **Configurable sampling** — Reduce routine log volume while
  retaining error events.
- **Log drains** — Control where log records are delivered through
  configurable output destinations.
- **JSON output** — Produce structured JSON records suitable
  for external logging and observability systems.
- **Service metadata** — Associate events with service names
  and versions.

## Architecture

```mermaid
graph TD
    A[Application Events] --> D[Senly Logger]
    B[Billing Operations] --> D
    C[Background Jobs] --> D

    D --> E[Contextual Information]
    E --> F[Sensitive Data Redaction]
    F --> G[Sampling]
    G --> H[Log Drains]

    H --> I[Console Output]
    H --> J[External Logging Infrastructure]
```

Logging remains independent of the final output destination,
allowing applications to integrate with their existing
observability infrastructure.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install @senlys/logger
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/logger

# Yarn
yarn add @senlys/logger

# Bun
bun add @senlys/logger
```

</details>

### Basic Usage

Initialize the runtime logger with a console drain and create
an application logger.

`src/logger.ts`

```ts
import {
	createAppLogger,
	createConsoleDrain,
	initRuntimeLogger,
} from "@senlys/logger";

await initRuntimeLogger("billing", {
	drain: createConsoleDrain(),
});

const log = createAppLogger();

log.info("Checkout started");

await log.flush();
```

See the [logging documentation](https://senly.dev/docs/logging-and-errors)
for configuration, sampling, redaction, and output options.

## Data Privacy

Billing infrastructure frequently processes sensitive financial
and customer information.

Senly Logger provides configurable redaction to reduce the
exposure of sensitive data in log records.

Email addresses remain visible by default. Email masking
can be enabled through the logging configuration.

Applications should avoid including credentials, private keys,
authentication tokens, or unnecessary customer information
in log messages.

Redaction should complement secure logging practices rather
than replace them.

## Related Packages

| Package                   | Description                                                  |
| ------------------------- | ------------------------------------------------------------ |
| [Core](../senly)          | Billing engine and financial operations.                     |
| [Errors](../errors)       | Structured error contracts and contextual error information. |
| [Telemetry](../telemetry) | Application telemetry infrastructure.                        |
| [Shared](../shared)       | Common contracts, types, and utilities.                      |
| [Studio](../studio)       | Inspection and diagnostics for billing infrastructure.       |

## Documentation

- [Logging and Error Handling](https://senly.dev/docs/logging-and-errors)
- [Configuration](https://senly.dev/docs/configuration)
- [Error Reference](https://senly.dev/docs/errors)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
