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

The first reading sets the `100` byte baseline, and the second reading emits a `45` byte meter event. Before process exit, call `usage.close()` to flush buffered events. Counter state stays in process memory by default, so configure a persistent store to keep baselines across restarts. `CounterStrategy` and `GaugeStrategy` reject incompatible client or checkpoint settings for the same customer, event, and device before recording usage. `DeltaStrategy` readings above `2,147,483,647` split across collision-safe SHA-256 chunk keys (`delta-chunk:v1:...`); drain any in-flight retries of pre-upgrade split readings before upgrading.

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
