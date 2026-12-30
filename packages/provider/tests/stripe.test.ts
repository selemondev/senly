import { afterEach, expect, test } from "vitest";

import { stripe } from "../src/stripe";
import {
	checkout,
	closeShops,
	reference,
	refundReference,
	secret,
	shop,
	signal,
	signature,
	webhook,
} from "./hosted";

afterEach(closeShops);

const account = "acct_shop";
const config = {
	STRIPE_ACCOUNT_ID: account,
	STRIPE_SECRET_KEY: "sk_test_shop",
	STRIPE_WEBHOOK_SECRET: secret,
	STRIPE_SUCCESS_URL: "https://shop.example/paid",
	STRIPE_CANCEL_URL: "https://shop.example/cancel",
};
const money = { amount: 1250, currency: "USD" } as const;
const created = 1791633600;

async function open() {
	const metadata = {
		senly_account: account,
		senly_registration: "stripe",
		senly_reference: reference,
		senly_scope: "",
	};
	const session = {
		object: "checkout.session",
		id: "cs_test_first",
		mode: "payment",
		client_reference_id: reference,
		livemode: false,
		amount_total: 1250,
		currency: "usd",
		metadata,
	};
	const charge = {
		object: "charge",
		id: "ch_first",
		payment_intent: "pi_first",
		livemode: false,
		status: "succeeded",
		paid: true,
		captured: true,
		payment_method_details: { type: "card" },
		disputed: false,
		refunded: false,
		amount_refunded: 0,
		amount_captured: 1250,
		currency: "usd",
		created,
	};
	const intent = {
		object: "payment_intent",
		id: "pi_first",
		status: "succeeded",
		livemode: false,
		metadata,
		currency: "usd",
		amount_received: 1250,
		latest_charge: charge,
	};
	const refund = {
		object: "refund",
		id: "re_first",
		payment_intent: "pi_first",
		amount: 250,
		currency: "usd",
		created,
		status: "pending",
		metadata: { ...metadata, senly_reference: refundReference },
	};
	const url = "https://checkout.stripe.com/c/pay/cs_test_first";
	let form = new URLSearchParams();
	const refunds: URLSearchParams[] = [];
	const registry = await shop(stripe(), config, (path, body) => {
		switch (path.split("?")[0]) {
			case "GET /v1/account":
				return Response.json({
					object: "account",
					id: account,
					charges_enabled: true,
				});
			case "POST /v1/checkout/sessions":
				form = new URLSearchParams(body);
				metadata.senly_scope = form.get("metadata[senly_scope]") ?? "";
				return Response.json({
					...session,
					url,
					status: "open",
					payment_status: "unpaid",
				});
			case "GET /v1/checkout/sessions/cs_test_first":
				return Response.json({
					...session,
					status: "complete",
					payment_status: "paid",
					payment_intent: intent,
				});
			case "GET /v1/payment_intents/pi_first":
				return Response.json(intent);
			case "POST /v1/refunds":
				refunds.push(new URLSearchParams(body));
				refund.metadata.senly_scope = metadata.senly_scope;
				return Response.json(refund);
			case "GET /v1/refunds/re_first":
				return Response.json(refund);
			default:
				throw new Error(path);
		}
	});
	const { payments } = registry;
	const payment = await checkout(payments, money);
	expect(await payments.collect(payment, signal)).toMatchObject({
		type: "started",
		providerReference: "cs_test_first",
		nextAction: { type: "redirect", url },
	});
	const query = () =>
		payments.query(
			{ ...payment, providerReference: null, evidence: ["cs_test_first"] },
			signal,
		);
	return {
		registry,
		payments,
		payment,
		session,
		charge,
		form,
		refunds,
		refund,
		query,
	};
}

test("Stripe reconciles a lost response only with the matching captured card charge", async () => {
	const { form, charge, query } = await open();
	expect(form.get("line_items[0][price_data][unit_amount]")).toBe("1250");
	expect(form.get("adaptive_pricing[enabled]")).toBe("false");
	expect(await query()).toMatchObject({
		status: "succeeded",
		transactionId: "pi_first",
		money,
	});
	charge.amount_captured = 1249;
	expect((await query()).status).toBe("review");
	charge.amount_captured = 1250;
	charge.payment_intent = "pi_other";
	expect((await query()).status).toBe("review");
});

test("Stripe uses authenticated session hints and rejects stale or altered payloads", async () => {
	const { registry, session } = await open();
	const raw = JSON.stringify({
		object: "event",
		id: "evt_first",
		type: "checkout.session.completed",
		livemode: false,
		data: { object: session },
	});
	const headers = { "stripe-signature": signature(raw) };
	expect(await webhook(registry, raw, headers, 300)).toMatchObject({
		type: "event",
		event: {
			reference,
			evidence: "cs_test_first",
			facts: [{ type: "attempt_hint", providerReference: "cs_test_first" }],
		},
	});
	expect((await webhook(registry, raw, headers, 301)).type).toBe("untrusted");
	expect((await webhook(registry, raw + " ", headers)).type).toBe("untrusted");
});

test("Stripe checks the unrefunded balance and binds the refund to its PaymentIntent", async () => {
	const { charge, refunds, refund, query, payment, payments } = await open();
	const receipt = await query();
	if (receipt.status !== "succeeded") throw new Error("Missing receipt.");
	const plan = await payments.refund.prepare({
		payment,
		receipt,
		reference: refundReference,
		idempotencyKey: "return",
		money: { currency: "USD", amount: 250 },
	});
	if (plan.type !== "ready") throw new Error("Missing refund attempt.");
	charge.amount_refunded = 1001;
	expect((await payments.refund.send(plan.attempt, signal)).type).toBe(
		"refused",
	);
	expect(refunds).toHaveLength(0);
	charge.amount_refunded = 1000;
	expect(await payments.refund.send(plan.attempt, signal)).toMatchObject({
		type: "started",
		providerReference: "re_first",
	});
	expect(refunds[0]?.get("amount")).toBe("250");
	expect(refunds[0]?.get("payment_intent")).toBe("pi_first");
	const check = () =>
		payments.refund.query(
			{ ...plan.attempt, providerReference: "re_first" },
			signal,
		);
	expect((await check()).status).toBe("pending");
	refund.status = "succeeded";
	expect(await check()).toMatchObject({
		status: "succeeded",
		transactionId: "re_first",
		money: { currency: "USD", amount: 250 },
	});
	refund.payment_intent = "pi_other";
	expect((await check()).status).toBe("review");
});
