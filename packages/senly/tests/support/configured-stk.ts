import { expect } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";

import { requestPrompt } from "../payments/attempt-dual-write/callback-fixture";
import { AMOUNT } from "../payments/attempt-dual-write/configured-stk";
import {
	stkCallbackBody,
	type StkHarness,
} from "../payments/attempt-dual-write/stk-harness";

export async function prompt(
	h: StkHarness,
	receipt: string,
	phone = "+254712345678",
) {
	const reference = "ws_CO_" + receipt;
	const id = await requestPrompt(h, phone, reference);
	const attempt = (await h.attemptsOf(id))[0]!;
	const url = h.callbackUrl();
	const success = () => stkCallbackBody(reference, 0, phone, receipt);
	const notify = (body = success()) => h.deliverStkCallback(body, url);
	const accept = async (body = success()) => {
		const response = await notify(body);
		expect(await response.json()).toMatchObject({ ResultCode: 0 });
	};
	const check = () =>
		handleAttemptCheck({ attempt_id: attempt.id, network: "mpesa" }, h.deps);
	const attempts = () => h.attemptsOf(id);
	const receipts = (): ReturnType<StkHarness["db"]["select"]> =>
		h.db.select("payment_receipts", { payment_intent_id: stripPrefix(id) });
	const verifyCapture = async () => {
		expect(await h.intentOf(id)).toMatchObject({
			status: "SUCCEEDED",
			amount_received: AMOUNT,
			currency: "KES",
		});
		expect(await receipts()).toMatchObject([
			{
				provider_transaction_id: receipt,
				provider: "daraja",
				network: "mpesa",
				status: "SETTLED",
				currency: "KES",
				payment_reference: attempt.reference,
			},
		]);
		expect(
			await h.db.select("ledger_entries", {
				source_type: "payment_intent",
				source_id: stripPrefix(id),
				currency: "KES",
				direction: "DEBIT",
				account: "PROVIDER_CLEARING",
			}),
		).toHaveLength(1);
		expect(
			await h.db.select("events", {
				object_id: stripPrefix(id),
				type: "payment_intent.succeeded",
			}),
		).toHaveLength(1);
		const transactions = await h.db.select("transactions", {
			payment_intent_id: stripPrefix(id),
		});
		expect(transactions).toMatchObject([
			{
				provider_reference: receipt,
				currency: "KES",
				status: "COMPLETED",
				type: "PAYMENT",
			},
		]);
		expect(Number(transactions[0]!.amount)).toBe(AMOUNT);
		expect(
			await h.db.select("events", {
				object_id: transactions[0]!.id,
				type: "transaction.created",
			}),
		).toHaveLength(1);
		expect(await checkLedgerConservation(h.db.adapter)).toEqual([]);
	};
	return {
		id,
		receipt,
		reference,
		phone,
		attempt,
		url,
		success,
		accept,
		notify,
		check,
		attempts,
		receipts,
		verifyCapture,
	};
}
