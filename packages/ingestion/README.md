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
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/ingestion` · Node.js 24+

## Quick start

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

The first reading sets the `100` byte baseline, and the next reading emits a `45` byte meter event. Before process exit, flush buffered events.

Counter state lives in process memory by default. To keep baselines across restarts, configure a persistent store.

## Usage sources

| Module                            | Input                                           |
| --------------------------------- | ----------------------------------------------- |
| `@senlys/ingestion`               | Counters, gauges, elapsed time and byte streams |
| `@senlys/ingestion/llm`           | Token usage                                     |
| `@senlys/ingestion/s3`            | S3 uploads                                      |
| `@senlys/ingestion/opentelemetry` | OpenTelemetry spans                             |
| `@senlys/ingestion/mqtt`          | Device readings                                 |

## Documentation

- [Meters and aggregation](https://beta.senly.dev/docs/metering)
- [Hardware readings](https://beta.senly.dev/docs/ingestion/hardware)
- [Streams and timers](https://beta.senly.dev/docs/ingestion/streams-and-timers)
- [Token usage](https://beta.senly.dev/docs/ingestion/llm)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/ingestion/LICENSE)
