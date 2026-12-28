import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Paybill top-up by customer account reference (real PostgreSQL + Redis)",
	() => {
		const fixture = usePaybill();
		const seedCustomer = async () => {
			const customer = await fixture().customer();
			return {
				id: stripPrefix(customer.id),
				reference: customer.account_reference!,
			};
		};

		const moneyState = async (customerId: string) => {
			const { rows } = await fixture().kit.pool.query<{
				balance: number;
				receipts: number;
				receipt_credits: number;
				transactions: number;
			}>(
				`select
				   coalesce((select balance::int from customer_balances where customer_id = $1 and currency = 'KES'), 0) as balance,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from customer_balance_transactions
				      where type = 'PAYMENT_RECEIPT') as receipt_credits,
				   (select count(*)::int from transactions) as transactions`,
				[customerId],
			);
			return rows[0]!;
		};

		test("a new customer has a reference that is unique and stored in upper case", async () => {
			const first = await seedCustomer();
			const second = await seedCustomer();

			expect(first.reference).toMatch(/^ACC-[A-HJ-NP-Z2-9]{8}$/);
			expect(second.reference).not.toBe(first.reference);
		});

		test("a payment that names the reference credits the balance", async () => {
			const customer = await seedCustomer();

			expect(
				await fixture().settle(
					paybill("QKTOPUP001", customer.reference, "500"),
				),
			).toMatchObject({ status: "SETTLED" });

			expect(await moneyState(customer.id)).toEqual({
				balance: 50_000,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(fixture().kit.adapter)).toEqual([]);
		}, 60_000);

		test("a payment that names the reference in lower case credits the balance", async () => {
			const customer = await seedCustomer();

			await fixture().settle(
				paybill("QKTOPUP002", customer.reference.toLowerCase(), "250"),
			);

			expect((await moneyState(customer.id)).balance).toBe(25_000);
		}, 60_000);

		test("20 concurrent deliveries of one confirmation credit the balance once", async () => {
			const customer = await seedCustomer();
			const body = paybill("QKTOPUP003", customer.reference, "500");

			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () => fixture().settle({ ...body })),
			);

			expect(results.filter((r) => r.status === "rejected")).toEqual([]);
			expect(await moneyState(customer.id)).toEqual({
				balance: 50_000,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(fixture().kit.adapter)).toEqual([]);
		}, 60_000);

		test.each(["account", "amount"] as const)(
			"a conflicting %s before verification holds the receipt despite a matching pull and replay",
			async (field) => {
				const { ledger, receive, post, kit } = fixture();
				const customer = await seedCustomer();
				const first = paybill("QKCONFL001", customer.reference, "500");
				ledger.set(first.TransID, first);
				const { row, verify } = await receive(first);
				const other =
					field === "account"
						? { ...first, BillRefNumber: "ACC-ZZZZZZZZ" }
						: { ...first, TransAmount: "501" };
				await post(other, "c2bConfirmation", 409);
				await post(first);
				await verify();
				const saved = await kit.internalAdapter.findPaymentReceiptById(row.id);
				expect(saved).toMatchObject({
					status: "NEEDS_REVIEW",
					review_reason: "conflicting_confirmations",
					payment_intent_id: null,
					raw: {
						verification: {
							status: "conflicting",
							reason: "conflicting_confirmations",
						},
					},
				});
				expect(await moneyState(customer.id)).toEqual({
					balance: 0,
					receipts: 1,
					receipt_credits: 0,
					transactions: 0,
				});
			},
			60_000,
		);

		test("a conflicting confirmation cannot reopen a settled receipt", async () => {
			const { settle, post, kit } = fixture();
			const customer = await seedCustomer();
			const body = paybill("QKCONFL002", customer.reference, "500");
			const settled = await settle(body);
			if (!settled?.payment_intent_id)
				throw new Error("Missing settled payment");
			await post({ ...body, TransAmount: "501" }, "c2bConfirmation", 409);
			expect(
				await kit.internalAdapter.findPaymentReceiptById(settled.id),
			).toMatchObject({
				status: "SETTLED",
				payment_intent_id: settled.payment_intent_id,
				amount: 50_000,
			});
			expect(await moneyState(customer.id)).toEqual({
				balance: 50_000,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
		}, 60_000);

		test("credits KES 250,000 and keeps KES 250,001 as an unmatched receipt", async () => {
			const customer = await seedCustomer();

			await fixture().settle(
				paybill("QKTOPUP004", customer.reference, "250000"),
			);
			expect(
				await fixture().settle(
					paybill("QKTOPUP005", customer.reference, "250001"),
				),
			).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });

			expect(await moneyState(customer.id)).toMatchObject({
				balance: 25_000_000,
				receipts: 2,
				receipt_credits: 1,
			});
		}, 60_000);

		test("a payment predating an account cannot fund it", async () => {
			const { kit, settle } = fixture();
			const customer = await seedCustomer();
			await kit.pool.query(
				"update customers set created_at=now() where id=$1",
				[customer.id],
			);
			expect(
				await settle(paybill("QKTOPUP007", customer.reference, "500")),
			).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });
			expect(await moneyState(customer.id)).toMatchObject({
				balance: 0,
				transactions: 0,
			});
		});

		test("an unknown reference stays an unmatched receipt", async () => {
			const customer = await seedCustomer();

			expect(
				await fixture().settle(paybill("QKTOPUP006", "ACC-ZZZZZZZZ", "500")),
			).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });

			expect(await moneyState(customer.id)).toMatchObject({
				balance: 0,
				receipts: 1,
				receipt_credits: 0,
			});
		}, 60_000);
	},
);
