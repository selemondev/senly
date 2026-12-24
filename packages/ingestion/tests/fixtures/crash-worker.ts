import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { CounterStrategy, GaugeStrategy, Ingestion } from "../../src/index";
import { checkpointStore } from "./checkpoint-store";

const [, , strategy, phase, retry] = process.argv;
const origin = Date.UTC(2025, 0, 1);
const restart = phase === "recover";
Date.now = () => origin + (restart ? 10_000 : 0);

const db = new DatabaseSync("checkpoints.sqlite");
const store = checkpointStore(db);
let writes = 0;
const ingestion = Ingestion({
	flushInterval: 60_000,
	store: {
		get: store.get,
		async compareAndSwap(key, expected, next, expectedValue) {
			writes++;
			if (writes === 2 && phase === "before-save") process.exit(42);
			if (writes === 3 && phase === "during-cleanup") process.exit(42);
			return store.compareAndSwap(key, expected, next, expectedValue);
		},
	},
	billing: {
		meterEvents: {
			async batch({ events }) {
				appendFileSync("submissions", JSON.stringify(events) + "\n");
				if (phase === "before-ack") process.exit(42);
				return {};
			},
		},
	},
	onError(error) {
		throw error;
	},
});
const options = { property: "units", interval: 0 };
const client = ingestion
	.strategy(
		strategy === "counter"
			? new CounterStrategy(options)
			: new GaugeStrategy({ ...options, per: "second" }),
	)
	.ingest("usage")
	.client({ externalCustomerId: "site" });

if (!restart) await client.record(10, { at: origin });
if (!restart || retry === "retry") {
	await client.record(20, { at: origin + 1000 });
}
if (phase === "before-submit") process.exit(42);
await ingestion.close();
db.close();
