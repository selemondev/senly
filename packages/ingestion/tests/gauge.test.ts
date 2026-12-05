import { expect, test } from "vitest";

import { GaugeStrategy, Ingestion } from "../src/index";
import { fakeBilling } from "./fake-billing";

const T0 = Date.UTC(2026, 11, 1);
const minutes = (count: number) => T0 + count * 60_000;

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
