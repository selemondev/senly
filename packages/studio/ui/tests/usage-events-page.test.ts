import { describe, expect, it } from "vitest";

import { splitMetered } from "../src/routes/usage-events/list";

describe("splitMetered", () => {
	it("lifts the meter's property out of the properties and lists the rest", () => {
		expect(
			splitMetered({ route: "/v1/payment_intents", quantity: 3 }, "quantity"),
		).toEqual({
			value: 3,
			rest: "route=/v1/payment_intents",
		});
		expect(splitMetered({ tokens: "12", model: "m-1" }, "tokens")).toEqual({
			value: 12,
			rest: "model=m-1",
		});
	});
	it("has no value when the property is absent, not a number, or not metered", () => {
		expect(splitMetered({ route: "/v1" }, "quantity")).toEqual({
			value: null,
			rest: "route=/v1",
		});
		expect(splitMetered({ quantity: "many" }, "quantity").value).toBeNull();
		expect(splitMetered({ quantity: 3, format: "csv" }, null)).toEqual({
			value: null,
			rest: "quantity=3, format=csv",
		});
	});
});
