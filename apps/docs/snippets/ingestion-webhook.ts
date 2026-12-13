import { CounterStrategy, Ingestion } from "@senlys/ingestion";

import { billing } from "./billing";
import { redis } from "./db";

const ingestion = Ingestion({
	billing,
	store: {
		get: (key) => redis.get(key),
		set: (key, value) => redis.set(key, value),
	},
});

const water = ingestion
	.strategy(new CounterStrategy({ property: "liters" }))
	.ingest("water.liters");

export async function recordWaterReading(
	account: string,
	meter: string,
	liters: number,
	readAt: Date,
) {
	await water
		.client({ externalCustomerId: account, device: meter })
		.record(liters, { at: readAt });
}
