import { type AddressInfo, createServer, type Server } from "node:net";

import { Aedes } from "aedes";
import mqtt, { type MqttClient } from "mqtt";
import { afterAll, beforeAll, expect, test } from "vitest";

import {
	CounterStrategy,
	DeltaStrategy,
	Ingestion,
	type IngestionError,
} from "../src/index";
import { type MqttClientLike, mqttContentId, subscribe } from "../src/mqtt";
import { fakeBilling } from "./fake-billing";

let broker: Aedes;
let server: Server;
let url: string;

beforeAll(async () => {
	broker = await Aedes.createBroker();
	server = createServer(broker.handle);
	const listening = Promise.withResolvers<void>();
	server.listen(0, () => listening.resolve());
	await listening.promise;
	// SAFETY: a TCP server listening on a port reports an AddressInfo.
	const { port } = server.address() as AddressInfo;
	url = `mqtt://127.0.0.1:${port}`;
});

afterAll(async () => {
	const serverClosed = Promise.withResolvers<void>();
	server.close(() => serverClosed.resolve());
	await serverClosed.promise;
	const brokerClosed = Promise.withResolvers<void>();
	broker.close(() => brokerClosed.resolve());
	await brokerClosed.promise;
});

const connect = () => mqtt.connectAsync(url, { reconnectPeriod: 0 });

const waitFor = async (done: () => boolean) => {
	for (let attempt = 0; attempt < 200 && !done(); attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
};

const publish = async (device: MqttClient, topic: string, payload: string) => {
	await device.publishAsync(topic, payload, { qos: 1 });
};

test("bills energy register readings from MQTT topics per customer and device", async () => {
	const fake = fakeBilling();
	const errors: IngestionError[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => errors.push(error),
	});
	const energy = ingestion
		.strategy(new CounterStrategy({ property: "wh", scale: 1000, interval: 0 }))
		.ingest("solar.energy");
	const bridge = mqtt.connect(url, { reconnectPeriod: 0 });
	const subscription = await subscribe(bridge, {
		topic: "sites/{customer}/meters/{device}/energy",
		pipeline: energy,
		value: "kwh",
		at: "ts",
	});
	const meter = await connect();
	const T0 = Date.UTC(2026, 11, 1);
	await publish(
		meter,
		"sites/site_42/meters/inv-7/energy",
		JSON.stringify({ kwh: 10.5, ts: T0 }),
	);
	await publish(
		meter,
		"sites/site_42/meters/inv-7/energy",
		JSON.stringify({ kwh: 10.75, ts: T0 + 60_000 }),
	);
	await publish(
		meter,
		"sites/site_7/meters/inv-1/energy",
		JSON.stringify({ kwh: 3, ts: T0 }),
	);
	await publish(
		meter,
		"sites/site_7/meters/inv-1/energy",
		JSON.stringify({ kwh: 3.002, ts: T0 + 60_000 }),
	);
	await publish(meter, "sites/site_7/meters/inv-1/energy", "not json");
	await publish(meter, "sites/site_7/status", "1");

	await waitFor(() => errors.length > 0);
	await subscription.close();
	await ingestion.close();
	await Promise.all([bridge.endAsync(), meter.endAsync()]);

	expect(
		fake
			.events()
			.map((event) => [
				event.external_customer_id,
				event.properties.device,
				event.properties.wh,
			]),
	).toEqual([
		["site_42", "inv-7", 250],
		["site_7", "inv-1", 2],
	]);
	expect(errors.map((error) => error.code)).toEqual(["INVALID_MESSAGE"]);
});

