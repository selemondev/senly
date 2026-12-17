import {
	appendFileSync,
	existsSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";

import { CounterStrategy, GaugeStrategy, Ingestion } from "../../src/index";

const [, , strategy, phase, retry] = process.argv;
const origin = Date.UTC(2025, 0, 1);
const restart = phase === "recover";
Date.now = () => origin + (restart ? 10_000 : 0);

let writes = 0;
const ingestion = Ingestion({
	flushInterval: 60_000,
	store: {
		async get() {
			return existsSync("checkpoint")
				? readFileSync("checkpoint", "utf8")
				: null;
		},
		async set(_key, value) {
			writes++;
			writeFileSync("next", value);
			if (writes === 2 && phase === "before-save") process.exit(42);
			if (writes === 3 && phase === "during-cleanup") process.exit(42);
			renameSync("next", "checkpoint");
			return "OK";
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
