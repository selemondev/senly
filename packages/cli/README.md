<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly CLI</h1>

<p align="center">
  Command-line tooling for building and operating billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/cli/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/cli">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly CLI provides the command-line tooling to initialize, configure,
migrate, test, and diagnose Senly billing infrastructure.

It manages the development lifecycle of a Senly integration, from
scaffolding a new project and generating database migrations to
simulating payments and testing webhook-driven workflows locally.

Whether you're embedding billing into an existing application or
building a billing platform from scratch, the CLI provides a
consistent development workflow across supported frameworks,
databases, and payment rails.

## Features

- **[Project initialization](https://senly.dev/docs/cli/init)** —
  Scaffold billing infrastructure in new or existing projects with
  framework and package manager detection.
- **[Database migrations](https://senly.dev/docs/cli/migrate)** —
  Generate, inspect, and apply schema changes for PostgreSQL
  and MySQL.
- **[Diagnostics](https://senly.dev/docs/cli/doctor)** —
  Validate configuration, database connections, Redis connections,
  and payment provider availability.
- **[Local webhooks](https://senly.dev/docs/cli/listen)** —
  Forward events to local applications and develop event-driven
  billing workflows.
- **[Payment simulation](https://senly.dev/docs/cli/trigger)** —
  Simulate mobile money and stablecoin payments without moving
  real funds.
- **Framework support** — Initialize Senly across supported
  TypeScript frameworks and runtimes.
- **Non-destructive previews** — Inspect planned dependencies,
  configuration changes, and generated files before modifying
  your project.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

Initialize Senly directly in a new or existing project:

```sh
npx @senlys/cli@next init
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm dlx @senlys/cli@next init

# Yarn
yarn dlx @senlys/cli@next init

# Bun
bunx @senlys/cli@next init
```

</details>

Alternatively, install the CLI as a project dependency:

```sh
npm install -D @senlys/cli@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add -D @senlys/cli@next

# Yarn
yarn add -D @senlys/cli@next

# Bun
bun add -D @senlys/cli@next
```

</details>

### Basic Usage

Preview the changes Senly will make to your project without
modifying files or applying database migrations.

```sh
npx senly init --dry-run --no-migrate
```

Initialize your billing infrastructure:

```sh
npx senly init
```

Inspect your configuration and infrastructure connections:

```sh
npx senly doctor
```

## Commands

| Command                                             | Description                                     |
| --------------------------------------------------- | ----------------------------------------------- |
| [**`init`**](https://senly.dev/docs/cli/init)       | Initialize Senly in a new or existing project.  |
| [**`migrate`**](https://senly.dev/docs/cli/migrate) | Manage database schema migrations.              |
| [**`doctor`**](https://senly.dev/docs/cli/doctor)   | Diagnose configuration and connectivity issues. |
| [**`listen`**](https://senly.dev/docs/cli/listen)   | Forward webhook events to local applications.   |
| [**`trigger`**](https://senly.dev/docs/cli/trigger) | Simulate payment events and billing workflows.  |

Run the following command to explore available commands and options:

```sh
npx senly --help
```

## Local Development

The CLI works alongside Senly Sandbox and Studio to provide
a local development environment for billing infrastructure.

Initialize your application, simulate financial transactions,
inspect billing records, and test integrations without requiring
live payment provider credentials.

## Related Packages

| Package                 | Description                                                  |
| ----------------------- | ------------------------------------------------------------ |
| [Core](../senly)        | Programmable billing engine and application integration.     |
| [Schema](../schema)     | Schema definitions, SQL generation, and database migrations. |
| [Sandbox](../sandbox)   | Local financial network simulation.                          |
| [Studio](../studio)     | Browser-based inspection of billing infrastructure.          |
| [Webhooks](../webhooks) | Webhook signing, verification, and deduplication.            |

## Documentation

Visit the [CLI documentation](https://senly.dev/docs/cli)
for command references, configuration options, and development workflows.

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
