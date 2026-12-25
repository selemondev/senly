<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Ingestion</h1>

<p align="center">
  Turn meter readings and API activity into billable usage.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ingestion">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Ingestion records how much of a service each customer uses. If a device counter rises from 100 to 145 bytes, Senly records 45 bytes of usage.

## Features

- **[Hardware counters](https://senly.dev/docs/ingestion/hardware)** · Record the increase between two readings from the same device.
- **[Language models](https://senly.dev/docs/ingestion/llm)** · Track the tokens a model reads and generates.
- **[Checkpoint storage](https://senly.dev/docs/ingestion)** · Keep the last reading in memory or save it in Redis between restarts.
- **[Batch retries](https://senly.dev/docs/ingestion)** · Retry temporary failures and separate rejected events from the rest of the batch.

## Getting Started

Use Node.js 24 or later, or Bun. The example keeps readings in memory. For Redis checkpoints, use a dedicated standalone server with persistence enabled and no key expiry or eviction.

```sh
npm install @senlys/ingestion@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/ingestion@next`
- Yarn · `yarn add @senlys/ingestion@next`
- Bun · `bun add @senlys/ingestion@next`

</details>

Before shutdown, stop new readings, wait for pending readings, and call `await usage.close()` to send the last batch. See the [ingestion guide](https://senly.dev/docs/ingestion) for retries and storage options.

<details>
<summary>Track cumulative counter deltas</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
