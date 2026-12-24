<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Ingestion</h1>

<p align="center">
  Convert raw usage readings into structured meter events for billing.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ingestion"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Ingestion requires Node.js 24 or later (or Bun). Deno is not supported.

| Package manager | Install                              |
| --------------- | ------------------------------------ |
| `npm`           | `npm install @senlys/ingestion@next` |
| `pnpm`          | `pnpm add @senlys/ingestion@next`    |
| `Yarn`          | `yarn add @senlys/ingestion@next`    |
| `Bun`           | `bun add @senlys/ingestion@next`     |

## Track cumulative counter deltas

Record two cumulative byte readings with `CounterStrategy` to compute the delta.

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

The first reading sets the `100` byte baseline, and the second emits a `45` byte meter event. Before process exit, call `usage.close()` to flush buffered events. Counter state stays in process memory by default, and a persistent store keeps baselines across restarts. `CounterStrategy` and `GaugeStrategy` reject incompatible client or checkpoint configuration for the same customer, event, and device before recording usage.

`DeltaStrategy` splits readings above `2,147,483,647` across multiple events with opaque idempotency keys. Split keys stay stable only when you pass `device` and a stable `id` and retry with the same timestamp and value. Without `id`, every `record()` call creates fresh keys. Drain outstanding split-reading retries before upgrading.

## Redis checkpoints

1. Use one dedicated standalone Redis primary that never expires, evicts, or rolls back acknowledged writes.
2. Call `initializeRedisStore(redis)` once on a fresh Redis database to create the catalog.
3. Save the returned `storeId` outside Redis, for example in `INGESTION_STORE_ID`.

Never call `initializeRedisStore(redis)` on startup or after data loss.

```ts
import { Ingestion, redisStore } from "@senlys/ingestion";
import { Redis } from "ioredis";

import { billing } from "./billing";

const url = process.env.INGESTION_REDIS_URL;
const storeId = process.env.INGESTION_STORE_ID;
if (!url || !storeId) {
	throw new Error("Set INGESTION_REDIS_URL and INGESTION_STORE_ID");
}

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

`durable` controls whether `record` returns `persisted` after a checkpoint commit. Set `durable: true` on `redisStore` only when acknowledged Redis writes survive restarts and failover. `interval` controls batching on the strategy. Set `interval: 0` on a strategy to attempt a checkpoint save on each reading.

If another writer holds the Redis lease, direct `record` calls return `retry` with reason `SERIES_BUSY` without automatic retries. The caller must retry refused readings in order, while the MQTT subscriber retries `SERIES_BUSY` results only. If a writer loses its lease or detects a write conflict, `record` returns `conflict` and stops that stale writer. Replay unsaved readings in order on the active writer. If the primary checkpoint key is missing, `redisStore` recovers only from the exact latest catalog copy and never rolls back to a previous version. If the catalog is missing, `storeId` does not match, or a checkpoint is invalid, `record` rejects with `INVALID_CHECKPOINT` and reports `STORE_FAILED`.

Keep an external backup of Redis. Senly cannot detect a full rollback of the whole store. On custom stores without leases, keep one writer per series. For prerelease version 1 checkpoints, follow the [version 1 migration guide](https://beta.senly.dev/docs/ingestion#version-1-migration).

## Usage sources

| Module                            | Input                                            |
| --------------------------------- | ------------------------------------------------ |
| `@senlys/ingestion`               | Counters, gauges, elapsed time, and byte streams |
| `@senlys/ingestion/llm`           | Token usage                                      |
| `@senlys/ingestion/s3`            | S3 uploads                                       |
| `@senlys/ingestion/opentelemetry` | OpenTelemetry spans                              |
| `@senlys/ingestion/mqtt`          | Device readings                                  |

## Documentation

- [Meters and aggregation](https://beta.senly.dev/docs/metering)
- [Hardware readings](https://beta.senly.dev/docs/ingestion/hardware)
- [Streams and timers](https://beta.senly.dev/docs/ingestion/streams-and-timers)
- [Token usage](https://beta.senly.dev/docs/ingestion/llm)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/ingestion/LICENSE). © 2026 Senly.
