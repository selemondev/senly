<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Ingestion</h1>

<p align="center">
  Usage tracking for metered billing.
</p>

<p align="center">
  <a href="https://senly.dev/docs/ingestion">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ingestion">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Ingestion collects usage data from devices, language models, and data streams for billing.

## Features

- **[Devices](https://senly.dev/docs/ingestion/hardware)** · Track several devices for one customer without mixing their readings.
- **[Language models](https://senly.dev/docs/ingestion/llm)** · Count input and output tokens separately.
- **[Storage](https://senly.dev/docs/ingestion)** · Save the latest reading from each device in Redis.
- **[Delivery](https://senly.dev/docs/ingestion)** · Retry temporary failures and separate rejected events from the rest of the batch.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. You can start with in-memory storage.

```sh
npm install @senlys/ingestion@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/ingestion@next`
- Yarn · `yarn add @senlys/ingestion@next`
- Bun · `bun add @senlys/ingestion@next`

</details>

### Basic Usage

Use the billing instance from [Senly setup](https://senly.dev/docs/manual-setup) and an [API request meter](https://senly.dev/docs/metering).

`src/usage.ts`

```ts
import { DeltaStrategy, Ingestion } from "@senlys/ingestion";

import { billing } from "./billing";

const usage = Ingestion({ billing });
const requests = usage
	.strategy(new DeltaStrategy({ property: "requests" }))
	.ingest("api_request")
	.client({ externalCustomerId: "customer_1" });

await requests.record(1);
await usage.close();
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
