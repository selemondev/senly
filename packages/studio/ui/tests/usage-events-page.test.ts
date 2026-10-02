import { describe, expect, it } from "vitest";

import { splitQuantity } from "../src/routes/usage-events/list";

describe("splitQuantity", () => {
	it("lifts quantity out of the properties and lists the rest", () => {
		expect(
			splitQuantity({ route: "/v1/payment_intents", quantity: 3 }),
		).toEqual({
			quantity: 3,
			rest: "route=/v1/payment_intents",
		});
		expect(splitQuantity({ quantity: "12" })).toEqual({
			quantity: 12,
			rest: "",
		});
	});
	it("has no quantity when it is absent or not a number", () => {
		expect(splitQuantity({ route: "/v1" })).toEqual({
			quantity: null,
			rest: "route=/v1",
		});
		expect(splitQuantity({ quantity: "many" }).quantity).toBeNull();
	});
});