test("a Wi-Fi session record redelivered by the broker is billed once", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const sessions = ingestion
		.strategy(new DeltaStrategy({ property: "bytes" }))
		.ingest("wifi.bytes");
	const bridge = await connect();
	const subscription = await subscribe(bridge, {
		topic: "hotspots/+/sessions/#",
		pipeline: sessions,
		customer: "user",
		id: "session",
		at: "ended_at",
		value: "bytes",
	});
	const router = await connect();
	const record = JSON.stringify({
		user: "guest_3",
		bytes: 52_428_800,
		session: "s-1",
		ended_at: Date.now(),
	});
	await publish(router, "hotspots/cafe-9/sessions/ap-2", record);
	await publish(router, "hotspots/cafe-9/sessions/ap-2", record);

	await waitFor(() => fake.calls.flat().length >= 2);
	expect(fake.calls.flat()).toHaveLength(2);
	await subscription.close();
	await ingestion.close();
	await Promise.all([bridge.endAsync(), router.endAsync()]);

	expect(fake.events()).toHaveLength(1);
	expect(fake.events()[0]).toMatchObject({
		external_customer_id: "guest_3",
		properties: { bytes: 52_428_800, device: "hotspots/cafe-9/sessions/ap-2" },
	});
});

function testBroker() {
	let deliver: ((topic: string, payload: Uint8Array) => void) | undefined;
	const subscribed: string[] = [];
	const client: MqttClientLike = {
		subscribeAsync: async (topic) => {
			subscribed.push(topic);
			return undefined;
		},
		unsubscribeAsync: async () => undefined,
		on: (_event, listener) => {
			deliver = listener;
			return client;
		},
		removeListener: () => client,
	};
	return {
		client,
		subscribed,
		send(payload: string) {
			deliver?.("hotspots/pump-1/pulses", new TextEncoder().encode(payload));
		},
	};
}

test("a $share filter subscribes with its group and matches the topics the broker delivers", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const { client, subscribed, send } = testBroker();
	const subscription = await subscribe(client, {
		topic: "$share/billing/hotspots/{device}/pulses",
		pipeline: ingestion
			.strategy(new DeltaStrategy({ property: "liters" }))
			.ingest("water.liters"),
		customer: () => "farm_3",
	});
	send("1");
	send("1");
	await subscription.close();
	await ingestion.close();

	expect(subscribed).toEqual(["$share/billing/hotspots/+/pulses"]);
	expect(fake.total("liters")).toBe(2);
});

test("delta IDs survive a restart and distinct late readings still count", async () => {
	const fake = fakeBilling();
	const errors: IngestionError[] = [];
	const now = Date.now();
	const later = JSON.stringify({ sequence: 2, at: now, liters: 1 });
	const earlier = JSON.stringify({ sequence: 1, at: now - 1000, liters: 1 });
	for (const messages of [[later], [later, earlier]]) {
		const { client, send } = testBroker();
		const ingestion = Ingestion({
			billing: fake.billing,
			onError: (error) => errors.push(error),
		});
		const subscription = await subscribe(client, {
			topic: "hotspots/{customer}/pulses",
			pipeline: ingestion
				.strategy(new DeltaStrategy({ property: "liters" }))
				.ingest("water.liters"),
			value: "liters",
			at: "at",
			id: "sequence",
		});
		messages.forEach(send);
		await subscription.close();
		await ingestion.close();
	}
	expect(errors).toEqual([]);
	expect(fake.calls.flat()).toHaveLength(3);
	expect(fake.total("liters")).toBe(2);
});

test("content identity is opt-in for byte-identical deliveries", async () => {
	const fake = fakeBilling();
	const { client, send } = testBroker();
	const ingestion = Ingestion({ billing: fake.billing });
	const subscription = await subscribe(client, {
		topic: "hotspots/{customer}/pulses",
		pipeline: ingestion
			.strategy(new DeltaStrategy({ property: "liters" }))
			.ingest("water.liters"),
		id: mqttContentId,
		at: "at",
		value: "liters",
	});
	const payload = JSON.stringify({ at: Date.now(), liters: 1 });
	send(payload);
	send(payload);
	await subscription.close();
	await ingestion.close();
	expect(fake.calls.flat()).toHaveLength(2);
	expect(fake.total("liters")).toBe(1);
});

