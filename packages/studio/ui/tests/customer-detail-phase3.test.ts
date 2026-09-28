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

	it("sends subscriptions to their own screen", () => {
		expect(relatedTarget("subscriptions", "sub_1")).toEqual({
			kind: "route",
			to: "/subscriptions/$id",
		});
	});

	it("points a table without a screen at the database explorer", () => {
		// The explorer filters the physical uuid, so the SDK prefix comes off.
		expect(relatedTarget("payment_receipts", "rcpt_9-x")).toEqual({
			kind: "explorer",
			table: "payment_receipts",
			rowId: "9-x",
		});
	});
});
