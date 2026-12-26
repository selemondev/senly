<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Ingestion</h1>

<p align="center">
  Programmable usage ingestion infrastructure for metered billing.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ingestion">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Ingestion provides the primitives and infrastructure to transform
application activity, hardware readings, and data streams into billable
usage events.

It separates usage collection from billing logic through a composable,
strategy-based architecture. Developers can define how consumption is
measured, processed, and delivered without coupling their data sources
to the underlying billing engine.

From language model tokens and API requests to network traffic, compute
time, and physical device readings, Senly Ingestion provides a unified
foundation for consumption-based billing systems.

## Features

- **Strategy-based architecture** — Define how raw readings are
  transformed into billable usage events.
- **[Hardware ingestion](https://senly.dev/docs/ingestion/hardware)** —
  Track consumption across multiple devices while maintaining isolated
  readings and checkpoints.
- **[Language model ingestion](https://senly.dev/docs/ingestion/llm)** —
  Capture input and output token consumption independently.
- **Streams and timers** — Measure continuous consumption,
  elapsed time, and streamed activity.
- **Batch delivery** — Buffer and deliver usage events in batches.
- **Idempotency** — Generate stable event identities for supported
  retry workflows.
- **Checkpoint storage** — Maintain ingestion state through
  in-memory or Redis-backed storage.
- **Concurrency controls** — Coordinate writers through leases
  and detect conflicting checkpoint updates.
- **Failure handling** — Retry transient failures, isolate rejected
  events, and report unsuccessful deliveries.
- **Extensibility** — Implement custom ingestion strategies,
  storage contracts, and event sinks.

## Strategies

Senly Ingestion provides composable strategies for different
consumption models.

| Strategy            | Description                                     | Example                                  |
| ------------------- | ----------------------------------------------- | ---------------------------------------- |
| `DeltaStrategy`     | Record individual increments in consumption.    | API requests, tokens, transactions.      |
| `CounterStrategy`   | Calculate consumption from cumulative readings. | Electricity meters, network traffic.     |
| `GaugeStrategy`     | Measure changing values over time.              | Resource utilization, storage usage.     |
| `DeltaTimeStrategy` | Measure elapsed time.                           | Compute sessions, machine usage.         |
| `StreamStrategy`    | Process consumption from streamed activity.     | Streaming responses and continuous data. |

Strategies determine how readings become usage events, independently
of how those events are ultimately priced or billed.

## Architecture

```mermaid
graph TD
    A[Applications] --> E[Ingestion Pipeline]
    B[Hardware Devices] --> E
    C[Language Models] --> E
    D[Streams and Timers] --> E

    E --> F[Ingestion Strategies]
    F <--> G[Checkpoint Storage]
    F --> H[Event Buffer]
    H --> I[Batch Delivery]
    I --> J[Meter Event Sink]
    J --> K[Billing Engine]
```

The ingestion pipeline handles measurement, transformation,
checkpoint management, and event delivery. Pricing and billing
remain the responsibility of the downstream billing system.

## Use Cases

| Domain                  | Billable consumption                         |
| ----------------------- | -------------------------------------------- |
| Artificial intelligence | Input tokens, output tokens, model requests. |
| Cloud infrastructure    | Compute time, storage, resource utilization. |
| Telecommunications      | Bandwidth and network traffic.               |
| Internet of Things      | Device activity and sensor readings.         |
| Energy infrastructure   | Electricity and resource consumption.        |
| API infrastructure      | Requests and individual operations.          |
| Software applications   | Feature usage and customer activity.         |

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install @senlys/ingestion
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/ingestion

# Yarn
yarn add @senlys/ingestion

# Bun
bun add @senlys/ingestion
```

</details>

### Basic Usage

Create an ingestion pipeline using a configured billing instance
and an existing usage meter.

`src/usage.ts`

```ts
import { DeltaStrategy, Ingestion } from "@senlys/ingestion";

import { billing } from "./billing";

const usage = Ingestion({ billing });

const requests = usage
	.strategy(new DeltaStrategy({ property: "requests" }))
	.ingest("api_request")
	.client({ externalCustomerId: "customer_1" });

await requests.record(1);
await usage.close();
```

The pipeline converts each recorded increment into a usage event
and delivers buffered events to the configured billing instance.

See the [metering documentation](https://senly.dev/docs/metering)
for configuring meters and consumption-based pricing.

### Cumulative Readings

Use a counter strategy when the data source reports cumulative
consumption rather than individual increments.

```ts
import { CounterStrategy, Ingestion } from "@senlys/ingestion";

import { billing } from "./billing";

const usage = Ingestion({ billing });

const network = usage
	.strategy(new CounterStrategy({ property: "bytes" }))
	.ingest("network_traffic")
	.client({
		externalCustomerId: "customer_1",
		device: "router_1",
	});

const now = Date.now();

await network.record(100, { at: now - 1000 });
await network.record(145, { at: now });

await usage.close();
```

The first reading establishes a baseline. The second reading
produces a consumption delta of 45 bytes.

## Storage and Reliability

Ingestion supports in-memory storage for local development and
Redis-backed checkpoint storage for persistent deployments.

Persistent checkpoints allow stateful strategies to retain their
measurement state across process restarts.

Redis-backed ingestion includes mechanisms for writer coordination,
checkpoint conflict detection, and stale writer protection.

Delivery guarantees depend on storage configuration, source replay,
and application-level handling of rejected or unsent events.

Read the [ingestion documentation](https://senly.dev/docs/ingestion)
for provisioning, durability requirements, concurrency behavior,
and recovery procedures.

## Related Packages

| Package             | Description                                    |
| ------------------- | ---------------------------------------------- |
| [Core](../senly)    | Meter events, pricing, and billing operations. |
| [Redis](../redis)   | Redis integration and caching infrastructure.  |
| [Shared](../shared) | Shared contracts, types, and utilities.        |
| [Studio](../studio) | Inspect billing records and usage data.        |
| [CLI](../cli)       | Development and operational tooling.           |

## Documentation

- [Ingestion Overview](https://senly.dev/docs/ingestion)
- [Hardware Ingestion](https://senly.dev/docs/ingestion/hardware)
- [Language Model Ingestion](https://senly.dev/docs/ingestion/llm)
- [Streams and Timers](https://senly.dev/docs/ingestion/streams-and-timers)
- [Metering](https://senly.dev/docs/metering)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
