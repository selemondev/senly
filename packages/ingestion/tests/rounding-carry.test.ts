import { describe, expect, test } from "vitest";

import {
	CounterStrategy,
	DeltaStrategy,
	GaugeStrategy,
	Ingestion,
	memoryStore,
} from "../src/index";
import { fakeBilling } from "./fake-billing";

const T0 = Date.UTC(2026, 11, 1);
const minutes = (count: number) => T0 + count * 60_000;

const totalFor = (
	fake: ReturnType<typeof fakeBilling>,
	property: string,
): number =>
	fake
		.events()
		.reduce((sum, event) => sum + Number(event.properties[property] ?? 0), 0);

describe("IEEE 754 fractional carry stability across idle intervals", () => {
	test("CounterStrategy emits zero phantom units across 100 idle intervals after 999_999 * 1e-6 and across checkpoint restarts", async () => {
		const store = memoryStore();
		const fake = fakeBilling();
		const makeClient = () => {
			const ingestion = Ingestion({ billing: fake.billing, store });
			const client = ingestion
				.strategy(
					new CounterStrategy({
						property: "wh",
						scale: 1e-6,
						interval: 0,
					}),
				)
				.ingest("solar.energy")
				.client({ externalCustomerId: "site_1", device: "inv-1" });
			return { ingestion, client };
		};

		const first = makeClient();
		await first.client.record(0, { at: minutes(0) });
		await first.client.record(999_999, { at: minutes(1) });
		for (let i = 2; i <= 50; i += 1) {
			await first.client.record(999_999, { at: minutes(i) });
		}
		await first.ingestion.close();

		const second = makeClient();
		for (let i = 51; i <= 100; i += 1) {
			await second.client.record(999_999, { at: minutes(i) });
		}
		await second.ingestion.close();

		expect(totalFor(fake, "wh")).toBe(1);
		expect(fake.events()).toHaveLength(1);
	});

	test("CounterStrategy repays rounding slack so repeated 999_999 * 1e-6 increments conserve total units", async () => {
		const fake = fakeBilling();
		const ingestion = Ingestion({ billing: fake.billing });
		const client = ingestion
			.strategy(
				new CounterStrategy({
					property: "wh",
					scale: 1e-6,
					emitEveryMs: 0,
				}),
			)
			.ingest("solar.energy")
			.client({ externalCustomerId: "site_2", device: "inv-2" });

		await client.record(0, { at: minutes(0) });
		await client.record(999_999, { at: minutes(1) });
		await client.record(1_999_998, { at: minutes(2) });
		await client.record(2_000_000, { at: minutes(3) });
		await ingestion.close();

		expect(totalFor(fake, "wh")).toBe(2);
	});

	test("GaugeStrategy emits zero phantom units across 100 zero-rate intervals after 0.999999 units", async () => {
		const fake = fakeBilling();
		const ingestion = Ingestion({ billing: fake.billing });
		const client = ingestion
			.strategy(
				new GaugeStrategy({
					property: "wh",
					per: "minute",
					scale: 1e-6,
					interval: 0,
				}),
			)
			.ingest("grid.energy")
			.client({ externalCustomerId: "site_3", device: "meter-3" });

		await client.record(1_999_998, { at: minutes(0) });
		await client.record(0, { at: minutes(1) });
		for (let i = 2; i <= 100; i += 1) {
			await client.record(0, { at: minutes(i) });
		}
		await ingestion.close();

		expect(totalFor(fake, "wh")).toBe(1);
	});

	test("DeltaStrategy emits zero phantom units across 100 zero readings after 999_999 * 1e-6", async () => {
		const fake = fakeBilling();
		const ingestion = Ingestion({ billing: fake.billing });
		const client = ingestion
			.strategy(new DeltaStrategy({ property: "units", scale: 1e-6 }))
			.ingest("api.calls")
			.client({ externalCustomerId: "site_4", device: "dev-4" });

		await client.record(999_999, { at: minutes(0) });
		for (let i = 1; i <= 100; i += 1) {
			await client.record(0, { at: minutes(i) });
		}
		await ingestion.close();

		expect(totalFor(fake, "units")).toBe(1);
		expect(fake.events()).toHaveLength(1);
	});
});
