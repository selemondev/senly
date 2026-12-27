import { DatabaseSync } from "node:sqlite";

import { expect, test } from "vitest";

import { encodeCheckpoint } from "../src/checkpoint";
import {
	CounterStrategy,
	GaugeStrategy,
	DeltaStrategy,
	redisStore,
	type StoredCheckpoint,
	Ingestion,
	type IngestionStore,
	type LeasedIngestionStore,
	memoryStore,
	type MeterEventSink,
} from "../src/index";
import { fakeBilling } from "./fake-billing";
import { checkpointStore } from "./fixtures/checkpoint-store";
import { checkStore } from "./fixtures/store-contract";

function open(
	store: IngestionStore | LeasedIngestionStore,
	billing: MeterEventSink,
	interval = 0,
) {
	const errors: string[] = [];
	const ingestion = Ingestion({
		store,
		billing,
		flushInterval: 60_000,
		onError: (error) => errors.push(error.code),
	});
	const pipeline = ingestion
		.strategy(new CounterStrategy({ property: "units", interval }))
		.ingest("usage");
	const client = pipeline.client({ externalCustomerId: "site" });
	return { ingestion, client, errors, pipeline };
}

test("only one writer creates a missing checkpoint and the conflict stays local to that series", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const writers = [open(store, fake.billing), open(store, fake.billing)];
	await Promise.all(writers.map(({ ingestion }) => ingestion.flush()));
	await Promise.all(writers.map(({ client }) => client.record(100, { at: 0 })));
	const stale = writers.find(({ errors }) =>
		errors.includes("CHECKPOINT_CONFLICT"),
	);
	if (!stale) throw new Error("Both writers claimed the same checkpoint");
	await Promise.all(writers.map(({ client }) => client.record(110, { at: 1 })));
	const other = stale.pipeline.client({ externalCustomerId: "other" });
	await other.record(10, { at: 0 });
	await other.record(12, { at: 1 });
	await Promise.all(writers.map(({ ingestion }) => ingestion.close()));
	expect(stale.errors).toEqual(["CHECKPOINT_CONFLICT", "CHECKPOINT_CONFLICT"]);
	expect(fake.total("units")).toBe(12);
});

test("late billing acknowledgment cannot delete a successor's pending events", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const sent = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<void>();
	const first = open(store, {
		meterEvents: {
			async batch(input) {
				const result = await fake.billing.meterEvents.batch(input);
				sent.resolve();
				await reply.promise;
				return result;
			},
		},
	});
	await first.client.record(100, { at: 0 });
	await first.client.record(110, { at: 1 });
	const closing = first.ingestion.close();
	await sent.promise;
	const unavailable = fakeBilling();
	unavailable.fail({ status: 503, when: () => true });
	const second = open(store, unavailable.billing);
	await second.client.record(120, { at: 2 });
	await second.ingestion.close();
	reply.resolve();
	await closing;
	expect(first.errors).toEqual(["CHECKPOINT_CONFLICT"]);
	const restart = open(store, fake.billing);
	await restart.client.record(125, { at: 3 });
	await restart.ingestion.close();
	expect(restart.errors).toEqual([]);
	expect(fake.total("units")).toBe(25);
	expect(fake.calls.flat().map((event) => event.properties.units)).toEqual([
		10, 10, 10, 5,
	]);
});

test("a writer that loses its checkpoint stops retrying queued events", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const first = open(store, fake.billing);
	await first.client.record(100, { at: 0 });
	await first.client.record(110, { at: 1 });
	fake.fail({ status: 503, when: () => true });
	await first.ingestion.flush();
	fake.heal();
	const second = open(store, fake.billing);
	await second.client.record(120, { at: 2 });
	await second.ingestion.close();
	expect(await first.client.record(130, { at: 3 })).toEqual({
		status: "conflict",
	});
	await first.ingestion.close();
	expect(first.errors).toEqual(["SEND_FAILED", "CHECKPOINT_CONFLICT"]);
	expect(first.ingestion.stats().pendingEvents).toBe(0);
	expect(fake.calls).toHaveLength(2);
	expect(fake.total("units")).toBe(20);
});

