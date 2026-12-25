<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Telemetry</h1>

<p align="center">
  Anonymous usage reports for Senly.
</p>

<p align="center">
  <a href="https://senly.dev/docs/telemetry">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/telemetry">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Telemetry collects anonymous usage reports from the CLI, Studio, and Senly Core.

## Features

- **[Privacy](https://senly.dev/docs/telemetry)** · Reports exclude customer records, payment data, and configuration values.
- **[Opt out](https://senly.dev/docs/cli/environment-variables)** · Turn off reporting for Senly tools.
- **[Local preview](https://senly.dev/docs/telemetry)** · Review a report on your computer without sending it.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`telemetry.ts`

```ts
import { resolveTelemetryConfig } from "@senly/telemetry";

const { enabled, reason } = await resolveTelemetryConfig();
console.log(enabled, reason);
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
