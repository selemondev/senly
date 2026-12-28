import { PaymentIntentStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { redisUnavailableReason } from "@/test-support/redis-harness";

import {
	callbackFixture,
	expectNoCapture,
	requestPrompt,
} from "../payments/attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "../payments/attempt-dual-write/stk-harness";

const mysql = MIGRATED_ENGINES.filter((engine) => engine !== "postgres:16");
const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(unavailable !== null).each(mysql)(
	"STK callback delivery on %s",
	(engine) => {
		const merchant = callbackFixture(engine);

		async function prompt(phone: string, receipt: string) {
			const h = merchant();
			const reference = "ws_CO_" + receipt;
			const id = await requestPrompt(h, phone, reference);
			const deliver = async (code: 0 | 1032, count = 1) => {
				h.queryResults.set(reference, String(code));
				const body = stkCallbackBody(reference, code, phone, receipt);
				await Promise.all(
					Array.from({ length: count }, () => h.deliverStkCallback(body)),
				);
			};
			const expectPayment = async (
				status: PaymentIntentStatus,
				receiptStatus: "SETTLED" | "NEEDS_REVIEW",
			) => {
				expect((await h.intentOf(id)).status).toBe(status);
				const owner = { payment_intent_id: stripPrefix(id) };
				expect(await h.db.select("payment_receipts", owner)).toMatchObject([
					{
						status: receiptStatus,
						amount: 150000,
						currency: "KES",
						provider_transaction_id: receipt,
					},
				]);
				expect(
					await h.db.select("provider_event_records", {
						...owner,
						event_type: "provider.payment",
					}),
				).toHaveLength(1);
				if (receiptStatus === "NEEDS_REVIEW") {
					await expectNoCapture(h, id);
				} else {
					const entries = await h.db.select("ledger_entries", {
						source_type: "payment_intent",
						source_id: stripPrefix(id),
					});
					expect(new Set(entries.map((row) => row.entry_group_id)).size).toBe(
						1,
					);
					expect(
						entries
							.map((row) => [
								row.account,
								row.direction,
								row.currency,
								Number(row.amount),
							])
							.sort(),
					).toEqual([
						["PROVIDER_CLEARING", "DEBIT", "KES", 150000],
						["REVENUE", "CREDIT", "KES", 150000],
					]);
				}
				expect(await checkLedgerConservation(h.db.adapter)).toEqual([]);
			};
			return { h, id, reference, deliver, expectPayment };
		}

		test("25 concurrent success callbacks settle one intent with one balanced ledger group", async () => {
			const { deliver, expectPayment } = await prompt(
				"+254711331001",
				"TKMYSQL001",
			);
			await deliver(0, 25);
			await expectPayment(PaymentIntentStatus.SUCCEEDED, "SETTLED");
		});

		test("a customer cancellation fails one attempt and repeated callbacks leave the intent ready to retry", async () => {
			const { h, id, reference, deliver } = await prompt(
				"+254711331002",
				"TKMYSQL002",
			);
			await deliver(1032);
			const failed = await h.intentOf(id);
			expect(failed.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			await deliver(1032, 10);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "FAILED", provider_reference: reference, receipt_id: null },
			]);
			expect(await h.intentOf(id)).toEqual(failed);
			await expectNoCapture(h, id);
		});

		test("success after merchant cancellation saves one receipt for review without reopening the intent", async () => {
			const { h, id, deliver, expectPayment } = await prompt(
				"+254711331003",
				"TKMYSQL003",
			);
			await h.cancel(id);
			await deliver(0);
			await expectPayment(PaymentIntentStatus.CANCELED, "NEEDS_REVIEW");
		});

		test("five concurrent success callbacks after failure retain one receipt for review without capturing", async () => {
			const { h, id, deliver, expectPayment } = await prompt(
				"+254711331004",
				"TKMYSQL004",
			);
			await deliver(1032);
			expect((await h.intentOf(id)).status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			await deliver(0, 5);
			await expectPayment(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
				"NEEDS_REVIEW",
			);
		});

		test("failure after settlement leaves one successful payment and its ledger unchanged", async () => {
			const { deliver, expectPayment } = await prompt(
				"+254711331005",
				"TKMYSQL005",
			);
			await deliver(0);
			await deliver(1032);
			await expectPayment(PaymentIntentStatus.SUCCEEDED, "SETTLED");
		});
	},
);