test.each(["exception", "retry"])(
	"a lost write reply followed by %s preserves the original billing key",
	async (mode) => {
		const store = memoryStore();
		const fake = fakeBilling();
		let lost = false;
		const writer = open(
			{
				get: store.get,
				async compareAndSwap(key, expected, next, expectedValue) {
					const saved = await store.compareAndSwap(
						key,
						expected,
						next,
						expectedValue,
					);
					if (saved && expected !== null && !lost) {
						lost = true;
						if (mode === "exception") throw new Error("reply lost");
						return store.compareAndSwap(key, expected, next, expectedValue);
					}
					return saved;
				},
			},
			fake.billing,
		);
		await writer.client.record(100, { at: 0 });
		await writer.client.record(110, { at: 1 });
		await writer.client.record(125, { at: 2 });
		await writer.ingestion.close();
		expect(writer.errors).toEqual(mode === "retry" ? [] : ["STORE_FAILED"]);
		expect(fake.events().map((event) => event.properties.units)).toEqual([
			10, 15,
		]);
	},
);

test("a stale recovery cannot send events already replayed by another writer", async () => {
	const store = memoryStore();
	const unavailable = fakeBilling();
	unavailable.fail({ status: 503, when: () => true });
	const seed = open(store, unavailable.billing);
	await seed.client.record(90, { at: 0 });
	await seed.client.record(100.5, { at: 1 });
	await seed.ingestion.close();
	const fake = fakeBilling();
	let snapshot: StoredCheckpoint | null = null;
	const active = open(
		{
			...store,
			async get(key) {
				snapshot = await store.get(key);
				return snapshot;
			},
		},
		fake.billing,
	);
	await active.client.record(101, { at: 2 });
	await active.ingestion.close();
	const stale = open({ ...store, get: async () => snapshot }, fake.billing);
	await stale.ingestion.close();
	expect(stale.errors).toEqual(["CHECKPOINT_CONFLICT"]);
	expect(stale.ingestion.stats().pendingEvents).toBe(0);
	expect(fake.calls).toHaveLength(1);
	expect(fake.total("units")).toBe(11);
});

test("a writer with an uncertain save cannot take over a newer checkpoint", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const stale = open(
		{
			get: store.get,
			async compareAndSwap(key, expected, next, expectedValue) {
				const saved = await store.compareAndSwap(
					key,
					expected,
					next,
					expectedValue,
				);
				if (expected !== null && saved) throw new Error("reply lost");
				return saved;
			},
		},
		fake.billing,
	);
	await stale.client.record(100, { at: 0 });
	await stale.client.record(110, { at: 1 });
	const active = open(store, fake.billing);
	await active.client.record(120, { at: 2 });
	await stale.client.record(125, { at: 3 });
	await stale.ingestion.close();
	expect(stale.errors).toEqual(["STORE_FAILED", "CHECKPOINT_CONFLICT"]);
	expect(stale.ingestion.stats().pendingEvents).toBe(0);
	expect(fake.calls).toHaveLength(0);
	await active.client.record(125, { at: 3 });
	await active.ingestion.close();
	expect(active.errors).toEqual([]);
	expect(fake.total("units")).toBe(25);
});

test("a gauge spike survives a failed write while restoring pending usage", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	let up = true;
	const run = () => {
		const errors: string[] = [];
		const ingestion = Ingestion({
			billing: fake.billing,
			onError: (e) => errors.push(e.code),
			store: {
				get: store.get,
				async compareAndSwap(...args) {
					if (!up) throw new Error("offline");
					return store.compareAndSwap(...args);
				},
			},
		});
		const client = ingestion
			.strategy(
				new GaugeStrategy({ property: "units", per: "second", interval: 0 }),
			)
			.ingest("power")
			.client({ externalCustomerId: "site" });
		return { ingestion, client, errors };
	};
	const first = run();
	fake.fail({ status: 503, when: () => true });
	await first.client.record(100, { at: 0 });
	await first.client.record(110, { at: 1000 });
	await first.ingestion.close();
	fake.heal();
	const next = run();
	up = false;
	expect(await next.client.record(200, { at: 2000 })).toEqual({
		status: "buffered",
		reason: "STORE_FAILED",
	});
	expect(fake.calls).toHaveLength(1);
	up = true;
	await next.client.record(110, { at: 3000 });
	await next.ingestion.close();
	expect(next.errors).toEqual(["STORE_FAILED"]);
	expect(fake.total("units")).toBe(415);
	expect(fake.calls[1]?.[0]).toEqual(fake.calls[0]?.[0]);
	expect(next.ingestion.stats().pendingEvents).toBe(0);
});

