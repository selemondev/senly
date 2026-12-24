import { CounterStrategy } from "@senlys/ingestion";
import { subscribe } from "@senlys/ingestion/mqtt";
import mqtt from "mqtt";

import { closeIngestion, ingestion } from "./ingestion";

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

process.once("SIGTERM", async () => {
	await subscription.close();
	await broker.endAsync();
	await closeIngestion();
});
