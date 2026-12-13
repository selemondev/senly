<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Redis</h1>

<p align="center">
  Connect billing caches to <code>ioredis</code> and Upstash Redis clients.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/redis"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/redis">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Redis adapters support Node.js 24 or later and Bun. Deno is not supported.

| Package manager | Install                                  |
| --------------- | ---------------------------------------- |
| `npm`           | `npm install @senlys/redis@next ioredis` |
| `pnpm`          | `pnpm add @senlys/redis@next ioredis`    |
| `Yarn`          | `yarn add @senlys/redis@next ioredis`    |
| `Bun`           | `bun add @senlys/redis@next ioredis`     |

## Cache values in Redis

Wrap an `ioredis` client with `ioRedisAdapter`, then write and read a short-lived cache entry.

```ts
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";
import { Redis } from "ioredis";

const client = new Redis("redis://127.0.0.1:6379");
const cache = ioRedisAdapter({ client });

try {
	await cache.set("example:plan", { id: "pro" }, 60_000);
	const plan = await cache.get<{ id: string }>("example:plan");
	console.log(plan?.id);
} finally {
	client.disconnect();
}
```

Live keys return their value, and missing or expired keys return `null`. Reuse one adapter instance across requests. Every key uses the default prefix `senly:`, and Upstash connections use the Upstash adapter instead.

## Client adapters

| Import                          | Factory                      |
| ------------------------------- | ---------------------------- |
| `@senlys/redis/ioredis-adapter` | `ioRedisAdapter({ client })` |
| `@senlys/redis/upstash-adapter` | `upstashAdapter({ client })` |

## Documentation

- [Redis configuration](https://beta.senly.dev/docs/redis)
- [ioredis](https://beta.senly.dev/docs/redis/ioredis)
- [Upstash](https://beta.senly.dev/docs/redis/upstash)
- [Rate limits](https://beta.senly.dev/docs/concepts/rate-limits)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/redis/LICENSE). © 2026 Senly.
