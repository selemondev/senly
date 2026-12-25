<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Redis</h1>

<p align="center">
  Caching and rate limits for Senly.
</p>

<p align="center">
  <a href="https://senly.dev/docs/redis">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/redis">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Redis caches data and tracks request limits across servers.

## Features

- **[Caching](https://senly.dev/docs/redis)** · Choose how long to keep frequently requested data.
- **[Rate limits](https://senly.dev/docs/concepts/rate-limits)** · Track how many requests remain for each client.
- **[ioredis](https://senly.dev/docs/redis/ioredis)** · Use Redis over TCP for caching and background jobs.
- **[Upstash](https://senly.dev/docs/redis/upstash)** · Use HTTP for caching and a separate TCP connection to the same database for background jobs.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun, with ioredis `^6.2.0`. Senly supports standalone Redis and Sentinel. It does not support Redis Cluster.

```sh
npm install @senlys/redis@next ioredis
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/redis@next ioredis`
- Yarn · `yarn add @senlys/redis@next ioredis`
- Bun · `bun add @senlys/redis@next ioredis`

</details>

In production, turn on persistence and turn off key eviction. Follow the [ioredis guide](https://senly.dev/docs/redis/ioredis) for the required Redis configuration.

### Basic Usage

Set `REDIS_URL` to the address of your local Redis server.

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

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
