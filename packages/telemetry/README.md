<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Telemetry</h1>

<p align="center">
  Privacy focused usage telemetry for the Senly ecosystem.
</p>

<p align="center">
  <a href="https://senly.dev/docs/telemetry">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/telemetry">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Telemetry provides the shared infrastructure for collecting
limited, pseudonymous usage information across the Senly ecosystem.

It helps maintainers understand which frameworks, runtimes, database
engines, payment integrations, and development tools are being used
without collecting the financial or customer data processed by
applications built with Senly.

Telemetry is independent of billing execution and can be disabled
without affecting billing functionality.

## Principles

- **Data minimization** — Collect only the metadata necessary
  to understand framework adoption and usage.
- **Transparency** — Define collected events through publicly
  available, strictly validated schemas.
- **Developer control** — Allow telemetry to be disabled through
  environment variables, persistent user preferences, or application
  configuration.
- **Local inspection** — Allow developers to inspect event payloads
  without transmitting them.
- **Isolation** — Keep telemetry separate from customer records,
  financial operations, and application data.
- **Best-effort delivery** — Telemetry failures do not propagate
  into billing operations.

## Collected Events

Senly Telemetry supports three event types.

| Event           | Source       | Description                                                                                          |
| --------------- | ------------ | ---------------------------------------------------------------------------------------------------- |
| `cli.command`   | Senly CLI    | Command execution, detected integrations, execution outcome, and duration.                           |
| `core.boot`     | Senly Core   | Database configuration categories, active integrations, and feature availability during development. |
| `studio.launch` | Senly Studio | Studio execution mode, database dialect, and SQL access availability.                                |

Core telemetry is restricted to development environments and
is attempted at most once per process.

Production billing operations do not generate `core.boot` events.

Telemetry is automatically disabled in recognized test environments,
including Vitest, Jest, and `NODE_ENV=test`.

### Shared Metadata

Each event contains a limited set of common metadata:

- Telemetry schema version.
- Senly package name and version.
- Operating system and CPU architecture.
- Runtime and runtime version.
- CI environment indicator.
- Normalized execution environment.
- Event timestamp.
- Pseudonymous installation, project, and session identifiers.

### CLI

The `cli.command` event records:

- Command and subcommand names.
- Flag names, excluding flag values.
- Detected framework and package manager.
- Database and Redis adapter categories.
- Coding agent identifiers.
- Execution outcome and duration.
- Structured error codes, excluding error messages.

### Core

The `core.boot` event records:

- Database dialect and driver category.
- Redis adapter category.
- Senly API version.
- Active payment provider identifiers.
- Built-in plugin identifiers.
- Email provider category.
- Boolean indicators for supported configuration features.

Custom plugin identifiers and custom email adapter names are
represented as `custom`.

Configuration values such as trusted origins, storage credentials,
and connection strings are not included.

### Studio

The `studio.launch` event records:

- Whether Studio is running in read-only mode.
- Whether the development UI is enabled.
- Database dialect.
- Whether direct SQL access is available.

## What Is Not Collected

Telemetry is designed to exclude:

- Customer records and customer identities.
- Payment records, transaction amounts, and balances.
- Subscription and invoice records.
- Phone numbers and email addresses.
- Database connection strings.
- Payment credentials, API keys, and authentication tokens.
- Raw environment variable values.
- Source code and file contents.
- File paths, repository names, and project names.
- CLI flag values.
- Error messages and stack traces.
- Custom plugin and email adapter names.

Telemetry event schemas are defined in [`src/schema.ts`](src/schema.ts).

Unexpected fields and invalid event payloads are rejected before
transmission.

The collector necessarily receives network requests. According to
the collector documentation, client IP addresses are used for
rate limiting and are not retained as telemetry records.

## Identifiers

Telemetry uses pseudonymous identifiers to distinguish installations,
projects, and execution sessions.

| Identifier    | Generation                                                                                |
| ------------- | ----------------------------------------------------------------------------------------- |
| `anonymousId` | Random UUID persisted in the local telemetry settings file.                               |
| `projectId`   | HMAC-SHA256 of a normalized Git origin or package name, using a locally generated secret. |
| `sessionId`   | Random UUID scoped to the current process.                                                |

The project identifier allows usage associated with the same
local project to be grouped without transmitting its repository
URL or package name.

The HMAC secret is generated locally and is not transmitted.

These identifiers allow events to be correlated without requiring
a Senly account or directly identifying the developer.

### Local Settings

Telemetry preferences and identifier information are stored locally.

| Platform         | Default location                        |
| ---------------- | --------------------------------------- |
| Linux and macOS  | `~/.config/senly/telemetry.json`        |
| XDG environments | `$XDG_CONFIG_HOME/senly/telemetry.json` |
| Windows          | `%APPDATA%\senly\telemetry.json`        |

The settings file can contain:

- The user's telemetry preference.
- A randomly generated anonymous identifier.
- A locally generated project hashing secret.
- The timestamp of the first-use notice.

Identifiers are generated lazily when an event is prepared
for transmission or local preview.

## Architecture

