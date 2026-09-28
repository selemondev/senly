import { describe, expect, it } from "vitest";

import { relatedTarget } from "../src/routes/customers/detail";

describe("relatedTarget", () => {
	it("sends payment intents and transactions to their own screens", () => {
		expect(relatedTarget("payment_intents")).toBe("/payment-intents/$id");
		expect(relatedTarget("transactions")).toBe("/transactions/$id");
	});

	it("sends subscriptions to their own screen", () => {
		expect(relatedTarget("subscriptions")).toBe("/subscriptions/$id");
	});
});
