import { setDefaultTimeout } from "bun:test";

import { EventsEnum } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Posting Paybill receipts exactly once",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([
			["100", 1, 1],
			["50", 1, 0],
			["100.50", 0, 0],
			["250001", 0, 0],
		] as const)(
			"20 simultaneous confirmations of KES %s cannot duplicate a posting",
			async (amount, credited, paid) => {
				const { invoice, settle, counts, kit } = fixture();
				const target = await invoice(
					"INV-000001",
					amount === "250001" ? 25000100 : 10000,
				);
				const body = paybill("QKRACE0001", target.number, amount);
				const deliveries = await Promise.all(
					Array.from({ length: 20 }, () => settle(body)),
				);
				expect(new Set(deliveries.map((r) => r?.id)).size).toBe(1);
				expect(await counts()).toEqual({
					receipts: 1,
					intents: credited,
					paid,
					transactions: credited,
					credits: credited,
				});
				const saved = await kit.internalAdapter.findPaymentReceiptById(
					deliveries[0]!.id,
				);
				expect(saved).toMatchObject({
					status: credited ? "SETTLED" : "NEEDS_REVIEW",
					amount: Number(amount) * 100,
					currency: "KES",
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
		test("ten operators racing with redelivery resolve a single verified credit and announce it once", async () => {
			const { invoice, settle, post, counts, kit, credit } = fixture();
			const target = await invoice();
			const body = paybill("QKRACE0002", "UNKNOWN", "75");
			const receipt = await settle(body);
			const [replies] = await Promise.all([
				Promise.all(
					Array.from({ length: 10 }, () =>
						credit(receipt!.id, target.customerId),
					),
				),
				post(body),
			]);
			expect(replies.map((r) => r.status)).toEqual(Array(10).fill(200));
			expect(new Set(replies.map((r) => r.body.payment_intent_id)).size).toBe(
				1,
			);
			expect(await counts()).toEqual({
				receipts: 1,
				intents: 1,
				paid: 0,
				transactions: 1,
				credits: 1,
			});
			expect(
				(
					await kit.pool.query(
						"select balance::int,currency from customer_balances",
					)
				).rows,
			).toEqual([{ balance: 7500, currency: "KES" }]);
			expect(
				(
					await kit.pool.query("select id from events where type=$1", [
						EventsEnum.PAYMENT_RECEIPT_CREDITED,
					])
				).rows,
			).toHaveLength(1);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);
