import { CounterStrategy, DeltaStrategy } from "@senlys/ingestion";
import { subscribe } from "@senlys/ingestion/mqtt";
import mqtt from "mqtt";

import { closeIngestion, ingestion } from "./ingestion";

const broker = mqtt.connect(process.env.MQTT_URL!, {
	clientId: "senly-wifi",
	clean: false,
});

const liveBytes = ingestion
	.strategy(new CounterStrategy({ property: "bytes", wrap: 2 ** 32 }))
	.ingest("wifi.bytes");

const counters = subscribe(broker, {
	topic: "hotspots/{hotspot}/sessions/{session}/counters",
	pipeline: liveBytes,
	customer: "user",
	device: (message) => `${message.params.hotspot}/${message.params.session}`,
	value: "octets",
	at: "read_at",
});

const closedSessions = ingestion
	.strategy(new DeltaStrategy({ property: "bytes" }))
	.ingest("wifi.session");

const summaries = subscribe(broker, {
	topic: "hotspots/{hotspot}/sessions/{session}/closed",
	pipeline: closedSessions,
	customer: "user",
	device: (message) => message.params.hotspot,
	value: "bytes",
	at: "ended_at",
	id: (message) => message.params.session,
});

const subscriptions = await Promise.all([counters, summaries]);

process.once("SIGTERM", async () => {
	await Promise.all(subscriptions.map((subscription) => subscription.close()));
	await broker.endAsync();
	await closeIngestion();
});