test("only a committed durable checkpoint permits source acknowledgment", async () => {
	const db = new DatabaseSync(":memory:");
	try {
		const fake = fakeBilling();
		const persistent = checkpointStore(db);
		const writer = open(persistent, fake.billing);
		expect(await writer.client.record(10, { at: 10 })).toEqual({
			status: "persisted",
		});
		expect(await writer.client.record(12, { at: 11 })).toEqual({
			status: "persisted",
		});
		expect(fake.calls).toHaveLength(0);
		expect(await writer.client.record(11, { at: 10 })).toEqual({
			status: "rejected",
			reason: "OUT_OF_ORDER",
		});
		expect(await writer.client.record(9, { at: 12 })).toEqual({
			status: "rejected",
			reason: "COUNTER_DECREASED",
		});
		expect(await writer.client.record(-1)).toEqual({
			status: "rejected",
			reason: "INVALID_READING",
		});
		const delta = writer.ingestion
			.strategy(new DeltaStrategy({ property: "units" }))
			.ingest("delta")
			.client({ externalCustomerId: "site" });
		expect(await delta.record(3)).toEqual({
			status: "buffered",
			reason: "MEMORY",
		});
		await writer.ingestion.close();
		const batched = open(persistent, fake.billing, 60_000);
		expect(await batched.client.record(14, { at: 13 })).toEqual({
			status: "buffered",
			reason: "INTERVAL",
		});
		await batched.ingestion.close();
		const transient = open(memoryStore(), fake.billing);
		expect(await transient.client.record(10)).toEqual({
			status: "buffered",
			reason: "MEMORY",
		});
		await transient.ingestion.close();
		expect(fake.total("units")).toBe(7);
	} finally {
		db.close();
	}
});

test("a conflict releases queued slots behind an unrelated failed request", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const first = open(store, fake.billing);
	const other = first.pipeline.client({ externalCustomerId: "other" });
	await other.record(0, { at: 0 });
	await other.record(3, { at: 1 });
	await first.client.record(10, { at: 0 });
	await first.client.record(20, { at: 1 });
	fake.fail({ status: 503, when: () => true });
	await first.ingestion.flush();
	expect(first.ingestion.stats().pendingEvents).toBe(2);
	fake.heal();
	const active = open(store, fake.billing);
	await active.client.record(30, { at: 2 });
	await active.ingestion.close();
	expect(await first.client.record(40, { at: 3 })).toEqual({
		status: "conflict",
	});
	expect(first.ingestion.stats().pendingEvents).toBe(1);
	await first.ingestion.close();
	expect(fake.total("units")).toBe(23);
});

const epoch = "12345678-1234-4000-8000-123456789abc";
const pending = { key: epoch + ":1", value: 10, at: 1 };
const valid = {
	version: 2,
	epoch,
	settings: JSON.stringify({ property: "units", scale: 1, onDecrease: "skip" }),
	seq: 1,
	carry: 0,
	last: { value: 100, at: 1 },
	pending: [pending],
};

test.each([
	["unsupported schema", { version: 3 }],
	["missing settings", { settings: undefined }],
	["negative register", { last: { value: -100, at: 1 } }],
	["invalid time", { last: { value: 100, at: -1e20 } }],
	["too much carry", { carry: 5 }],
	["negative debt", { carry: -10 }],
	["unsafe sequence", { seq: 2 ** 53 }],
	["fractional sequence", { seq: 1.5 }],
	["future event key", { seq: 0 }],
	["duplicate event key", { pending: [pending, pending] }],
	["foreign event key", { pending: [{ ...pending, key: "other:1" }] }],
	["impossible timestamp", { pending: [{ ...pending, at: 2 }] }],
	["negative event", { pending: [{ ...pending, value: -1 }] }],
	["fractional event", { pending: [{ ...pending, value: 0.5 }] }],
	["oversized event", { pending: [{ ...pending, value: 2147483648 }] }],
] as const)(
	"refuses a checkpoint with %s before writing or billing",
	async (_label, patch) => {
		const fake = fakeBilling();
		const snapshot = (key: string) =>
			encodeCheckpoint(
				key,
				crypto.randomUUID(),
				JSON.stringify({ ...valid, ...patch }),
			);
		let writes = 0;
		const writer = open(
			{
				get: async (key) => snapshot(key),
				compareAndSwap: async () => {
					writes++;
					return true;
				},
			},
			fake.billing,
		);
		expect(await writer.client.record(110, { at: 2 })).toEqual({
			status: "rejected",
			reason: "INVALID_CHECKPOINT",
		});
		await writer.ingestion.close();
		expect(writes).toBe(0);
		expect(fake.calls).toHaveLength(0);
		expect(writer.ingestion.stats().pendingEvents).toBe(0);
	},
);

