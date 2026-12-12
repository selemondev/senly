import { expect, test } from "vitest";

import {
	CounterStrategy,
	DeltaStrategy,
	Ingestion,
	type IngestionError,
	memoryStore,
	type MeterEvent,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const event = (id: number): MeterEvent => ({
	event_name: "usage",
	external_customer_id: "customer",
	properties: { units: 1 },
	idempotency_key: String(id),
	timestamp: new Date(),
});

test("a prolonged outage holds the FIFO bound and recovers after a retry", async () => {
	const fake = fakeBilling();
	fake.fail({ status: 503, when: () => true });
	const ingestion = Ingestion({
		billing: fake.billing,
		maxPending: 3,
		onError: () => {},
		flushInterval: 60_000,
	});
	for (let i = 0; i < 3; i++) expect(ingestion.send(event(i))).toBe(true);
	await ingestion.flush();
	for (let i = 0; i < 1000; i++) ingestion.send(event(i + 3));
	expect(ingestion.stats()).toEqual({
		limit: 3,
		pendingEvents: 3,
		pendingReadings: 0,
		saturated: true,
		retryAttempt: 1,
		rejected: 1000,
		dropped: 0,
	});
	fake.heal();
	await ingestion.flush();
	expect(ingestion.stats()).toMatchObject({
		pendingEvents: 0,
		saturated: false,
		retryAttempt: 0,
	});
	expect(ingestion.send(event(4))).toBe(true);
	await ingestion.close();
	expect(fake.events().map((item) => item.idempotency_key)).toEqual([
		"0",
		"1",
		"2",
		"4",
	]);
});

test("refuses a split delta atomically and preserves fractional carry", async () => {
	const fake = fakeBilling();
	const errors: IngestionError[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		maxPending: 1,
		onError: (error) => errors.push(error),
	});
	const delta = ingestion
		.strategy(new DeltaStrategy({ property: "units" }))
		.ingest("usage")
		.client({ externalCustomerId: "customer" });
	await delta.record(0.75);
	await delta.record(2_147_483_647.5);
	expect(ingestion.stats().pendingEvents).toBe(0);
	await delta.record(0.25);
	await ingestion.close();
	expect(fake.total("units")).toBe(1);
	expect(errors.map((error) => error.code)).toEqual(["QUEUE_FULL"]);
});

test("limits concurrent readings during a stalled checkpoint and retries refused growth from the saved baseline", async () => {
	const store = memoryStore();
	const gate = Promise.withResolvers<void>();
	const fake = fakeBilling();
	const errors: IngestionError[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		maxPending: 2,
		store: {
			...store,
			async get(key) {
				await gate.promise;
				return store.get(key);
			},
		},
		onError: (error) => errors.push(error),
	});
	const counter = ingestion
		.strategy(new CounterStrategy({ property: "units", interval: 0 }))
		.ingest("usage")
		.client({ externalCustomerId: "customer" });
	const records = [0, 1, 2, 3].map((value) => counter.record(value));
	expect(ingestion.stats()).toMatchObject({ pendingReadings: 2, rejected: 2 });
	gate.resolve();
	await Promise.all(records);
	await counter.record(2);
	await counter.record(3);
	expect(ingestion.stats()).toMatchObject({ pendingEvents: 2, rejected: 3 });
	await ingestion.flush();
	await counter.record(3);
	await ingestion.close();
	expect(fake.total("units")).toBe(3);
	expect(errors.map((error) => error.code)).toEqual(
		Array(3).fill("QUEUE_FULL"),
	);
});

test("close reports every unsent event while retaining durable work for replay", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	fake.fail({ status: 503, when: () => true });
	const errors: IngestionError[] = [];
	const start = () => {
		const ingestion = Ingestion({
			billing: fake.billing,
			maxPending: 1,
			store,
			onError: (error) => errors.push(error),
		});
		const counter = ingestion
			.strategy(new CounterStrategy({ property: "units", interval: 0 }))
			.ingest("usage")
			.client({ externalCustomerId: "customer" });
		return { ingestion, counter };
	};
	const first = start();
	await first.counter.record(0);
	await first.counter.record(1);
	await first.ingestion.close();
	expect(first.ingestion.stats()).toMatchObject({
		pendingEvents: 0,
		dropped: 1,
	});
	expect(errors[0]?.events).toHaveLength(1);
	fake.heal();
	const next = start();
	await next.ingestion.close();
	expect(fake.total("units")).toBe(1);
});
