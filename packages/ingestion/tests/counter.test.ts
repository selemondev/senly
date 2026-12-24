import { describe, expect, test } from "vitest";

import {
	CounterStrategy,
	Ingestion,
	type IngestionError,
	type StoredCheckpoint,
	memoryStore,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const T0 = Date.UTC(2026, 11, 1);
const minutes = (count: number) => T0 + count * 60_000;

const setup = (options: ConstructorParameters<typeof CounterStrategy>[0]) => {
	const fake = fakeBilling();
	const errors: IngestionError[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => errors.push(error),
	});
	const solar = ingestion
		.strategy(new CounterStrategy(options))
		.ingest("solar.energy")
		.client({ externalCustomerId: "site_42", device: "inverter-7" });
	return { fake, errors, ingestion, solar };
};

describe("CounterStrategy", () => {
	test("shares one baseline for equivalent settings and refuses conflicting settings", async () => {
		const { fake, ingestion, solar } = setup({ property: "wh" });
		const client = (options: { property: string; scale?: number }) =>
			ingestion
				.strategy(new CounterStrategy(options))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "inverter-7" });
		await solar.record(100, { at: minutes(0) });
		expect(() => client({ property: "wh", scale: 1_000_000_000 })).toThrow(
			RangeError,
		);
		expect(() => client({ property: "bytes", scale: 1 })).toThrow(RangeError);
		await client({ property: "wh", scale: 1 }).record(101, { at: minutes(1) });
		const otherDevice = ingestion
			.strategy(new CounterStrategy({ property: "wh", scale: 1_000_000_000 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-8" });
		expect(() =>
			ingestion
				.strategy(new CounterStrategy({ property: "wh", scale: 1 }))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "inverter-8" }),
		).toThrow(RangeError);
		await otherDevice.record(1, { at: minutes(0) });
		await otherDevice.record(2, { at: minutes(1) });
		await ingestion.close();
		expect(fake.total("wh")).toBe(1_000_000_001);
	});

	test("refuses a smaller scale after restarting from a high-scale checkpoint", async () => {
		const fake = fakeBilling();
		const store = memoryStore();
		const errors: IngestionError[] = [];
		const start = (scale: number) => {
			const ingestion = Ingestion({
				billing: fake.billing,
				store,
				onError: (error) => errors.push(error),
			});
			const counter = ingestion
				.strategy(new CounterStrategy({ property: "wh", scale, interval: 0 }))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "inverter-9" });
			return { ingestion, counter };
		};
		const first = start(1_000_000_000);
		await first.counter.record(1, { at: minutes(0) });
		await first.counter.record(2, { at: minutes(1) });
		await first.ingestion.close();
		expect(fake.total("wh")).toBe(1_000_000_000);

		const wrong = start(1);
		await wrong.counter.record(3, { at: minutes(2) });
		await wrong.ingestion.close();
		expect(fake.total("wh")).toBe(1_000_000_000);
		expect(errors.some((error) => error.code === "STORE_FAILED")).toBe(true);

		const restored = start(1_000_000_000);
		await restored.counter.record(3, { at: minutes(2) });
		await restored.ingestion.close();
		expect(fake.total("wh")).toBe(2_000_000_000);
	});

	test("keeps pending usage for original settings across misconfigured restarts and allows interval tuning", async () => {
		const fake = fakeBilling();
		const store = memoryStore();
		const errors: IngestionError[] = [];
		const start = (
			options: ConstructorParameters<typeof CounterStrategy>[0],
		) => {
			const ingestion = Ingestion({
				billing: fake.billing,
				store,
				onError: (error) => errors.push(error),
			});
			const counter = ingestion
				.strategy(new CounterStrategy(options))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42" });
			return { ingestion, counter };
		};
		fake.fail({ status: 503, when: () => true });
		const first = start({ property: "wh", scale: 1, interval: 0 });
		await first.counter.record(10, { at: minutes(0) });
		await first.counter.record(15, { at: minutes(1) });
		await first.ingestion.close();
		fake.heal();
		const wrongProperty = start({ property: "bytes", scale: 1, interval: 0 });
		await wrongProperty.ingestion.close();
		const wrongScale = start({
			property: "wh",
			scale: 1_000_000_000,
			interval: 0,
		});
		await wrongScale.counter.record(17, { at: minutes(2) });
		await wrongScale.ingestion.close();
		expect(fake.events()).toHaveLength(0);
		expect(
			errors.filter((error) => error.code === "STORE_FAILED").length,
		).toBeGreaterThanOrEqual(2);
		const restored = start({ property: "wh", scale: 1, interval: 60_000 });
		await restored.counter.record(17, { at: minutes(2) });
		await restored.ingestion.close();
		expect(fake.total("wh")).toBe(7);
	});

	test("bills register growth in whole scaled units and carries the remainder", async () => {
		const { fake, ingestion, solar } = setup({
			property: "wh",
			scale: 1000,
			interval: 0,
		});
		await solar.record(1234.5674, { at: minutes(0) });
		await solar.record(1234.9, { at: minutes(1) });
		await solar.record(1235.7676, { at: minutes(2) });
		await ingestion.close();

		expect(fake.events().map((event) => event.properties.wh)).toEqual([
			332, 868,
		]);
		expect(fake.events()[0]).toMatchObject({
			external_customer_id: "site_42",
			event_name: "solar.energy",
			properties: { device: "inverter-7", strategy: "counter" },
			timestamp: new Date(minutes(1)),
		});
	});

	test("gathers readings inside one interval into a single event", async () => {
		const { fake, ingestion, solar } = setup({
			property: "wh",
			interval: 60_000,
		});
		for (const [index, value] of [100, 110, 125, 140].entries()) {
			await solar.record(value, { at: minutes(index) });
		}
		await ingestion.close();

		expect(fake.events().map((event) => event.properties.wh)).toEqual([40]);
	});

	test("skips a lower reading instead of billing the register again", async () => {
		const { fake, errors, ingestion, solar } = setup({
			property: "wh",
			interval: 0,
		});
		await solar.record(10_000, { at: minutes(0) });
		await solar.record(5, { at: minutes(1) });
		await solar.record(10_003, { at: minutes(2) });
		await ingestion.close();

		expect(fake.total("wh")).toBe(3);
		expect(errors.map((error) => error.code)).toEqual(["COUNTER_DECREASED"]);
	});

	test("drops a reading older than the last one", async () => {
		const { fake, ingestion, solar } = setup({ property: "wh", interval: 0 });
		await solar.record(100, { at: minutes(5) });
		await solar.record(90, { at: minutes(4) });
		await solar.record(120, { at: minutes(6) });
		await ingestion.close();

		expect(fake.total("wh")).toBe(20);
	});

	test.each([
		{ options: { onDecrease: "reset" as const }, billed: 50 + 30 },
		{ options: { wrap: 2 ** 32 }, billed: 50 + 2 ** 32 - 4_294_967_000 + 30 },
	])(
		"bills a counter that restarted with $options",
		async ({ options, billed }) => {
			const { fake, ingestion, solar } = setup({
				property: "bytes",
				interval: 0,
				...options,
			});
			await solar.record(4_294_966_950, { at: minutes(0) });
			await solar.record(4_294_967_000, { at: minutes(1) });
			await solar.record(30, { at: minutes(2) });
			await ingestion.close();

			expect(fake.total("bytes")).toBe(billed);
		},
	);

	test("treats a large drop on a wrapping counter as a reboot, not a rollover", async () => {
		const { fake, errors, ingestion, solar } = setup({
			property: "bytes",
			interval: 0,
			wrap: 2 ** 32,
		});
		await solar.record(1_000_000, { at: minutes(0) });
		await solar.record(1_000_500, { at: minutes(1) });
		await solar.record(2_000, { at: minutes(2) });
		await ingestion.close();

		expect(fake.total("bytes")).toBe(500);
		expect(errors.map((error) => error.code)).toEqual(["COUNTER_DECREASED"]);
	});

	test("refuses a reading dated more than 5 minutes ahead so later readings still bill", async () => {
		const { fake, errors, ingestion, solar } = setup({
			property: "wh",
			interval: 0,
		});
		await solar.record(100, { at: minutes(0) });
		await solar.record(110, { at: Date.now() * 1000 });
		await solar.record(900, { at: minutes(1) });
		await ingestion.close();

		expect(fake.total("wh")).toBe(800);
		expect(errors.map((error) => error.code)).toEqual(["INVALID_READING"]);
	});

	test("a failed checkpoint load skips the reading without replacing the stored checkpoint", async () => {
		const store = memoryStore();
		const down = fakeBilling();
		down.fail({ status: 503, when: () => true });
		const first = Ingestion({
			billing: down.billing,
			store,
			onError: () => {},
		});
		const before = first
			.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-7" });
		await before.record(1000, { at: minutes(0) });
		await before.record(1100, { at: minutes(1) });
		await first.close();

		let failNextGet = true;
		const flaky = {
			get: async (key: string) => {
				if (failNextGet) {
					failNextGet = false;
					throw new Error("ECONNRESET");
				}
				return store.get(key);
			},
			compareAndSwap: store.compareAndSwap,
		};
		const up = fakeBilling();
		const errors: IngestionError[] = [];
		const second = Ingestion({
			billing: up.billing,
			store: flaky,
			onError: (error) => errors.push(error),
		});
		const after = second
			.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-7" });
		expect(await after.record(1250, { at: minutes(2) })).toEqual({
			status: "retry",
			reason: "STORE_FAILED",
		});
		await after.record(1300, { at: minutes(3) });
		await second.close();

		expect(up.total("wh")).toBe(300);
		expect(errors.map((error) => error.code)).toEqual(["STORE_FAILED"]);
	});

	test("holds events back until their checkpoint is saved", async () => {
		const fake = fakeBilling();
		const values = memoryStore();
		let storeUp = false;
		const ingestion = Ingestion({
			billing: fake.billing,
			onError: () => {},
			store: {
				get: values.get,
				compareAndSwap: async (key, expected, value, expectedValue) => {
					if (!storeUp) throw new Error("store down");
					return values.compareAndSwap(key, expected, value, expectedValue);
				},
			},
		});
		const solar = ingestion
			.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-7" });
		await solar.record(100, { at: minutes(0) });
		await solar.record(110, { at: minutes(1) });
		await ingestion.flush();
		expect(fake.calls).toHaveLength(0);

		storeUp = true;
		await solar.record(125, { at: minutes(2) });
		await ingestion.close();

		expect(fake.events().map((event) => event.properties.wh)).toEqual([10, 15]);
	});

	test("splits usage above the meter's integer limit across events", async () => {
		const { fake, ingestion, solar } = setup({
			property: "bytes",
			interval: 0,
		});
		await solar.record(0, { at: minutes(0) });
		await solar.record(5_000_000_000, { at: minutes(1) });
		await ingestion.close();

		expect(fake.events().map((event) => event.properties.bytes)).toEqual([
			2_147_483_647, 2_147_483_647, 705_032_706,
		]);
	});

	test("after a restart, resends unsent usage under the same key and bills the gap from the checkpoint", async () => {
		const store = memoryStore();
		const down = fakeBilling();
		down.fail({ status: 503, when: () => true });
		const first = Ingestion({
			billing: down.billing,
			store,
			onError: () => {},
		});
		const before = first
			.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-7" });
		await before.record(1000, { at: minutes(0) });
		await before.record(1100, { at: minutes(1) });
		await first.close();
		const unsentKey = down.calls[0]?.[0]?.idempotency_key;

		const up = fakeBilling();
		const second = Ingestion({ billing: up.billing, store, onError: () => {} });
		const after = second
			.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device: "inverter-7" });
		await after.record(1250, { at: minutes(5) });
		await second.close();

		expect(up.events().map((event) => event.properties.wh)).toEqual([100, 150]);
		expect(up.events()[0]?.idempotency_key).toBe(unsentKey);
	});

	test("a reading delivered twice after a restart bills nothing extra", async () => {
		const store = memoryStore();
		const fake = fakeBilling();
		const run = async (value: number, at: number) => {
			const ingestion = Ingestion({ billing: fake.billing, store });
			await ingestion
				.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "inverter-7" })
				.record(value, { at });
			await ingestion.close();
		};
		await run(500, minutes(0));
		await run(560, minutes(1));
		await run(560, minutes(1));
		await run(600, minutes(2));

		expect(fake.total("wh")).toBe(100);
	});

	test("refuses a reading at or above the register size instead of billing it", async () => {
		const { fake, errors, ingestion, solar } = setup({
			property: "bytes",
			interval: 0,
			wrap: 100,
		});
		await solar.record(50, { at: minutes(0) });
		await solar.record(105, { at: minutes(1) });
		await solar.record(70, { at: minutes(2) });
		await ingestion.close();

		expect(fake.total("bytes")).toBe(20);
		expect(errors.map((error) => error.code)).toEqual(["INVALID_READING"]);
	});

	test("bills a drop of exactly half the register as a rollover", async () => {
		const { fake, errors, ingestion, solar } = setup({
			property: "bytes",
			interval: 0,
			wrap: 100,
		});
		await solar.record(60, { at: minutes(0) });
		await solar.record(10, { at: minutes(1) });
		await ingestion.close();

		expect(fake.total("bytes")).toBe(50);
		expect(errors).toEqual([]);
	});

	test("saves the first reading at close after its save failed, so a restart bills from it", async () => {
		const values = memoryStore();
		let storeUp = false;
		let readUp = true;
		const store = {
			get: async (key: string) => {
				if (!readUp) throw new Error("reads offline");
				return values.get(key);
			},
			compareAndSwap: async (
				key: string,
				expected: string | null,
				value: StoredCheckpoint,
				expectedValue: string | undefined,
			) => {
				if (!storeUp) throw new Error("store down");
				return values.compareAndSwap(key, expected, value, expectedValue);
			},
		};
		const fake = fakeBilling();
		const run = (value: number, at: number) => {
			const ingestion = Ingestion({
				billing: fake.billing,
				store,
				onError: () => {},
			});
			const solar = ingestion
				.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "inverter-7" });
			return { ingestion, recorded: solar.record(value, { at }) };
		};
		const first = run(100, minutes(0));
		expect(await first.recorded).toEqual({
			status: "buffered",
			reason: "STORE_FAILED",
		});
		storeUp = true;
		readUp = false;
		await first.ingestion.close();
		readUp = true;
		const second = run(150, minutes(1));
		await second.recorded;
		await second.ingestion.close();

		expect(fake.total("wh")).toBe(50);
	});

	test("pays back a rounded-up unit instead of billing it again", async () => {
		const { fake, ingestion, solar } = setup({ property: "wh", interval: 0 });
		for (let index = 0; index <= 1000; index += 1) {
			await solar.record(index * 0.9999991, { at: minutes(index) });
		}
		await ingestion.close();

		expect(fake.total("wh")).toBe(999);
	});

	test.each([
		["scale 0", { scale: 0 }],
		["scale -1", { scale: -1 }],
		["scale NaN", { scale: Number.NaN }],
		["interval -1", { interval: -1 }],
		["interval Infinity", { interval: Number.POSITIVE_INFINITY }],
		["wrap 0", { wrap: 0 }],
	])("refuses %s when the strategy is made", (_name, options) => {
		expect(() => new CounterStrategy({ property: "wh", ...options })).toThrow(
			RangeError,
		);
	});

	test.each([
		["empty string", ""],
		["truncated JSON", "{not-json"],
		["null JSON", "null"],
		["missing required fields", "{}"],
	])(
		"reports STORE_FAILED instead of crashing on %s in the checkpoint store",
		async (_label, raw) => {
			const fake = fakeBilling();
			const errors: IngestionError[] = [];
			const store = {
				get: async () => ({ revision: crypto.randomUUID(), value: raw }),
				compareAndSwap: async () => false,
			};
			const ingestion = Ingestion({
				billing: fake.billing,
				store,
				onError: (error) => errors.push(error),
			});
			const solar = ingestion
				.strategy(new CounterStrategy({ property: "wh", interval: 0 }))
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_42", device: "corrupt-1" });

			await expect(solar.record(10, { at: minutes(0) })).resolves.toEqual({
				status: "rejected",
				reason: "INVALID_CHECKPOINT",
			});
			await ingestion.close();
			expect(errors.some((error) => error.code === "STORE_FAILED")).toBe(true);
			expect(fake.total("wh")).toBe(0);
		},
	);
});