```mermaid
graph TD
    A[Senly CLI] --> D[Telemetry Client]
    B[Senly Core] --> D
    C[Senly Studio] --> D

    D --> E[Configuration and Consent Rules]
    E --> F{Telemetry Enabled}

    F -->|No| G[Discard]
    F -->|Yes| H[First-use Notice Gate]

    H --> I[Event Schema Validation]
    I --> J[Bounded Event Buffer]
    J --> K[Environment and Identifiers]
    K --> L[Payload Validation]

    L --> M{Debug Mode}
    M -->|Enabled| N[Local Payload Preview]
    M -->|Disabled| O[Telemetry Collector]
```

Telemetry configuration, event validation, identifier generation,
and transmission are implemented independently of the billing engine.

## Delivery

Telemetry uses bounded, best-effort event delivery.

| Property                        | Value                         |
| ------------------------------- | ----------------------------- |
| Schema version                  | `1`                           |
| Maximum queued events per batch | `20`                          |
| Batch body size target          | `16,384` bytes                |
| Delivery timeout                | `1,500` milliseconds          |
| Default collector               | `https://telemetry.senly.dev` |
| Endpoint                        | `/v1/events`                  |
| Transport                       | HTTP POST with JSON           |

Events are validated before entering the queue and again
before transmission.

When the event buffer is full, additional events are discarded.
Oversized multi-event batches are reduced before transmission.

Transmission failures are suppressed. Telemetry does not provide
durable delivery guarantees or automatically retry failed requests.

## Telemetry Controls

Telemetry is enabled by default in eligible execution environments.

Developers can disable it globally for their environment,
persistently for their local user account, or for an individual
Senly application.

### Disable Telemetry

Disable telemetry for the current user on the local machine:

```sh
npx @senlys/cli telemetry disable
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm dlx @senlys/cli telemetry disable

# Yarn
yarn dlx @senlys/cli telemetry disable

# Bun
bunx @senlys/cli telemetry disable
```

</details>

### Enable Telemetry

```sh
npx @senlys/cli telemetry enable
```

### Inspect Telemetry Status

```sh
npx @senlys/cli telemetry status
```

The status command displays whether telemetry is enabled,
the configuration decision, the anonymous identifier when
available, and the configured collector endpoint.

For machine-readable output:

```sh
npx @senlys/cli telemetry status --json
```

### Environment Variables

Disable telemetry for a shell, application, server, or CI job:

```sh
export SENLY_TELEMETRY=0
```

Senly also respects the `DO_NOT_TRACK` convention:

```sh
export DO_NOT_TRACK=1
```

| Variable                   | Description                                                    |
| -------------------------- | -------------------------------------------------------------- |
| `SENLY_TELEMETRY`          | Enable or disable telemetry through environment configuration. |
| `DO_NOT_TRACK`             | Disable telemetry independently of other enablement settings.  |
| `SENLY_TELEMETRY_DEBUG`    | Print telemetry payloads locally instead of transmitting them. |
| `SENLY_TELEMETRY_ID`       | Override the anonymous identifier with a valid UUID v4.        |
| `SENLY_TELEMETRY_ENDPOINT` | Override the telemetry collector endpoint.                     |

`SENLY_TELEMETRY` accepts `0`, `false`, `off`, `no`, or
`disabled` to disable reporting.

It accepts `1`, `true`, `on`, or `yes` to enable reporting,
overriding a persisted user opt-out where no higher-priority
disable rule applies.

### Application Configuration

Disable Core telemetry and telemetry for Studio instances
using the same application configuration:

```ts
telemetry: {
  enabled: false,
}
```

This option is supplied to `createSenly` alongside the
application's billing configuration.

