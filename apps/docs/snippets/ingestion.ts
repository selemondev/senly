import { shared } from "@senlys/core";
import { CounterStrategy, Ingestion } from "@senlys/ingestion";
import { subscribe } from "@senlys/ingestion/mqtt";
import mqtt from "mqtt";

import { billing } from "./billing";
import { redis } from "./db";

await billing.meters.create({
	name: "Solar energy",
	slug: "solar-energy",
	event_name: "solar.energy",
	aggregation: shared.UsageAggregation.SUM,
	aggregation_property: "wh",
});

const ingestion = Ingestion({
	billing,
	store: {
		get: (key) => redis.get(key),
		set: (key, value) => redis.set(key, value),
	},
});

const solar = ingestion
	.strategy(new CounterStrategy({ property: "wh", scale: 1000 }))
	.ingest("solar.energy");

const broker = mqtt.connect(process.env.MQTT_URL!, {
	clientId: "senly-ingestion",
	clean: false,
});

const subscription = await subscribe(broker, {
	topic: "sites/{customer}/meters/{device}/energy",
	pipeline: solar,
	value: "kwh",
	at: "read_at",
});

process.on("SIGTERM", async () => {
	await subscription.close();
	await ingestion.close();
	await broker.endAsync();
});
