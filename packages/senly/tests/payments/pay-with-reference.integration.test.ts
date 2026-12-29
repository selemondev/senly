import { setDefaultTimeout } from "bun:test";

import { createProviderRegistry, definePaymentProvider } from "@senly/provider";
import { money } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Paybill invoice instructions and observed transfers",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each(["100", "101", "99"] as const)(
			"a KES %s receipt on a KES 100 invoice credits only the accepted amount once",
			async (amount) => {
				const { invoice, settle, post, counts, kit } = fixture();
				const target = await invoice();
				const body = paybill("QKREFER001", target.number, amount);
				await post(body, "c2bValidation");
				const row = await settle(body);
				await post(body);
				const paid = amount === "100" ? 1 : 0;
				const accepted = amount === "101" ? 0 : 1;
				expect(row?.status).toBe(accepted ? "SETTLED" : "NEEDS_REVIEW");
				expect(await counts()).toEqual({
					receipts: 1,
					intents: accepted,
					credits: accepted,
					transactions: accepted,
					paid,
				});
				expect(
					await kit.internalAdapter.findInvoiceByNumber(target.number),
				).toMatchObject({
					status: paid ? "PAID" : "OPEN",
					amount_due: amount === "99" ? 100 : paid ? 0 : 10000,
					currency: "KES",
				});
			},
		);
		test.each(["VOID", "PAID", "DRAFT"] as const)(
			"refuses to settle a previously open %s invoice even with an exact independent receipt",
			async (status) => {
				const { invoice, receive, ledger, counts, kit } = fixture();
				const target = await invoice();
				const body = paybill("QKREFER002", target.number);
				ledger.set(body.TransID, body);
				const { row, verify } = await receive(body);
				await kit.pool.query("update invoices set status=$1 where id=$2", [
					status,
					target.id,
				]);
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(
					await kit.internalAdapter.findPaymentReceiptById(row.id),
				).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });
				expect(await counts()).toMatchObject({
					receipts: 1,
					intents: 0,
					credits: 0,
					transactions: 0,
				});
			},
		);
		test("a provider can issue a bill reference without an STK prompt or a phone number", async () => {
			const { invoice, settle, counts } = fixture();
			const target = await invoice();
			const account = "600000";
			const expiresAt = new Date(Date.now() + 300000);
			const provider = definePaymentProvider({
				id: "deposit",
				name: "Paybill",
				version: 1,
				methods: {
					deposit: {
						name: "Deposit",
						type: "bank_transfer",
						network: "mpesa",
						currencies: ["KES"],
						flow: "PAYER_TRANSFER",
					},
				},
				create() {
					return {
						account,
						observe: {
							async prepare({ money }) {
								return {
									type: "pay_with_reference",
									money,
									account,
									network: "mpesa",
									reference: target.number,
									expiresAt,
								};
							},
							async scan() {
								return { cursor: "done", transfers: [] };
							},
						},
					};
				},
			});
			const registry = await createProviderRegistry({
				providers: { deposit: provider() },
				baseURL: "https://merchant.example/api",
				mode: "test",
			});
			try {
				const choice = {
					sessionId: "cs_1",
					reference: "order-001",
					idempotencyKey: "idempotent-01",
					money: money(10000, "KES"),
					payer: {},
				};
				const option = registry.payments.options(choice)[0]!;
				const plan = await registry.payments.prepare({
					...choice,
					optionId: option.id,
				});
				if (
					plan.type !== "waiting_for_transfer" ||
					plan.action.type !== "pay_with_reference"
				)
					throw new Error("Missing payment instructions");
				expect(plan).toMatchObject({
					matchKeys: [target.number],
					action: {
						account,
						expiresAt,
						reference: target.number,
						money: choice.money,
					},
				});
				expect(await counts()).toMatchObject({
					receipts: 0,
					intents: 0,
					transactions: 0,
				});
				expect(
					await settle(paybill("QKREFER003", plan.action.reference)),
				).toMatchObject({ status: "SETTLED" });
				expect(await counts()).toEqual({
					receipts: 1,
					intents: 1,
					paid: 1,
					transactions: 1,
					credits: 1,
				});
			} finally {
				await registry.shutdown();
			}
		});
	},
);