See the [configuration documentation](https://senly.dev/docs/configuration)
for the complete billing instance configuration.

### Configuration Precedence

Telemetry configuration follows the first matching rule:

| Priority | Rule                                                                                          | Result   |
| -------: | --------------------------------------------------------------------------------------------- | -------- |
|        1 | `DO_NOT_TRACK` is enabled                                                                     | Disabled |
|        2 | `SENLY_TELEMETRY` explicitly disables reporting                                               | Disabled |
|        3 | Application configuration sets `enabled: false`                                               | Disabled |
|        4 | Persisted user preference disables reporting, without an explicit environment enable override | Disabled |
|        5 | Recognized test environment                                                                   | Disabled |
|        6 | Otherwise                                                                                     | Enabled  |

Explicitly enabling telemetry does not override
`DO_NOT_TRACK`, an application-level disable option,
or test-environment restrictions.

## First-use Notice

Senly provides a first-use notice explaining telemetry collection
and how to disable it.

The telemetry client suppresses reporting while the notice
is pending. The execution that displays the initial notice
does not transmit a telemetry event.

Subsequent eligible executions can generate reports once
the notice state has been persisted.

If the notice cannot be persisted, the telemetry client
continues to suppress reporting.

The first-use notice is informational. Developers can
disable reporting before running any Senly tools by setting
`SENLY_TELEMETRY=0` or `DO_NOT_TRACK=1`.

## Local Payload Preview

Developers can inspect telemetry payloads without sending
them to the collector.

```sh
SENLY_TELEMETRY_DEBUG=1 npx @senlys/cli doctor
```

When telemetry is otherwise enabled and the first-use notice
requirement has been satisfied, debug mode prints the
validated event payload to standard error instead of
making an HTTP request.

For application-level preview:

```ts
telemetry: {
  debug: true,
}
```

Debug mode does not override telemetry opt-out settings.

## Getting Started

### Installation

Senly Telemetry is an internal package within the Senly
workspace and is not published independently.

It is integrated into Senly Core, CLI, and Studio.

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

### Basic Usage

Resolve the effective telemetry configuration.

`telemetry.ts`

```ts
import { resolveTelemetryConfig } from "@senly/telemetry";

const config = await resolveTelemetryConfig();

console.log({
	enabled: config.enabled,
	reason: config.reason,
	debug: config.debug,
	endpoint: config.endpoint,
});
```

This resolves the configuration decision without recording
or transmitting a telemetry event.

Actual event collection remains subject to the telemetry
client's first-use notice and validation requirements.

### Creating a Telemetry Client

Internal Senly packages use the shared telemetry client
to record schema-validated events.

```ts
import { createTelemetry } from "@senly/telemetry";

const telemetry = await createTelemetry({
	packageName: "@senly/studio",
	senlyVersion: "0.1.0",
	debug: true,
	notice: console.warn,
});

telemetry.record("studio.launch", {
	readOnly: true,
	devUi: false,
	database: "postgres",
	sqlAccess: true,
});

await telemetry.flush();
```

The example enables local payload preview rather than
network transmission.

Events are recorded only when telemetry is enabled and
the first-use notice requirement has been satisfied.

## Package Entry Points

| Entry point               | Responsibility                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `@senly/telemetry`        | Telemetry clients, configuration, local settings, identifiers, and environment detection. |
| `@senly/telemetry/schema` | Event schemas, payload contracts, validation, and inferred types.                         |

### Client and Configuration

| Export                   | Description                                                            |
| ------------------------ | ---------------------------------------------------------------------- |
| `createTelemetry`        | Create a configured telemetry client.                                  |
| `resolveTelemetryConfig` | Resolve telemetry enablement, debug mode, and collector configuration. |
| `setTelemetryEnabled`    | Persist the user's telemetry preference.                               |
| `shouldShowNotice`       | Determine whether the first-use notice is pending.                     |
| `markNoticeShown`        | Persist the first-use notice timestamp.                                |

### Identifiers and Environment

| Export                    | Description                                                   |
| ------------------------- | ------------------------------------------------------------- |
| `resolveAnonymousId`      | Resolve or generate the pseudonymous installation identifier. |
| `readAnonymousId`         | Read an existing identifier without generating one.           |
| `resolveProjectId`        | Derive a locally keyed project identifier.                    |
| `getSessionId`            | Resolve the process-scoped session identifier.                |
| `detectRuntime`           | Identify the current JavaScript runtime.                      |
| `getTelemetryEnvironment` | Collect normalized runtime metadata.                          |

### Settings

| Export                     | Description                                           |
| -------------------------- | ----------------------------------------------------- |
| `getTelemetrySettingsPath` | Resolve the local settings file location.             |
| `readTelemetrySettings`    | Read persisted telemetry preferences and identifiers. |
| `updateTelemetrySettings`  | Update local telemetry settings.                      |

## Data Retention

According to the telemetry collector documentation,
stored telemetry events are retained for 400 days.

The collector applies rate limiting and replay detection.

Telemetry collection and retention policies are documented
at [senly.dev/docs/telemetry](https://senly.dev/docs/telemetry).

## Source Reference

The telemetry implementation is available for inspection
and independent review.

| Source                                     | Responsibility                                                  |
| ------------------------------------------ | --------------------------------------------------------------- |
| [`src/schema.ts`](src/schema.ts)           | Event schemas and validation contracts.                         |
| [`src/client.ts`](src/client.ts)           | Event collection, notice handling, buffering, and transmission. |
| [`src/config.ts`](src/config.ts)           | Configuration resolution and opt-out precedence.                |
| [`src/ids.ts`](src/ids.ts)                 | Pseudonymous identifier generation and project hashing.         |
| [`src/environment.ts`](src/environment.ts) | Runtime and environment metadata.                               |
| [`src/store.ts`](src/store.ts)             | Local settings and preference persistence.                      |

## Related Packages

| Package                   | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| [Core](../senly)          | Programmable billing infrastructure and development-only boot telemetry. |
| [CLI](../cli)             | Development tooling and telemetry preference management.                 |
| [Studio](../studio)       | Billing inspection and development environment.                          |
| [Environment](../std-env) | Shared runtime detection and environment utilities.                      |

## Documentation

- [Telemetry](https://senly.dev/docs/telemetry)
- [Environment Variables](https://senly.dev/docs/cli/environment-variables)
- [Application Configuration](https://senly.dev/docs/configuration)
- [CLI Installation](https://senly.dev/docs/cli/installation)

## Contributing

Contributions to telemetry transparency, data minimization,
schema validation, configuration controls, runtime compatibility,
and documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
