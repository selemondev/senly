import { describe, expect, it } from "vitest";

import { meterAggregation } from "../src/routes/meters/list";

describe("meterAggregation", () => {
	it("reads Count bare and every other aggregation with its property", () => {
		expect(
			meterAggregation({ aggregation: "COUNT", aggregationProperty: null }),
		).toEqual({ label: "Count", property: null });
		expect(
			meterAggregation({ aggregation: "SUM", aggregationProperty: "quantity" }),
		).toEqual({
			label: "Sum of",
			property: "quantity",
		});
	});
});
