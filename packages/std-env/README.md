<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Environment</h1>

<p align="center">
  Runtime environment detection and configuration utilities.
</p>

<p align="center">
  <a href="https://senly.dev/docs/configuration">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/std-env">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Environment provides the shared runtime detection and
environment configuration utilities used throughout the Senly
ecosystem.

It establishes a consistent interface for accessing environment
variables, identifying execution contexts, and detecting terminal
capabilities across supported JavaScript runtimes.

By centralizing environment-specific behavior, Senly packages
can adapt to different execution environments without duplicating
runtime detection and configuration logic.

## Features

- **Environment detection** — Identify development, testing,
  and production environments.
- **Environment variables** — Access runtime configuration
  through a shared interface.
- **Runtime compatibility** — Support environment access
  across Node.js and Bun.
- **Studio detection** — Identify billing instances launched
  through Senly Studio.
- **Terminal capabilities** — Detect terminal color support
  for command-line output and logging.
- **Shared utilities** — Maintain consistent environment
  semantics across independently developed Senly packages.

## Architecture

```mermaid
graph TD
    A[Senly Core] --> E[Senly Environment]
    B[CLI] --> E
    C[Studio] --> E
    D[Logger] --> E

    E --> F[Environment Variables]
    E --> G[Execution Context]
    E --> H[Terminal Capabilities]
```

Senly Environment provides shared environmental information
while individual packages remain responsible for determining
how their behavior changes within each execution context.

## Getting Started

### Installation

Senly Environment is an internal package within the Senly
workspace and is not published independently.

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

### Basic Usage

Retrieve an environment variable through the shared
environment interface.

`env.ts`

```ts
import { getEnvVar } from "@senly/std-env";

const environment = getEnvVar("NODE_ENV");
```

Packages can use these utilities to resolve environment-specific
configuration without introducing their own runtime access logic.

## Execution Contexts

Senly operates across several execution contexts throughout
the development and deployment lifecycle.

| Context     | Purpose                                                               |
| ----------- | --------------------------------------------------------------------- |
| Development | Local application development and payment simulation.                 |
| Testing     | Automated tests and controlled execution environments.                |
| Production  | Live billing operations and payment integrations.                     |
| Studio      | Billing instances initialized for inspection and development tooling. |
| Terminal    | Command-line execution and terminal capability detection.             |

Execution context detection provides environmental information.
It does not replace application-level configuration validation,
authorization, or security controls.

## Design Principles

- **Consistency** — Centralize environment access and detection
  across the ecosystem.
- **Portability** — Keep environment access compatible with
  supported JavaScript runtimes.
- **Separation of concerns** — Separate environment detection
  from application-specific configuration and behavior.
- **Minimal abstraction** — Provide focused environment utilities
  without coupling packages to billing-specific logic.

## Related Packages

| Package               | Description                                       |
| --------------------- | ------------------------------------------------- |
| [Core](../senly)      | Billing runtime and application configuration.    |
| [CLI](../cli)         | Command-line development and operational tooling. |
| [Studio](../studio)   | Local inspection of billing infrastructure.       |
| [Logger](../logger)   | Structured logging and terminal output.           |
| [Sandbox](../sandbox) | Local payment network simulation.                 |

## Documentation

- [Configuration](https://senly.dev/docs/configuration)
- [Environment Variables](https://senly.dev/docs/cli/environment-variables)
- [Environments](https://senly.dev/docs/concepts/environments)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