test.each([
	{ options: { onDecrease: "reset" as const }, high: 20, after: 25 },
	{ options: { wrap: 100 }, high: 80, after: 105 },
])(
	"a replay at the same timestamp cannot trigger a second reset or rollover with $options",
	async ({ options, high, after }) => {
		const store = memoryStore();
		const fake = fakeBilling();
		const open = () => {
			const ingestion = Ingestion({
				store,
				billing: fake.billing,
				onError: () => {},
			});
			const counter = ingestion
				.strategy(new CounterStrategy({ property: "units", ...options }))
				.ingest("meter")
				.client({ externalCustomerId: "site" });
			return { counter, ingestion };
		};
		const first = open();
		await first.counter.record(0, { at: 0 });
		await first.counter.record(10, { at: 1 });
		await first.counter.record(high, { at: 1 });
		await first.ingestion.close();
		expect(fake.total("units")).toBe(high);
		const second = open();
		expect(await second.counter.record(10, { at: 1 })).toEqual({
			status: "rejected",
			reason: "COUNTER_DECREASED",
		});
		await second.counter.record(high, { at: 1 });
		await second.ingestion.flush();
		expect(fake.total("units")).toBe(high);
		await second.counter.record(5, { at: 2 });
		await second.ingestion.close();
		expect(fake.total("units")).toBe(after);
	},
);
