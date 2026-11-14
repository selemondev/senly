import { describe, expect, it } from "vitest";

import { stkReconciliation } from "@/core/payments/stk-reconciliation";

describe("stkReconciliation", () => {
	it("reads nothing from metadata without a reconciliation", () => {
		expect(stkReconciliation({ provider_metadata: null })).toBeNull();
		expect(
			stkReconciliation({ provider_metadata: { reconciliation: 3 } }),
		).toBeNull();
	});

	it("reads the receipt, the holder and the credit", () => {
		const stored = {
			receipt_number: "QKL1ABC234",
			holder_payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000002",
			flagged_at: 1_756_293_600,
			credited_at: 1_756_293_600,
			balance_transaction_id: "cbt_1",
		};

		expect(
			stkReconciliation({ provider_metadata: { reconciliation: stored } }),
		).toEqual(stored);
	});
});
