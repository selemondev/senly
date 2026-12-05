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
