# @senly/logger

Structured runtime logging for Senly applications and packages.

The package builds wide events through `evlog`. It adds Senly field contracts, redaction, sampling, enrichment, streams, retries, and shutdown flushing.

## Requirements

- Node.js 24 or later
- An ESM project

## Installation

```sh
bun add @senly/logger
```

`@senly/std-env` and `evlog` install as package dependencies.

## Basic usage

Initialize the process-wide logger before the application handles work.

```ts
import {
	createAppLogger,
	createConsoleDrain,
	initRuntimeLogger,
} from "@senly/logger";

await initRuntimeLogger("checkout-service", {
	drain: createConsoleDrain(),
	environment: process.env.NODE_ENV ?? "development",
	pipeline: false,
	silent: true,
});

const log = createAppLogger({
	runtime: { version: "1.0.0" },
});

log.info("Checkout started", {
	actor: { customerId: "cus_123" },
	payment: { paymentIntentId: "pi_123" },
});

await log.flush();
```

`initRuntimeLogger` flushes the prior configuration before it installs the new configuration. Always await this function.

## Scoped loggers

Use a scoped logger when several records share fields.

```ts
import {
	createPaymentLog,
	createProviderLog,
	createRequestLog,
	createWorkerLog,
} from "@senly/logger";

const requestLog = createRequestLog({
	method: "POST",
	requestId: "req_123",
	route: "/checkout",
});

requestLog.set({ actor: { customerId: "cus_123" } });
requestLog.info("Request accepted");

const paymentLog = createPaymentLog({
	payment: { paymentIntentId: "pi_123" },
});
paymentLog.info("Payment submitted");

const providerLog = createProviderLog({
	provider: { provider: "daraja" },
});
providerLog.warn("Provider response was delayed");

const workerLog = createWorkerLog({
	queue: { jobId: "job_123", queueName: "payments" },
});
workerLog.info("Job completed");
```

Each terminal call emits one event. Reusing a scoped logger keeps stable context and removes fields from the prior terminal event.

## Drains and delivery

A batched drain receives `LogDrainRecord[]`.

```ts
import { createDrain, initRuntimeLogger } from "@senly/logger";

const drain = createDrain(async (records) => {
	const response = await fetch("https://logs.example.test/ingest", {
		body: JSON.stringify(records),
		headers: { "content-type": "application/json" },
		method: "POST",
	});
	if (!response.ok) {
		throw new Error(`Log drain failed with status ${response.status}`);
	}
});

await initRuntimeLogger("billing-api", {
	drain,
	pipeline: {
		batch: { intervalMs: 2_000, size: 50 },
		maxBufferSize: 1_000,
		retry: {
			backoff: "exponential",
			initialDelayMs: 500,
			maxAttempts: 3,
			maxDelayMs: 10_000,
		},
	},
});
```

Set `pipeline` to `false` for immediate delivery. `flushRuntimeLogs` waits for buffered and in-flight records.

If a supported evlog adapter provides a throwing `raw` drain, the pipeline uses it for retry and drop accounting.

## Redaction

Redaction runs before console output, streams, and external drains. It runs again after enrichers.

The defaults mask credential keys, Bearer tokens, JWTs, valid card numbers, phone numbers, and raw payload fields. Email-key redaction is disabled by default.

```ts
await initRuntimeLogger("billing-api", {
	redact: {
		keys: ["client-secret"],
		patterns: [/sk_live_[a-z0-9]+/gi],
		redactEmails: true,
		redactPhoneNumbers: true,
	},
});
```

Use `redactLogValue` or `redactStringValue` when code needs redaction without a runtime logger.

## Sampling

Sampling applies only to external drains. The internal stream receives every redacted event.

```ts
await initRuntimeLogger("billing-api", {
	sampling: {
		keep: [{ domain: "payment", outcome: "failed" }, { durationMs: 2_000 }],
		rates: {
			debug: 5,
			error: 100,
			info: 20,
			warn: 100,
		},
	},
});
```

Errors, failed outcomes, and HTTP errors are always retained.

## Enrichers

Enrichers run in order. An enricher can return an event, return nothing, or return a promise.

```ts
import {
	createEnricher,
	createRuntimeEnricher,
	initRuntimeLogger,
} from "@senly/logger";

await initRuntimeLogger("billing-api", {
	enrichers: [
		createRuntimeEnricher({
			environment: "production",
			service: "billing-api",
			version: "1.0.0",
		}),
		createEnricher(async (event) => ({
			...event,
			region: "af-south-1",
		})),
	],
});
```

Enricher errors do not stop logging. Fields added by enrichers pass through redaction before delivery.

## Internal event stream

The internal stream supports live subscribers, recent history, and asynchronous iteration.

```ts
import { getRecentLogs, subscribeToLogs } from "@senly/logger";

const unsubscribe = subscribeToLogs(
	(event) => {
		console.log(event);
	},
	{ filter: (event) => event.level === "error" },
);

const recentErrors = getRecentLogs((event) => event.level === "error");

unsubscribe();
```

Set `stream` to `false` in `initRuntimeLogger` to disable internal stream delivery.

## Shutdown

Flush buffered records during application shutdown.

```ts
import { flushRuntimeLogs } from "@senly/logger";

await flushRuntimeLogs();
```

The runtime logger also registers bounded flush handling for `beforeExit`, `SIGTERM`, and `SIGINT`. Explicit flushing gives the application control over shutdown order.

## Package entry points

| Entry point               | Purpose                      |
| ------------------------- | ---------------------------- |
| `@senly/logger`           | Complete public API          |
| `@senly/logger/drains`    | Drain helpers                |
| `@senly/logger/enrichers` | Enricher helpers             |
| `@senly/logger/fields`    | Structured field types       |
| `@senly/logger/redact`    | Redaction utilities          |
| `@senly/logger/runtime`   | Runtime logger and factories |
| `@senly/logger/sampling`  | Sampling utilities           |
| `@senly/logger/stream`    | In-process event stream      |

## Development

Run these commands from the repository root.

```sh
bun --filter @senly/logger check
bun --filter @senly/logger build
bun --filter @senly/logger pack:dry-run
```

Tests live in `packages/logger/tests`.

## License

MIT
