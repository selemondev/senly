import { afterEach, expect, test } from "vitest";

import { flutterwave } from "../src/flutterwave";
import {
	checkout,
	closeShops,
	reference,
	refundReference,
	secret,
	shop,
	signal,
	webhook,
} from "./hosted";

afterEach(closeShops);

const config = {
	FLUTTERWAVE_ACCOUNT_ID: "123",
	FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-shop-X",
	FLUTTERWAVE_WEBHOOK_SECRET: secret,
	FLUTTERWAVE_REDIRECT_URL: "https://shop.example/return",
};
const link = "https://checkout.flutterwave.com/v3/hosted/pay/first";
const created_at = "2026-10-10T12:00:00Z";
const money = { currency: "NGN", amount: 20001 } as const;

async function open() {
	const transaction = {
		id: 42,
		account_id: 123,
		tx_ref: "",
		flw_ref: "FLW-first",
		status: "successful",
		payment_type: "bank_transfer",
		currency: "NGN",
		amount: 200.01,
		charged_amount: 200.01,
		created_at,
	};
	const refund = {
		id: 75,
		account_id: 123,
		flw_ref: "FLW-first",
		amount_refunded: 100,
		currency: "NGN",
		status: "completed",
		comments: "",
		destination: "payment_source",
		created_at,
	};
	const sent: unknown[] = [];
	let order: unknown;
	const registry = await shop(
		flutterwave({
			channel: ["card", "bank_transfer"],
			checkout: { experience: "provider" },
		}),
		config,
		(path, body) => {
			function success(
				data: { link: string } | typeof transaction | typeof refund,
			) {
				return Response.json({ status: "success", data });
			}
			switch (path) {
				case "POST /v3/payments": {
					const request: { tx_ref: string } = JSON.parse(body);
					transaction.tx_ref = request.tx_ref;
					order = request;
					return success({ link });
				}
				case "GET /v3/transactions/42/verify":
					return success(transaction);
				case "POST /v3/transactions/42/refund": {
					const request: { comments: string } = JSON.parse(body);
					sent.push(request);
					refund.comments = request.comments;
					return success(refund);
				}
				case "GET /v3/refunds/75":
					return success(refund);
				case "GET /v3/refunds?flw_ref=FLW-first&page=1":
				case "GET /v3/refunds?flw_ref=FLW-first&page=2": {
					const first = path.endsWith("=1");
					return Response.json({
						status: "success",
						meta: {
							page_info: {
								total: 2,
								current_page: first ? 1 : 2,
								total_pages: 2,
								page_size: 1,
							},
						},
						data: [
							first ? { ...refund, id: 74, comments: "previous" } : refund,
						],
					});
				}
				default:
					throw new Error(path);
			}
		},
	);
	const { payments } = registry;
	const payment = await checkout(payments, money);
	const started = await payments.collect(payment, signal);
	expect(started).toMatchObject({
		type: "started",
		providerReference: transaction.tx_ref,
		nextAction: { type: "redirect", url: link },
	});
	const query = () =>
		payments.query(
			{ ...payment, providerReference: transaction.tx_ref, evidence: ["42"] },
			signal,
		);
	async function prepare(amount: number) {
		const receipt = await query();
		if (receipt.status !== "succeeded") throw new Error("Missing receipt.");
		const plan = await payments.refund.prepare({
			payment,
			receipt,
			money: { currency: "NGN", amount },
			reference: refundReference,
			idempotencyKey: "return",
		});
		if (plan.type !== "ready") throw new Error("Missing refund attempt.");
		return plan.attempt;
	}
	return {
		order,
		registry,
		transaction,
		payments,
		query,
		prepare,
		sent,
		refund,
	};
}

test("Flutterwave verifies a callback against the account, amount and original method", async () => {
	const { order, registry, transaction, query } = await open();
	expect(order).toMatchObject({
		amount: "200.01",
		currency: "NGN",
		payment_options: "card, banktransfer",
	});
	const raw = JSON.stringify({ event: "charge.completed", data: transaction });
	expect(
		(await webhook(registry, raw, { "verif-hash": "incorrect" })).type,
	).toBe("untrusted");
	expect(await webhook(registry, raw, { "verif-hash": secret })).toMatchObject({
		type: "event",
		event: {
			reference,
			evidence: "42",
			facts: [{ type: "attempt_hint", providerReference: transaction.tx_ref }],
		},
	});
	transaction.account_id = 124;
	expect((await query()).status).toBe("review");
	transaction.account_id = 123;
	transaction.charged_amount = 200;
	expect((await query()).status).toBe("review");
	transaction.charged_amount = 200.01;
	transaction.payment_type = "card";
	expect(await query()).toMatchObject({
		status: "succeeded",
		transactionId: "42",
		money,
		channel: "card",
		refundable: false,
	});
});

test("Flutterwave applies the NGN minimum and waits for disbursement to the original bank account", async () => {
	const { registry, payments, prepare, sent, refund } = await open();
	expect((await payments.refund.send(await prepare(9999), signal)).type).toBe(
		"refused",
	);
	expect(sent).toHaveLength(0);
	const attempt = await prepare(10000);
	expect(await payments.refund.send(attempt, signal)).toMatchObject({
		type: "started",
		providerReference: "75",
	});
	expect(sent[0]).toMatchObject({
		amount: 100,
		callbackurl: registry.callbacks[0]!.url,
	});
	const check = (providerReference: string | null) =>
		payments.refund.query({ ...attempt, providerReference }, signal);
	expect((await check("75")).status).toBe("pending");
	refund.status = "completed-momo";
	expect((await check("75")).status).toBe("review");
	refund.status = "completed-bank-transfer";
	expect(await check(null)).toMatchObject({
		status: "succeeded",
		transactionId: "75",
		originalTransactionId: "42",
		money: { amount: 10000, currency: "NGN" },
	});
	refund.flw_ref = "another";
	expect((await check("75")).status).toBe("review");
});
