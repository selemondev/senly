import { expect, test } from "vitest";

import {
	GaugeStrategy,
	Ingestion,
	type IngestionError,
	memoryStore,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const T0 = Date.UTC(2026, 11, 1);
const minutes = (count: number) => T0 + count * 60_000;

test("refuses conflicting gauge settings in both registration orders while allowing identical settings and separate devices", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const client = (
		options: ConstructorParameters<typeof GaugeStrategy>[0],
		device = "inverter-7",
	) =>
		ingestion
			.strategy(new GaugeStrategy(options))
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device });

	const first = client({ property: "wh" });
	await first.record(1000, { at: minutes(0) });
	expect(() => client({ property: "wh", per: "second" })).toThrow(RangeError);
	expect(() => client({ property: "wh", scale: 1_000_000_000 })).toThrow(
		RangeError,
	);
	await client({ property: "wh", per: "hour", scale: 1 }).record(1000, {
		at: minutes(3),
	});

	const secondDevice = client(
		{ property: "wh", per: "hour", scale: 1_000_000_000 },
		"inverter-8",
	);
	expect(() =>
		client({ property: "wh", per: "hour", scale: 1 }, "inverter-8"),
	).toThrow(RangeError);
	await secondDevice.record(2, { at: minutes(0) });
	await secondDevice.record(2, { at: minutes(3) });

	const thirdDevice = client({ property: "wh", per: "second" }, "inverter-9");
	expect(() => client({ property: "wh", per: "hour" }, "inverter-9")).toThrow(
		RangeError,
	);
	await thirdDevice.record(1, { at: minutes(0) });

	await ingestion.close();
	expect(fake.total("wh")).toBe(100_000_050);
});

test("rejects mismatched gauge scale after a checkpoint restart in both directions", async () => {
	const fake = fakeBilling();
	const store = memoryStore();
	const errors: IngestionError[] = [];
	const start = (scale: number, device: string) => {
		const ingestion = Ingestion({
			billing: fake.billing,
			store,
			onError: (error) => errors.push(error),
		});
		const panel = ingestion
			.strategy(
				new GaugeStrategy({
					property: "wh",
					per: "hour",
					scale,
					interval: 0,
					maxGap: 60 * 60_000,
				}),
			)
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42", device });
		return { ingestion, panel };
	};

	const low = start(1, "dev-low");
	await low.panel.record(200, { at: minutes(0) });
	await low.panel.record(200, { at: minutes(30) });
	await low.ingestion.close();
	const wrongHigh = start(1_000_000_000, "dev-low");
	await wrongHigh.panel.record(200, { at: minutes(60) });
	await wrongHigh.ingestion.close();
	expect(fake.total("wh")).toBe(100);

	const high = start(1_000_000_000, "dev-high");
	await high.panel.record(2, { at: minutes(0) });
	await high.panel.record(2, { at: minutes(30) });
	await high.ingestion.close();
	const wrongLow = start(1, "dev-high");
	await wrongLow.panel.record(2, { at: minutes(60) });
	await wrongLow.ingestion.close();
	expect(fake.total("wh")).toBe(1_000_000_100);
	expect(
		errors.filter((error) => error.code === "STORE_FAILED").length,
	).toBeGreaterThanOrEqual(2);
});

test("keeps gauge pending usage when restarted with a different time base", async () => {
	const fake = fakeBilling();
	const store = memoryStore();
	const errors: IngestionError[] = [];
	const start = (per: "second" | "hour") => {
		const ingestion = Ingestion({
			billing: fake.billing,
			store,
			onError: (error) => errors.push(error),
		});
		const panel = ingestion
			.strategy(
				new GaugeStrategy({
					property: "wh",
					per,
					interval: 0,
					maxGap: 60 * 60_000,
				}),
			)
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_42" });
		return { ingestion, panel };
	};
	fake.fail({ status: 503, when: () => true });
	const first = start("hour");
	await first.panel.record(1000, { at: minutes(0) });
	await first.panel.record(1000, { at: minutes(30) });
	await first.ingestion.close();
	fake.heal();
	const wrong = start("second");
	await wrong.panel.record(1000, { at: minutes(60) });
	await wrong.ingestion.close();
	expect(fake.events()).toHaveLength(0);
	expect(errors.some((error) => error.code === "STORE_FAILED")).toBe(true);
	const restored = start("hour");
	await restored.panel.record(1000, { at: minutes(60) });
	await restored.ingestion.close();
	expect(fake.total("wh")).toBe(1000);
});

test("integrates watts over time into watt-hours and skips gaps longer than maxGap", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const panel = ingestion
		.strategy(new GaugeStrategy({ property: "wh", maxGap: 30 * 60_000 }))
		.ingest("solar.energy")
		.client({ externalCustomerId: "site_42", device: "inverter-7" });

	await panel.record(1000, { at: minutes(0) });
	await panel.record(2000, { at: minutes(30) });
	await panel.record(2000, { at: minutes(60) });
	await panel.record(5000, { at: minutes(180) });
	await panel.record(5000, { at: minutes(186) });
	await ingestion.close();

	expect(fake.total("wh")).toBe(750 + 1000 + 500);
});

test("refuses a rate too large for one emission and keeps billing the rest", async () => {
	const fake = fakeBilling();
	const errors: string[] = [];
	const ingestion = Ingestion({
		billing: fake.billing,
		onError: (error) => errors.push(error.code),
	});
	const panel = ingestion
		.strategy(new GaugeStrategy({ property: "wh", interval: 0 }))
		.ingest("solar.energy")
		.client({ externalCustomerId: "site_42", device: "inverter-7" });

	await panel.record(1000, { at: minutes(0) });
	await panel.record(1e18, { at: minutes(1) });
	await panel.record(1000, { at: minutes(2) });
	await ingestion.close();

	expect(fake.total("wh")).toBe(33);
	expect(errors).toEqual(["INVALID_READING"]);
});

test("bills an emission of 1000 events without stalling", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const link = ingestion
		.strategy(
			new GaugeStrategy({ property: "bytes", per: "second", interval: 0 }),
		)
		.ingest("link.bytes")
		.client({ externalCustomerId: "isp_3", device: "router-1" });
	const rate = (2_147_483_647 * 1000) / 60;

	await link.record(rate, { at: minutes(0) });
	await link.record(rate, { at: minutes(1) });
	await ingestion.close();

	expect(fake.events()).toHaveLength(1000);
});

test.each([
	["scale 0", { scale: 0 }],
	["scale NaN", { scale: Number.NaN }],
	["interval -1", { interval: -1 }],
	["maxGap 0", { maxGap: 0 }],
	["per day", { per: "day" }],
	["per toString", { per: "toString" }],
])("refuses %s when the strategy is made", (_name, options) => {
	// SAFETY: these per names are invalid on purpose, as an untyped caller would send them.
	const invalid = options as Partial<
		ConstructorParameters<typeof GaugeStrategy>[0]
	>;
	expect(() => new GaugeStrategy({ property: "wh", ...invalid })).toThrow(
		RangeError,
	);
});
