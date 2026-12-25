<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Environment</h1>

<p align="center">
  Environment configuration for Senly tools.
</p>

<p align="center">
  <a href="https://senly.dev/docs/configuration">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/std-env">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Environment detects whether an app is in development, testing, or production.

## Features

- **[Configuration](https://senly.dev/docs/cli/environment-variables)** · Read environment variables in Node.js and Bun.
- **[Studio](https://senly.dev/docs/concepts/environments)** · Detect when Studio starts a billing instance.
- **[Terminal colors](https://senly.dev/docs/cli/environment-variables)** · Match the log colors to the terminal’s color support.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`env.ts`

```ts
import { getEnvVar } from "@senly/std-env";

const environment = getEnvVar("NODE_ENV");
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
