import { describe, expect, it } from "vitest";

import { relatedTarget } from "../src/routes/customers/detail";

describe("relatedTarget", () => {
	it("sends payment intents and transactions to their own screens", () => {
		expect(relatedTarget("payment_intents", "pi_1")).toEqual({
			kind: "route",
			to: "/payment-intents/$id",
		});
		expect(relatedTarget("transactions", "txn_1")).toEqual({
			kind: "route",
			to: "/transactions/$id",
		});
	});

	it("keeps the screenless tables pointed at the database explorer", () => {
		// Subscriptions and invoices have no page of their own, so their ids
		// deep-link into the explorer on the physical uuid — the SDK prefix
		// stripped off.
		expect(relatedTarget("subscriptions", "sub_9-x")).toEqual({
			kind: "explorer",
			table: "subscriptions",
			rowId: "9-x",
		});
		expect(relatedTarget("invoices", "in_abc")).toEqual({
			kind: "explorer",
			table: "invoices",
			rowId: "abc",
		});
	});
});
