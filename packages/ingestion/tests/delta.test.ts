import { describe, expect, test } from "vitest";

import { DeltaStrategy, Ingestion } from "../src/index";
import { fakeBilling } from "./fake-billing";

describe("DeltaStrategy", () => {
	test.each([
		["scale 0", 0],
		["scale -1", -1],
		["scale NaN", Number.NaN],
		["scale Infinity", Number.POSITIVE_INFINITY],
		["scale -Infinity", Number.NEGATIVE_INFINITY],
	])("refuses %s when the strategy is made", (_name, scale) => {
		expect(() => new DeltaStrategy({ property: "bytes", scale })).toThrow(
			RangeError,
		);
	});
});

test("a stable delta ID preserves a valid future measurement time across retries", async () => {
	const fake = fakeBilling();
	const at = Date.now() + 60_000;
	const errors: string[] = [];
	for (let attempt = 0; attempt < 2; attempt++) {
		const ingestion = Ingestion({
			billing: fake.billing,
			onError: (e) => errors.push(e.code),
		});
		const client = ingestion
			.strategy(new DeltaStrategy({ property: "units" }))
			.ingest("usage")
			.client({ externalCustomerId: "site" });
		await client.record(7, { at, id: "pulse" });
		await ingestion.close();
	}
	expect(fake.calls.flat().map((e) => e.timestamp.getTime())).toEqual([at, at]);
	expect(fake.total("units")).toBe(7);
	expect(errors).toEqual([]);
});
