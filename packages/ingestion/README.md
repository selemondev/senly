<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Ingestion</h1>

<p align="center">
  Convert software activity and hardware readings into idempotent Senly meter events.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ingestion"><strong>Documentation</strong></a> · <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion">Source</a> · <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement      | Supported version                                                   |
| ---------------- | ------------------------------------------------------------------- |
| Node.js          | `24` or later, or Bun                                               |
| Redis (optional) | Dedicated standalone primary with `ioredis` for durable checkpoints |

## Install

| Package manager | Command                              |
| --------------- | ------------------------------------ |
| npm             | `npm install @senlys/ingestion@next` |
| pnpm            | `pnpm add @senlys/ingestion@next`    |
| Yarn            | `yarn add @senlys/ingestion@next`    |
| Bun             | `bun add @senlys/ingestion@next`     |

## Track cumulative counter deltas

Create `counter.ts` to record two cumulative byte readings with `CounterStrategy` and print the emitted meter event properties.

`counter.ts`

```ts
import { CounterStrategy, Ingestion } from "@senlys/ingestion";

const usage = Ingestion({
	billing: {
		meterEvents: {
			async batch({ events }) {
				console.log(events.map((event) => event.properties));
				return {};
			},
		},
	},
});
const counter = usage
	.strategy(new CounterStrategy({ property: "bytes" }))
	.ingest("network_traffic")
	.client({ externalCustomerId: "customer_1", device: "router_1" });
const now = Date.now();
await counter.record(100, { at: now - 1000 });
await counter.record(145, { at: now });
await usage.close();
```

The first reading sets the `100` byte baseline, and the `145` byte reading yields `45` bytes. During `await usage.close()`, the batch callback prints `[{ bytes: 45, device: "router_1", strategy: "counter" }]`. Before process exit, stop producers, await outstanding readings, and call `await usage.close()`. Counter and gauge state stays in process memory by default through `memoryStore()`.

`DeltaStrategy` splits readings above `2,147,483,647`. To preserve retry keys, pass `device` and a stable `id` with the same timestamp and value. Without `id`, each call creates fresh keys. Before an upgrade, drain outstanding split-reading retries.

## Redis checkpoints

| Package manager | Command                                      |
| --------------- | -------------------------------------------- |
| npm             | `npm install @senlys/ingestion@next ioredis` |
| pnpm            | `pnpm add @senlys/ingestion@next ioredis`    |
| Yarn            | `yarn add @senlys/ingestion@next ioredis`    |
| Bun             | `bun add @senlys/ingestion@next ioredis`     |

1. Use one dedicated standalone Redis primary with persistence turned on and eviction and key expiry turned off.
2. Stop all ingestion writers and execute `provision-ingestion.ts` once against a fresh Redis database. Never call `initializeRedisStore(redis)` on startup, after data loss, or after a lost reply. If the catalog exists, the call throws an error.
3. Save the printed `storeId` outside Redis in `INGESTION_STORE_ID` and start writers through `ingestion.ts`.

`provision-ingestion.ts`

```ts
import { initializeRedisStore } from "@senlys/ingestion";
import { Redis } from "ioredis";

const url = process.env.INGESTION_REDIS_URL;
if (!url) throw new Error("Set INGESTION_REDIS_URL");
const redis = new Redis(url);
try {
	console.log(`INGESTION_STORE_ID=${await initializeRedisStore(redis)}`);
} finally {
	redis.disconnect();
}
```

Executing `provision-ingestion.ts` creates the Redis catalog and prints `INGESTION_STORE_ID=<uuid>`. In `ingestion.ts`, `./billing` is the configured Core module exporting `billing`.

`ingestion.ts`

```ts
import { Ingestion, redisStore } from "@senlys/ingestion";
import { Redis } from "ioredis";

import { billing } from "./billing";

const url = process.env.INGESTION_REDIS_URL;
const storeId = process.env.INGESTION_STORE_ID;
if (!url || !storeId)
	throw new Error("Set INGESTION_REDIS_URL and INGESTION_STORE_ID");
const redis = new Redis(url);
export const ingestion = Ingestion({
	billing,
	store: redisStore(redis, { storeId }),
});
export async function closeIngestion() {
	try {
		await ingestion.close();
	} finally {
		redis.disconnect();
		await billing.close();
	}
}
```

`closeIngestion()` attempts a final send of buffered readings, disconnects Redis, and closes Core. That final send cannot guarantee delivery. Ingestion rejects counter and gauge configuration conflicts on the same customer, event, and device before recording and on an incompatible checkpoint after a restart.

## Operational constraints

| Topic               | Requirement                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retries             | Ingestion retries failed batch sends on transient network, `408`, `425`, `429`, and `5xx` errors. Ingestion isolates failing `4xx` events through `EVENT_REJECTED` and reports unsent events during `close()` through `SEND_FAILED`. An isolated `422` response on a counter or gauge stops that writer for the series.                                   |
| Durability          | `durable` defaults to `false` on `redisStore`. Set `durable: true` only when acknowledged Redis writes survive restarts and failover. Set `interval: 0` on a strategy to save a checkpoint on each reading.                                                                                                                                               |
| Series conflicts    | If another writer owns the lease, `record()` returns `{ status: "retry", reason: "SERIES_BUSY" }` and the caller must retry readings in time order. On lease loss or write conflict, `record()` returns `{ status: "conflict" }`, reports `CHECKPOINT_CONFLICT`, and stops that stale writer. Replay unsaved readings in time order on the active writer. |
| Backups             | Keep an external Redis backup and retain source readings until billing accepts each event. Missing catalogs, mismatched `storeId`, or invalid checkpoints return `{ status: "rejected", reason: "INVALID_CHECKPOINT" }` and report `STORE_FAILED`.                                                                                                        |
| Version 1 migration | Version 1 checkpoints do not convert to version 2. Stop producers, call `await ingestion.close()`, reconcile source readings, provision a clean version 2 store, and follow the [version 1 migration guide](https://senly.dev/docs/ingestion#version-1-migration).                                                                                        |

See the [Ingestion overview](https://senly.dev/docs/ingestion) for configuration validation, queue capacity, and custom store contracts.

## Usage sources

| Module                            | Guide                                                                                                                                     | Client package                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `@senlys/ingestion`               | [Hardware readings](https://senly.dev/docs/ingestion/hardware), [Streams and timers](https://senly.dev/docs/ingestion/streams-and-timers) | None                                                   |
| `@senlys/ingestion/llm`           | [Token usage](https://senly.dev/docs/ingestion/llm)                                                                                       | `ai`, `openai`, `@anthropic-ai/sdk`, or `@tanstack/ai` |
| `@senlys/ingestion/s3`            | [S3 uploads](https://senly.dev/docs/ingestion/s3)                                                                                         | `@aws-sdk/client-s3` (`^3.0.0`)                        |
| `@senlys/ingestion/opentelemetry` | [OpenTelemetry](https://senly.dev/docs/ingestion/opentelemetry)                                                                           | `@opentelemetry/api`, `@opentelemetry/sdk-trace-base`  |
| `@senlys/ingestion/mqtt`          | [MQTT devices](https://senly.dev/docs/ingestion/mqtt)                                                                                     | `mqtt`                                                 |

## Documentation

- [Ingestion overview](https://senly.dev/docs/ingestion)
- [Meters and aggregation](https://senly.dev/docs/metering)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/ingestion/LICENSE). © 2026 Senly.
