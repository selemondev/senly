import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"STK reversal receipt ownership",
	() => {
		const pay = darajaRefundFixture();
		test.each([
			["another payer", "254711234567", false],
			["a masked payer", "254712***678", true],
			["a masked payer with a verified number", "254712***678", true],
			["a hashed payer", "a".repeat(64), true],
			["the same phone", "254712345678", false],
		] as const)(
			"the refund uses its verified STK receipt even with a Paybill receipt from %s",
			async (label, payer, masked) => {
				const sale = await pay(2600);
				const store = sale.ctx.internalAdapter;
				const [attempt] = await store.listPaymentAttemptsForIntent(
					sale.intent.id,
				);
				const other = await store.createPaymentReceipt({
					provider: "mobile",
					network: "mpesa",
					account: attempt!.account,
					provider_transaction_id: "TKOTHER001",
					payment_reference: attempt!.reference!,
					asset_id: attempt!.asset_id,
					asset_amount: "2600",
					amount: 2600,
					currency: "KES",
					provider_transaction_time: "20261223123456",
					occurred_at: Math.floor(Date.now() / 1000),
					payer_phone_number: payer,
					payer_is_masked: masked,
					normalized_payer_phone_number:
						label === "a masked payer with a verified number"
							? "254712345678"
							: masked
								? undefined
								: payer,
					raw: {},
				});
				const refund = await sale.create();
				await sale.billing.refunds.process({ id: refund.id });
				await sale.send(refund.id);
				expect(sale.calls).toMatchObject([
					{ TransactionID: sale.receipt, Amount: 26 },
				]);
				expect((await sale.answer(refund.id, true)).status).toBe("SUCCEEDED");
				expect(
					(await store.findPaymentReceiptById(other.id))?.payment_intent_id,
				).toBeNull();
				const owner = await store.findPaymentReceiptByProviderTransactionId(
					"mobile",
					"mpesa",
					sale.receipt,
				);
				expect(stripPrefix(owner!.payment_intent_id!)).toBe(
					stripPrefix(sale.intent.id),
				);
				expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
			},
		);
	},
);