test("bounds messages waiting on customer lookup and drains accepted messages in order", async () => {
	const fake = fakeBilling();
	const { client, send } = testBroker();
	const lookup = Promise.withResolvers<string>();
	const errors: IngestionError[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => errors.push(error),
	});
	const subscription = await subscribe(client, {
		topic: "hotspots/{device}/pulses",
		pipeline: ingestion
			.strategy(new DeltaStrategy({ property: "liters" }))
			.ingest("water.liters"),
		customer: () => lookup.promise,
		maxPending: 2,
	});
	send("1");
	send("2");
	send("3");
	expect(subscription.stats()).toEqual({
		limit: 2,
		pending: 2,
		saturated: true,
		rejected: 1,
	});
	expect(errors.map((error) => error.code)).toEqual(["QUEUE_FULL"]);
	lookup.resolve("farm");
	await subscription.close();
	await ingestion.close();
	expect(subscription.stats().pending).toBe(0);
	expect(fake.events().map((event) => event.properties.liters)).toEqual([1, 2]);
});

test("busy MQTT readings stay in order through a lease handoff", async () => {
	const fake = fakeBilling();
	let busy = true;
	const rejected: string[] = [];
	const { client, send } = testBroker();
	const store = {
		storeId: crypto.randomUUID(),
		durable: true,
		async acquire() {
			if (busy) return null;
			return {
				checkpoint: null,
				renewEveryMs: 10_000,
				renew: async () => true,
				release: async () => {},
				compareAndSwap: async () => true,
			};
		},
	};
	const ingestion = Ingestion({
		billing: fake.billing,
		store,
		onError: () => {},
	});
	const subscription = await subscribe(client, {
		topic: "hotspots/{customer}/pulses",
		pipeline: ingestion
			.strategy(new CounterStrategy({ property: "liters", interval: 0 }))
			.ingest("water.liters"),
		value: "value",
		at: "at",
		onUnprocessed: (_message, result) => {
			rejected.push(result.status);
		},
	});
	send('{"value":10,"at":1}');
	send('{"value":14,"at":2}');
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(subscription.stats().pending).toBe(2);
	busy = false;
	await waitFor(() => subscription.stats().pending === 0);
	await subscription.close();
	await ingestion.close();
	expect(fake.total("liters")).toBe(4);
	expect(fake.events()[0]?.timestamp.getTime()).toBe(2);
	expect(rejected).toEqual([]);
});

test("shutdown hands a busy MQTT topic back in order even if the lease becomes available", async () => {
	const { client, send } = testBroker();
	const first = Promise.withResolvers<void>();
	const refused: string[] = [];
	const intake = await subscribe(client, {
		topic: "hotspots/{customer}/pulses",
		pipeline: {
			eventName: "meter",
			report: () => {},
			client: () => ({
				async record() {
					if (refused.length) return { status: "persisted" };
					first.resolve();
					return { status: "retry", reason: "SERIES_BUSY" };
				},
			}),
		},
		onUnprocessed: (message) => {
			refused.push(new TextDecoder().decode(message.payload));
		},
	});
	send("1");
	send("2");
	await first.promise;
	await intake.close();
	expect(refused).toEqual(["1", "2"]);
	expect(intake.stats().pending).toBe(0);
});

test("a failed subscription returns busy readings before reporting the failure", async () => {
	const { client, send } = testBroker();
	const busy = Promise.withResolvers<void>();
	const returned: string[] = [];
	client.subscribeAsync = async () => {
		send("1");
		send("2");
		await busy.promise;
		throw new Error("Subscription refused");
	};

	await expect(
		subscribe(client, {
			topic: "hotspots/{customer}/pulses",
			pipeline: {
				eventName: "meter",
				report: () => {},
				client: () => ({
					async record() {
						busy.resolve();
						return { status: "retry", reason: "SERIES_BUSY" };
					},
				}),
			},
			onUnprocessed: (message, result) => {
				returned.push(`${message.json}:${result.status}`);
			},
		}),
	).rejects.toThrow("Subscription refused");
	expect(returned).toEqual(["1:retry", "2:retry"]);
});
