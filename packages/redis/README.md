<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Redis</h1>

<p align="center">
  Cache billing data and limit requests with Redis.
</p>

<p align="center">
  <a href="https://senly.dev/docs/redis">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/redis">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Redis connects Senly Core to Redis through ioredis or Upstash. Use it to cache frequently read values and count requests over a period of time.

## Features

- **[Key caching](https://senly.dev/docs/redis)** · Set how long a cached value lasts in milliseconds.
- **[Rate limits](https://senly.dev/docs/concepts/rate-limits)** · Count requests within a sliding time window and find out how many remain.
- **[TCP client](https://senly.dev/docs/redis/ioredis)** · Use an ioredis client for caching and background jobs.
- **[Upstash client](https://senly.dev/docs/redis/upstash)** · Connect to Upstash over HTTP and use a separate TCP connection for the job queue.

## Getting Started

Use Node.js 24 or later, or Bun, with ioredis `^6.2.0` for Core. Production requires standalone or Sentinel Redis with `maxmemory-policy noeviction` and `appendonly yes` or RDB `save` rules. Redis Cluster is not supported.

```sh
npm install @senlys/redis@next ioredis
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/redis@next ioredis`
- Yarn · `yarn add @senlys/redis@next ioredis`
- Bun · `bun add @senlys/redis@next ioredis`

</details>

Reuse one adapter across requests. If you use Upstash, pass a `rediss://` TCP queue connection for the same database to Core. Read the [ioredis guide](https://senly.dev/docs/redis/ioredis) to finish setup.

<details>
<summary>Cache values in Redis</summary>

In `cache.ts`, wrap an `ioredis` client with `ioRedisAdapter` to cache an entry for `60` seconds with a `60000` millisecond TTL. Call `consume` to take one of `100` requests in a `60` second window.

`cache.ts`

```ts
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";
import { Redis } from "ioredis";

const client = new Redis("redis://127.0.0.1:6379");
const cache = ioRedisAdapter({ client });

try {
	await cache.set("example:plan", { id: "pro" }, 60_000);
	const plan = await cache.get<{ id: string }>("example:plan");
	const rate = await cache.consume("api:client_1", 100, 60);
	console.log(plan?.id, rate.admitted, rate.remaining);
} finally {
	client.disconnect();
}
```

Executing `cache.ts` against an empty bucket prints `pro true 99`. Missing or expired keys return `null`. Every key uses the default `senly:` prefix. Reuse one adapter instance across requests. If Redis cannot evaluate a rate limit during an HTTP request, Core returns HTTP `503`.

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
