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

test("reusing a slot in the acknowledgment turn keeps the next checkpoint recoverable", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const sent = Promise.withResolvers<void>();
	const ack = Promise.withResolvers<object>();
	const recovery = memoryStore();
	let capture = false;
	const ingestion = Ingestion({
		billing: {
			meterEvents: {
				batch(input) {
					void fake.billing.meterEvents.batch(input);
					sent.resolve();
					return ack.promise;
				},
			},
		},
		maxPending: 1,
		store: {
			get: store.get,
			async compareAndSwap(key, expected, next, expectedValue) {
				const saved = await store.compareAndSwap(
					key,
					expected,
					next,
					expectedValue,
				);
				if (saved && capture) {
					capture = false;
					await recovery.compareAndSwap(key, null, next, undefined);
				}
				return saved;
			},
		},
	});
	const meter = new CounterStrategy({ property: "units", interval: 0 });
	const client = ingestion
		.strategy(meter)
		.ingest("meter")
		.client({ externalCustomerId: "site" });
	await client.record(0, { at: 0 });
	await client.record(10, { at: 1 });
	const flushing = ingestion.flush();
	await sent.promise;
	capture = true;
	ack.resolve({});
	expect((await client.record(20, { at: 2 })).status).toBe("buffered");
	await flushing;
	const restart = Ingestion({
		billing: fake.billing,
		maxPending: 1,
		store: recovery,
	});
	restart
		.strategy(meter)
		.ingest("meter")
		.client({ externalCustomerId: "site" });
	await restart.close();
	expect(fake.total("units")).toBe(20);
	expect(fake.calls).toHaveLength(2);
	await ingestion.close();
});

test.each(["flush", "close"] as const)(
	"a single %s restores all series when saved events exceed the queue limit",
	async (method) => {
		const store = memoryStore();
		const fake = fakeBilling();
		fake.fail({ status: 503, when: () => true });
		const run = (maxPending: number) => {
			const ingestion = Ingestion({
				store,
				billing: fake.billing,
				maxPending,
				onError: () => {},
			});
			const pipeline = ingestion
				.strategy(new CounterStrategy({ property: "units", interval: 0 }))
				.ingest("usage");
			const clients = ["a", "b"].map((externalCustomerId) =>
				pipeline.client({ externalCustomerId }),
			);
			return { ingestion, clients };
		};
		const first = run(10);
		for (const client of first.clients) {
			for (const [at, value] of [0, 1, 3, 6].entries())
				await client.record(value, { at });
		}
		await first.ingestion.close();
		fake.heal();
		const next = run(1);
		await next.ingestion[method]();
		expect(fake.total("units")).toBe(12);
		for (const id of ["a", "b"]) {
			expect(
				fake
					.events()
					.filter((e) => e.external_customer_id === id)
					.map((e) => e.properties.units),
			).toEqual([1, 2, 3]);
		}
		expect(fake.calls.slice(1).every((batch) => batch.length === 1)).toBe(true);
		expect(next.ingestion.stats().pendingEvents).toBe(0);
		if (method === "flush") await next.ingestion.close();
		const count = fake.calls.length;
		await run(1).ingestion.close();
		expect(fake.calls).toHaveLength(count);
	},
);

test("a terminal rejection after retry does not strand the next saved event", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const errors: string[] = [];
	const run = (maxPending: number) => {
		const ingestion = Ingestion({
			store,
			billing: fake.billing,
			maxPending,
			onError: (e) => errors.push(e.code),
		});
		const client = ingestion
			.strategy(new CounterStrategy({ property: "units", interval: 0 }))
			.ingest("usage")
			.client({ externalCustomerId: "site" });
		return { ingestion, client };
	};
	const first = run(2);
	fake.fail({ status: 503, when: () => true });
	for (const [at, value] of [0, 10, 30].entries())
		await first.client.record(value, { at });
	await first.ingestion.close();
	const next = run(1);
	expect(await next.client.record(40, { at: 3 })).toEqual({
		status: "retry",
		reason: "QUEUE_FULL",
	});
	await next.ingestion.flush();
	expect(next.ingestion.stats().pendingEvents).toBe(1);
	fake.heal();
	fake.fail({ status: 400, when: (e) => e.properties.units === 10 });
	await next.ingestion.close();
	expect(fake.total("units")).toBe(20);
	expect(errors).toContain("EVENT_REJECTED");
	expect(next.ingestion.stats().pendingEvents).toBe(0);
});