test("memory and SQLite accept one successor and only exact retries", async () => {
	const db = new DatabaseSync(":memory:");
	try {
		await checkStore(memoryStore());
		await checkStore(checkpointStore(db));
	} finally {
		db.close();
	}
});

test("confirming a lost reply cannot release a newer reading that failed to save", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	let lostRevision: string | undefined;
	let offline = true;
	const writer = open(
		{
			get: store.get,
			async compareAndSwap(key, expected, next, expectedValue) {
				if (offline && expected !== null && expected === lostRevision)
					throw new Error("write failed");
				const saved = await store.compareAndSwap(
					key,
					expected,
					next,
					expectedValue,
				);
				if (expected !== null && lostRevision === undefined) {
					lostRevision = next.revision;
					throw new Error("reply lost");
				}
				return saved;
			},
		},
		fake.billing,
	);
	await writer.client.record(10, { at: 0 });
	await writer.client.record(20, { at: 1 });
	expect(await writer.client.record(25, { at: 2 })).toEqual({
		status: "buffered",
		reason: "STORE_FAILED",
	});
	await writer.ingestion.flush();
	expect(fake.calls).toHaveLength(0);
	offline = false;
	await writer.ingestion.close();
	expect(fake.total("units")).toBe(15);
});

test("a conflict during delivery discards the failed retry and keeps the rest of the batch", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	const entered = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<void>();
	let paused = true;
	const first = open(store, {
		meterEvents: {
			async batch(input) {
				if (paused) {
					paused = false;
					entered.resolve();
					await reply.promise;
					throw new Error("lost connection");
				}
				return fake.billing.meterEvents.batch(input);
			},
		},
	});
	const other = first.pipeline.client({ externalCustomerId: "other" });
	await first.client.record(0, { at: 0 });
	await first.client.record(10, { at: 1 });
	await other.record(0, { at: 0 });
	await other.record(7, { at: 1 });
	const flushing = first.ingestion.flush();
	await entered.promise;
	const successor = open(store, fake.billing);
	await successor.ingestion.close();
	expect(await first.client.record(15, { at: 2 })).toEqual({
		status: "conflict",
	});
	reply.resolve();
	await flushing;
	expect(first.ingestion.stats().pendingEvents).toBe(1);
	await first.ingestion.close();
	expect(fake.calls.flat().map((e) => e.properties.units)).toEqual([10, 7]);
	expect(fake.total("units")).toBe(17);
});

test.each(["counter", "gauge"])(
	"a restart cannot reinterpret the saved %s baseline with a different billing policy",
	async (kind) => {
		const store = memoryStore();
		const fake = fakeBilling();
		const run = async (changed: boolean, value: number, at: number) => {
			const ingestion = Ingestion({
				store,
				billing: fake.billing,
				onError: () => {},
			});
			const strategy =
				kind === "counter"
					? new CounterStrategy({
							property: "units",
							onDecrease: changed ? "reset" : "skip",
						})
					: new GaugeStrategy({
							property: "units",
							per: "second",
							maxGap: changed ? 5000 : 1000,
						});
			const client = ingestion
				.strategy(strategy)
				.ingest("meter")
				.client({ externalCustomerId: "site" });
			const result = await client.record(value, { at });
			await ingestion.close();
			return result;
		};
		await run(false, 10, 0);
		expect(await run(true, kind === "counter" ? 5 : 10, 2000)).toEqual({
			status: "rejected",
			reason: "INVALID_CHECKPOINT",
		});
		expect(fake.calls).toHaveLength(0);
		await run(false, 12, 1000);
		expect(fake.total("units")).toBe(kind === "counter" ? 2 : 11);
	},
);

test.each(["missing value", "missing revision", "wrong type", "offline"])(
	"Redis %s produces an actionable reading result",
	async (mode) => {
		const fake = fakeBilling();
		const store = redisStore(
			{
				async eval() {
					if (mode === "missing value") return [crypto.randomUUID(), null];
					if (mode === "missing revision") return [null, "{}"];
					throw new Error(
						mode === "wrong type"
							? "WRONGTYPE Operation against a key holding the wrong kind of value"
							: "ECONNRESET",
					);
				},
			},
			{ storeId: crypto.randomUUID() },
		);
		const writer = open(store, fake.billing);
		expect(await writer.client.record(4, { at: 0 })).toEqual(
			mode === "offline"
				? { status: "retry", reason: "STORE_FAILED" }
				: { status: "rejected", reason: "INVALID_CHECKPOINT" },
		);
		await writer.ingestion.close();
		expect(fake.calls).toHaveLength(0);
	},
);

