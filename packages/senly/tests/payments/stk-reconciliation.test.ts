import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import {
	flagStkReconciliation,
	stkReconciliation,
} from "@/core/payments/stk-reconciliation";
import type { InternalAdapter } from "@/core/types/context";

const adapterWith = (updatePaymentIntent: Mock) =>
	({ updatePaymentIntent }) as unknown as InternalAdapter;

const HOLDER = "01923f3a-7c2e-7000-8000-000000000002";

describe("flagStkReconciliation", () => {
	it("records the receipt and the holder and returns the event data", async () => {
		const update = vi.fn().mockResolvedValue({});
		const data = await flagStkReconciliation(
			adapterWith(update),
			{
				id: "pi_01923f3a-7c2e-7000-8000-000000000001",
				provider_metadata: { checkout_request_id: "ws_CO_1" },
			},
			{ receiptNumber: "QKL1ABC234", holderPaymentIntentId: HOLDER },
		);

		expect(data).toEqual({
			payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000001",
			receipt_number: "QKL1ABC234",
			holder_payment_intent_id: `pi_${HOLDER}`,
		});
		const [, patch] = update.mock.calls[0]!;
		expect(patch.reconciliation_required_at).toBeInstanceOf(Date);
		expect(patch.provider_metadata).toMatchObject({
			checkout_request_id: "ws_CO_1",
			reconciliation: {
				receipt_number: "QKL1ABC234",
				holder_payment_intent_id: `pi_${HOLDER}`,
			},
		});
	});

	it("leaves a credited payment intent alone", async () => {
		const update = vi.fn();
		const data = await flagStkReconciliation(
			adapterWith(update),
			{
				id: "pi_01923f3a-7c2e-7000-8000-000000000001",
				provider_metadata: {
					reconciliation: {
						receipt_number: "QKL1ABC234",
						holder_payment_intent_id: `pi_${HOLDER}`,
						flagged_at: 1_756_293_600,
						credited_at: 1_756_297_200,
						balance_transaction_id: "cbt_1",
					},
				},
			},
			{ receiptNumber: "QKL1ABC234", holderPaymentIntentId: HOLDER },
		);

		expect(data).toBeNull();
		expect(update).not.toHaveBeenCalled();
	});

	it("keeps the first flagged time when the callback repeats", async () => {
		const update = vi.fn().mockResolvedValue({});
		await flagStkReconciliation(
			adapterWith(update),
			{
				id: "pi_01923f3a-7c2e-7000-8000-000000000001",
				provider_metadata: {
					reconciliation: {
						receipt_number: "QKL1ABC234",
						holder_payment_intent_id: `pi_${HOLDER}`,
						flagged_at: 1_756_293_600,
					},
				},
			},
			{ receiptNumber: "QKL1ABC234", holderPaymentIntentId: HOLDER },
		);

		const [, patch] = update.mock.calls[0]!;
		expect(patch.provider_metadata.reconciliation.flagged_at).toBe(
			1_756_293_600,
		);
	});
});

describe("stkReconciliation", () => {
	it("reads nothing from metadata without a reconciliation", () => {
		expect(stkReconciliation({ provider_metadata: null })).toBeNull();
		expect(
			stkReconciliation({ provider_metadata: { reconciliation: 3 } }),
		).toBeNull();
	});
});
