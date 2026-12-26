<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Redis</h1>

<p align="center">
  Redis-backed caching and distributed rate-limiting infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/redis">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/redis">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Redis provides the Redis adapters and caching abstractions
used throughout the Senly ecosystem.

It separates caching and distributed rate limiting from the
underlying Redis client, allowing developers to integrate
their own Redis infrastructure through a consistent interface.

Applications can use locally hosted Redis, managed Redis services,
or supported HTTP-based Redis integrations while retaining control
over their deployment and connection configuration.

## Features

- **Adapter-based architecture** — Integrate Redis infrastructure
  through consistent caching contracts.
- **[Caching](https://senly.dev/docs/redis)** —
  Store and retrieve frequently accessed data with configurable
  expiration policies.
- **[Distributed rate limiting](https://senly.dev/docs/concepts/rate-limits)** —
  Coordinate request limits across application instances.
- **[ioredis integration](https://senly.dev/docs/redis/ioredis)** —
  Connect to Redis over TCP using an existing Redis client.
- **[Upstash integration](https://senly.dev/docs/redis/upstash)** —
  Access Redis through HTTP for caching operations.
- **Background job infrastructure** — Support the Redis
  connectivity required by Senly's background processing.
- **Infrastructure ownership** — Configure and operate your
  own Redis deployment using your own credentials.

## Adapters

| Adapter                                         | Transport | Purpose                                                                |
| ----------------------------------------------- | --------- | ---------------------------------------------------------------------- |
| [ioredis](https://senly.dev/docs/redis/ioredis) | TCP       | Caching, rate limiting, and background job connectivity.               |
| [Upstash](https://senly.dev/docs/redis/upstash) | HTTP      | HTTP-based caching with a separate TCP connection for background jobs. |

When using Upstash, the HTTP adapter and background job connection
must target the same Redis database.

## Architecture

```mermaid
graph TD
    A[Senly Core] --> D[Senly Redis]
    B[Application Logic] --> D

    D --> E[Cache Interface]
    E --> F[ioredis Adapter]
    E --> G[Upstash Adapter]

    F -->|TCP| H[Redis]
    G -->|HTTP| H

    A --> I[Background Jobs]
    I -->|TCP| H
```

Senly Redis abstracts cache access from the underlying transport
and provider. Background jobs retain their separate TCP connection
requirements.

## Getting Started

### Requirements

| Requirement    | Supported configuration     |
| -------------- | --------------------------- |
| Runtime        | Node.js 24 or later, or Bun |
| ioredis        | `^6.2.0`                    |
| Redis topology | Standalone or Sentinel      |
| Redis Cluster  | Not supported               |

### Installation

Install Senly Redis alongside your chosen Redis client.

The following example uses ioredis.

```sh
npm install @senlys/redis ioredis
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/redis ioredis

# Yarn
yarn add @senlys/redis ioredis

# Bun
bun add @senlys/redis ioredis
```

</details>

### Basic Usage

Configure `REDIS_URL` and create a cache adapter using an
existing Redis connection.

`src/cache.ts`

```ts
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";
import { Redis } from "ioredis";

const client = new Redis(process.env.REDIS_URL!);
const cache = ioRedisAdapter({ client });

try {
	await cache.set("customer:1:plan", "pro", 60_000);

	console.log(await cache.get("customer:1:plan"));
} finally {
	client.disconnect();
}
```

The example stores a customer plan with a 60-second expiration
and retrieves it through the cache adapter.

See the [Redis documentation](https://senly.dev/docs/redis)
for adapter configuration and integration instructions.

## Production Configuration

Redis is part of Senly's operational infrastructure and should
be configured according to the requirements of the workloads
that depend on it.

- Enable persistence.
- Disable key eviction.
- Use authenticated connections.
- Keep Redis credentials on the server.
- Monitor memory utilization and connection health.
- Follow the supported deployment topology requirements.

Read the [ioredis configuration guide](https://senly.dev/docs/redis/ioredis)
for production requirements, connection settings, and deployment guidance.

## Related Packages

| Package                   | Description                                                       |
| ------------------------- | ----------------------------------------------------------------- |
| [Core](../senly)          | Programmable billing engine and runtime infrastructure.           |
| [Ingestion](../ingestion) | Usage ingestion with independent Redis-backed checkpoint storage. |
| [CLI](../cli)             | Configuration validation and infrastructure diagnostics.          |
| [Logger](../logger)       | Structured logging and application diagnostics.                   |
| [Studio](../studio)       | Inspection of billing records and background jobs.                |

## Documentation

- [Redis Overview](https://senly.dev/docs/redis)
- [ioredis Adapter](https://senly.dev/docs/redis/ioredis)
- [Upstash Adapter](https://senly.dev/docs/redis/upstash)
- [Rate Limits](https://senly.dev/docs/concepts/rate-limits)
- [Configuration](https://senly.dev/docs/configuration)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
