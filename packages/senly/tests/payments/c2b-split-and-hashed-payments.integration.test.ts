import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Concurrent transfers and masked Paybill identities",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		const hash = "e".repeat(64);
		test.each([
			[8, "12.50"],
			[1, "300000"],
		] as const)(
			"preserves all %s distinct non-payable transfers for review",
			async (parts, amount) => {
				const { invoice, settle, kit, counts } = fixture();
				const { number } = await invoice(
					"INV-000001",
					parts === 1 ? 30000000 : 10000,
				);
				const receipts = await Promise.all(
					Array.from({ length: parts }, (_, i) =>
						settle(paybill("QKSPLIT00" + i, number, amount, hash)),
					),
				);
				expect(new Set(receipts.map((r) => r?.id)).size).toBe(parts);
				for (const receipt of receipts)
					expect(receipt).toMatchObject({
						status: "NEEDS_REVIEW",
						payment_intent_id: null,
						amount: Number(amount) * 100,
						currency: "KES",
						payer_is_masked: true,
						normalized_payer_phone_number: null,
					});
				expect(await counts()).toEqual({
					receipts: parts,
					intents: 0,
					paid: 0,
					credits: 0,
					transactions: 0,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
		test("eight simultaneous partial payments pay one invoice once", async () => {
			const { invoice, settle, kit, counts } = fixture();
			const target = await invoice("INV-000001", 80000);
			const deliveries = await Promise.allSettled(
				Array.from({ length: 8 }, (_, i) =>
					settle(paybill("QKSPLIT00" + i, target.number, "100", hash)),
				),
			);
			for (const delivery of deliveries)
				expect(delivery).toMatchObject({
					status: "fulfilled",
					value: {
						status: "SETTLED",
						payer_is_masked: true,
						normalized_payer_phone_number: null,
					},
				});
			expect(
				await kit.internalAdapter.findInvoiceById(target.id),
			).toMatchObject({
				currency: "KES",
				status: "PAID",
				amount_paid: 80000,
				amount_due: 0,
			});
			expect(await counts()).toEqual({
				receipts: 8,
				intents: 8,
				paid: 1,
				credits: 8,
				transactions: 8,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("a partial payment leaves unrelated balance untouched and the last receipt closes the invoice", async () => {
			const { invoice, settle, kit, counts } = fixture();
			const target = await invoice();
			await settle(paybill("QKSPLIT010", target.reference, "90"));
			const first = paybill("QKSPLIT011", target.number, "60", hash);
			await settle(first);
			await settle(first);
			expect(
				await kit.internalAdapter.findInvoiceById(target.id),
			).toMatchObject({
				currency: "KES",
				status: "OPEN",
				amount_paid: 6000,
				amount_due: 4000,
			});
			await settle(paybill("QKSPLIT012", target.number, "40"));
			expect(
				await kit.internalAdapter.findInvoiceById(target.id),
			).toMatchObject({
				currency: "KES",
				status: "PAID",
				amount_paid: 10000,
				amount_due: 0,
			});
			expect(
				(
					await kit.pool.query(
						"select balance::int,currency from customer_balances",
					)
				).rows,
			).toEqual([{ balance: 9000, currency: "KES" }]);
			expect(await counts()).toEqual({
				receipts: 3,
				intents: 3,
				paid: 1,
				credits: 3,
				transactions: 3,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("racing partial payments leave receipts above the remaining due in review", async () => {
			const { invoice, settle, kit, counts } = fixture();
			const target = await invoice();
			const receipts = await Promise.all(
				Array.from({ length: 3 }, (_, i) =>
					settle(paybill("QKSPLIT00" + i, target.number, "60", hash)),
				),
			);
			expect(receipts.map((receipt) => receipt?.status).sort()).toEqual([
				"NEEDS_REVIEW",
				"NEEDS_REVIEW",
				"SETTLED",
			]);
			expect(
				await kit.internalAdapter.findInvoiceById(target.id),
			).toMatchObject({
				currency: "KES",
				status: "OPEN",
				amount_paid: 6000,
				amount_due: 4000,
			});
			expect(await counts()).toEqual({
				receipts: 3,
				intents: 1,
				paid: 0,
				credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test.each([
			"disallowed",
			"later invoice",
			"ambiguous reference",
			"different currency",
			"void invoice",
		] as const)("holds a partial payment for review (%s)", async (reason) => {
			const { invoice, settle, kit, counts, customer } = fixture();
			const target = await invoice(
				reason === "ambiguous reference"
					? (await customer()).account_reference!
					: "INV-000001",
			);
			if (reason === "disallowed")
				await kit.pool.query(
					"update invoices set partial_payments='disallowed'",
				);
			if (reason === "later invoice")
				await kit.pool.query("update invoices set finalized_at=now()");
			if (reason === "different currency")
				await kit.pool.query("update invoices set currency='USD'");
			if (reason === "void invoice")
				await kit.pool.query(
					"update invoices set status='VOID', voided_at=now()",
				);
			expect(
				await settle(paybill("QKSPLIT010", target.number, "60")),
			).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });
			expect(await counts()).toEqual({
				receipts: 1,
				intents: 0,
				paid: 0,
				credits: 0,
				transactions: 0,
			});
		});
		test.each([hash, "2547***678"])(
			"settles one exact invoice despite ten deliveries with MSISDN %s",
			async (payer) => {
				const { invoice, settle, counts, kit } = fixture();
				const { number } = await invoice();
				const body = paybill("QKMASK0001", number, "100", payer);
				await Promise.all(Array.from({ length: 10 }, () => settle(body)));
				expect(await counts()).toEqual({
					receipts: 1,
					paid: 1,
					credits: 1,
					transactions: 1,
					intents: 1,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
		test("neither operator responses nor receipt and event payloads contain a payer hash", async () => {
			const { customer, settle, credit, kit, counts } = fixture();
			const owner = await customer();
			const row = await settle(paybill("QKMASK0002", "UNKNOWN", "100", hash));
			for (let i = 0; i < 2; i++) {
				const result = await credit(row!.id, owner.id);
				expect(result.status).toBe(200);
				expect(JSON.stringify(result.body)).not.toContain(hash);
			}
			expect(await counts()).toMatchObject({ transactions: 1, credits: 1 });
			for (const query of [
				"select * from payment_receipts",
				"select * from events",
				"select * from provider_event_records",
			]) {
				const { rows } = await kit.pool.query(query);
				expect(rows.length).toBeGreaterThan(0);
				expect(JSON.stringify(rows)).not.toContain(hash);
			}
		});
	},
);
