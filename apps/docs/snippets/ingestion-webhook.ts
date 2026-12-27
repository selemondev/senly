import { CounterStrategy } from "@senlys/ingestion";

import { ingestion } from "./ingestion";

const water = ingestion
	.strategy(new CounterStrategy({ property: "liters", interval: 0 }))
	.ingest("water.liters");

export async function recordWaterReading(
	account: string,
	meter: string,
	liters: number,
	readAt: Date,
) {
	return water
		.client({ externalCustomerId: account, device: meter })
		.record(liters, { at: readAt });
}
