import { describe, expect, test } from "vitest";

import { DeltaStrategy } from "../src/index";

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