test("an invalid Redis key during a save stops the writer and frees pending capacity", async () => {
	let invalid = false;
	let claimed = false;
	const store = redisStore(
		{
			async eval() {
				if (invalid)
					throw new Error(
						"WRONGTYPE Operation against a key holding the wrong kind of value",
					);
				if (!claimed) {
					claimed = true;
					return [];
				}
				return 1;
			},
		},
		{ storeId: crypto.randomUUID() },
	);
	const fake = fakeBilling();
	const writer = open(store, fake.billing);
	await writer.client.record(10, { at: 0 });
	await writer.client.record(12, { at: 1 });
	invalid = true;
	expect(await writer.client.record(18, { at: 2 })).toEqual({
		status: "rejected",
		reason: "INVALID_CHECKPOINT",
	});
	await writer.ingestion.close();
	expect(writer.ingestion.stats().pendingEvents).toBe(0);
	expect(fake.calls).toHaveLength(0);
});

test("a missing durable checkpoint cannot establish a second baseline", async () => {
	const db = new DatabaseSync(":memory:");
	try {
		const store = checkpointStore(db);
		const fake = fakeBilling();
		const first = open(store, fake.billing);
		await first.client.record(100, { at: 0 });
		await first.client.record(110, { at: 1 });
		await first.ingestion.close();
		db.exec("DELETE FROM checkpoints");
		for (const adapter of [store, { ...store, confirmNew: undefined }]) {
			const next = open(adapter, fake.billing);
			expect(await next.client.record(100, { at: 0 })).toEqual({
				status: "rejected",
				reason: "INVALID_CHECKPOINT",
			});
			await next.ingestion.close();
		}
		expect(fake.total("units")).toBe(10);
	} finally {
		db.close();
	}
});

test("a valid-looking edit before load or a copy to another customer fails verification", async () => {
	const fake = fakeBilling();
	const store = memoryStore();
	const first = open(store, fake.billing);
	await first.client.record(100, { at: 0 });
	await first.ingestion.close();
	const next = open(
		{
			...store,
			async get(key) {
				const entry = await store.get(key.replace("other", "site"));
				if (!entry || key.includes("other")) return entry;
				return { ...entry, value: entry.value.replace("100", "50") };
			},
		},
		fake.billing,
	);
	for (const client of [
		next.client,
		next.pipeline.client({ externalCustomerId: "other" }),
	]) {
		expect(await client.record(110, { at: 1 })).toEqual({
			status: "rejected",
			reason: "INVALID_CHECKPOINT",
		});
	}
	await next.ingestion.close();
	expect(fake.calls).toHaveLength(0);
});

test("shutdown refuses late readings and new series while it finishes a send", async () => {
	const started = Promise.withResolvers<void>();
	const ack = Promise.withResolvers<object>();
	const first = open(memoryStore(), {
		meterEvents: {
			async batch() {
				started.resolve();
				return ack.promise;
			},
		},
	});
	await first.client.record(10, { at: 0 });
	await first.client.record(20, { at: 1 });
	const closing = first.ingestion.close();
	await started.promise;
	expect(await first.client.record(30, { at: 2 })).toEqual({
		status: "rejected",
		reason: "CLOSED",
	});
	expect(() => first.pipeline.client({ externalCustomerId: "late" })).toThrow();
	ack.resolve({});
	await closing;
	expect(first.ingestion.stats().pendingEvents).toBe(0);
});

test("a billing key mismatch preserves pending events and isolates the series", async () => {
	const store = memoryStore();
	const fake = fakeBilling();
	fake.fail({ status: 422, when: (e) => e.external_customer_id === "site" });
	const writer = open(store, fake.billing);
	for (const id of ["site", "other"]) {
		const c = writer.pipeline.client({ externalCustomerId: id });
		for (const [at, value] of [0, 10, 20].entries())
			await c.record(value, { at });
	}
	await writer.ingestion.flush();
	expect(await writer.client.record(30, { at: 3 })).toEqual({
		status: "rejected",
		reason: "INVALID_CHECKPOINT",
	});
	await writer.ingestion.close();
	expect(fake.total("units")).toBe(20);
	fake.heal();
	await open(store, fake.billing).ingestion.close();
	expect(fake.total("units")).toBe(40);
});
