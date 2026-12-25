<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Redis</h1>

<p align="center">
  Connect billing caches, heartbeats, and sliding-window rate limits to <code>ioredis</code> and Upstash Redis clients.
</p>

<p align="center">
  <a href="https://senly.dev/docs/redis"><strong>Documentation</strong></a> · <a href="https://github.com/selemondev/senly/tree/dev/packages/redis">Source</a> · <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement               | Supported version                                         |
| ------------------------- | --------------------------------------------------------- |
| Node.js                   | `24` or later, or Bun                                     |
| TCP client (optional)     | `ioredis` (`^6.2.0` with Core)                            |
| Upstash client (optional) | `@upstash/redis` with a `rediss://` TCP `queueConnection` |
| Production Redis topology | Standalone or Sentinel with `maxmemory-policy noeviction` |

Redis Cluster is not supported. Turn on `appendonly yes` or RDB `save` rules in production. Payments, balances, invoices, and idempotency keys stay in PostgreSQL or MySQL, never in Redis.

## Install

| Package manager | Command                                  |
| --------------- | ---------------------------------------- |
| npm             | `npm install @senlys/redis@next ioredis` |
| pnpm            | `pnpm add @senlys/redis@next ioredis`    |
| Yarn            | `yarn add @senlys/redis@next ioredis`    |
| Bun             | `bun add @senlys/redis@next ioredis`     |

## Cache values in Redis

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

## Client adapters

| Import                          | Exports                                                                                                                                    | Core queue connection                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `@senlys/redis`                 | `RedisClient`, `RedisClientConfig`, `RateLimitBucket`, `RateLimitCategory`, `RateLimitConfig`, `RateLimitAction`, `RateLimitConsumeResult` | Shared client and rate limit contracts                        |
| `@senlys/redis/ioredis-adapter` | `ioRedisAdapter({ client, keyPrefix })`                                                                                                    | Inherits TCP `queueConnection` from the `ioredis` client      |
| `@senlys/redis/upstash-adapter` | `upstashAdapter({ client, keyPrefix })`                                                                                                    | Requires a `rediss://` TCP `queueConnection` in `createSenly` |

With `upstashAdapter`, pass a `rediss://` TCP `queueConnection` pointing to the same database in `createSenly`. If `queueConnection` is missing, `createSenly` stops at startup. Follow the [ioredis guide](https://senly.dev/docs/redis/ioredis) or the [Upstash guide](https://senly.dev/docs/redis/upstash) for Core setup.

## Documentation

- [Redis configuration](https://senly.dev/docs/redis)
- [ioredis](https://senly.dev/docs/redis/ioredis)
- [Upstash](https://senly.dev/docs/redis/upstash)
- [Rate limits](https://senly.dev/docs/concepts/rate-limits)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/redis/LICENSE). © 2026 Senly.
