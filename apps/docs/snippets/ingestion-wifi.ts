import { CounterStrategy, DeltaStrategy, Ingestion } from "@senlys/ingestion";
import { subscribe } from "@senlys/ingestion/mqtt";
import mqtt from "mqtt";

import { billing } from "./billing";
import { redis } from "./db";

const ingestion = Ingestion({
	billing,
	store: {
		get: (key) => redis.get(key),
		set: (key, value) => redis.set(key, value),
	},
});

const broker = mqtt.connect(process.env.MQTT_URL!, {
	clientId: "senly-wifi",
	clean: false,
});

const liveBytes = ingestion
	.strategy(new CounterStrategy({ property: "bytes", wrap: 2 ** 32 }))
	.ingest("wifi.bytes");

await subscribe(broker, {
	topic: "hotspots/{hotspot}/sessions/{session}/counters",
	pipeline: liveBytes,
	customer: "user",
	device: (message) => `${message.params.hotspot}/${message.params.session}`,
	value: "octets",
});

const closedSessions = ingestion
	.strategy(new DeltaStrategy({ property: "bytes" }))
	.ingest("wifi.session");

await subscribe(broker, {
	topic: "hotspots/{hotspot}/sessions/{session}/closed",
	pipeline: closedSessions,
	customer: "user",
	device: (message) => message.params.hotspot,
	value: "bytes",
	at: "ended_at",
	id: (message) => message.params.session,
});
