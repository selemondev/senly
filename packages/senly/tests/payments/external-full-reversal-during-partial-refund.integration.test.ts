import { describe, expect, test } from "vitest";

import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"external reversal during a partial refund",
	() => {
		const pay = darajaRefundFixture();
		test("replaying an external reversal and the pending refund debits exactly one payment", async () => {
			const sale = await pay(1000);
			const id = await sale.start(400);
			await sale.send(id);
			const store = sale.ctx.internalAdapter;
			const reverse = () =>
				recordExternalReversal(
					store,
					sale.ctx.adapter,
					{ paymentIntentId: sale.intent.id, providerReference: "EXT1234567" },
					{
						apiVersion: DEFAULT_VERSION,
						paymentRegistry: sale.ctx.paymentRegistry,
					},
				);
			const external = await reverse();
			expect(external.refund).toMatchObject({
				status: "SUCCEEDED",
				amount: 600,
				currency: "KES",
			});
			expect((await reverse()).created).toBe(false);
			await sale.answer(id, true);
			await sale.answer(id, true);
			expect(await sumRefundAmountHeld(store, sale.intent.id)).toBe(1000);
			expect(
				(await store.findRefundsByPaymentIntent(sale.intent.id))
					.map((r) => [r.status, r.amount])
					.sort(),
			).toEqual([
				["SUCCEEDED", 400],
				["SUCCEEDED", 600],
			]);
			expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
		});
	},
);
