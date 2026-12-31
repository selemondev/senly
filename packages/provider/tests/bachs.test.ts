import { afterEach, expect, test } from "vitest";

import { bachs } from "../src/bachs";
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

const config = {
	BACHS_ACCOUNT_ID: "acct_shop",
	BACHS_API_KEY: "sk_sandbox_shop",
	BACHS_WEBHOOK_SECRET: secret,
};
const money = { amount: 12501, currency: "NGN" } as const;
const completed = "2026-10-10T12:00:00Z";
const url = "https://sandbox-checkout.bachs.io/c/first";
const checkoutId = "chk_first";
const account = {
	id: "acct_shop",
	is_active: true,
	enabled_payment_methods: {
		NGN_CARD: { enabled: true },
		NGN_BANK_TRANSFER: { enabled: true },
	},
};

async function open() {
	const detail = {
		amount: "125.01",
		amount_paid: "125.01",
		currency: "NGN",
		payment_method: "NGN_CARD",
		payment_id: "ch_first",
		reference,
		checkout_id: checkoutId,
		status: "succeeded",
		is_refundable: true,
		completed_at: completed,
	};
	const charge = {
		charge_id: "ch_first",
		organization_id: "acct_shop",
		amount: "125.01",
		currency: "NGN",
		settlement_currency: "NGN",
		status: "succeeded",
		metadata: {},
	};
	const refund = {
		refund_id: "rfnd_first",
		charge_id: "ch_first",
		reference: refundReference,
		requested_amount: "25.01",
		currency: "NGN",
		status: "processing",
		refunded_amount: "0",
	};
	let order: { metadata: object } | undefined;
	const sent: unknown[] = [];
	const registry = await shop(
		bachs({
			channel: ["card", "bank_transfer"],
			checkout: { experience: "provider" },
		}),
		config,
		(path, body) => {
			switch (path) {
				case "GET /v1/accounts/me":
					return Response.json(account);
				case "POST /v1/checkout-sessions": {
					const request: { metadata: object } = JSON.parse(body);
					order = request;
					charge.metadata = request.metadata;
					return Response.json(
						{
							checkout_id: checkoutId,
							reference,
							status: "open",
							checkout_url: url,
						},
						{ status: 201 },
					);
				}
				case "GET /v1/checkout-sessions/chk_first":
					return Response.json({
						checkout_id: checkoutId,
						reference,
						status: "completed",
						currency: "NGN",
						amount: "125.01",
						metadata: charge.metadata,
						charge: {
							payment_id: "ch_first",
							amount: "125.01",
							currency: "NGN",
							status: "succeeded",
						},
					});
				case "GET /v1/payments/ch_first":
					return Response.json(detail);
				case "GET /v1/payments/charges/ch_first":
					return Response.json(charge);
				case "POST /v1/refunds":
					sent.push(JSON.parse(body));
					return Response.json(refund, { status: 201 });
				case "GET /v1/refunds/rfnd_first":
					return Response.json(refund);
				default:
					throw new Error(path);
			}
		},
	);
	const { payments } = registry;
	const payment = await checkout(payments, money);
	expect(await payments.collect(payment, signal)).toMatchObject({
		type: "started",
		providerReference: checkoutId,
		nextAction: { type: "redirect", url },
	});
	const query = () =>
		payments.query({ ...payment, providerReference: checkoutId }, signal);
	async function prepare() {
		const receipt = await query();
		if (receipt.status !== "succeeded") throw new Error("Missing receipt.");
		return payments.refund.prepare({
			payment,
			receipt,
			money: { currency: "NGN", amount: 2501 },
			reference: refundReference,
			idempotencyKey: "return",
		});
	}
	return {
		registry,
		order,
		payments,
		query,
		prepare,
		detail,
		charge,
		sent,
		refund,
	};
}

test("Bachs checks the exact amount and refunds only eligible methods from a grouped checkout", async () => {
	const { order, detail, query, prepare } = await open();
	expect(order).toMatchObject({
		pricing: { amount: "125.01", currency: "NGN" },
		payment_method_types: ["NGN_CARD", "NGN_BANK_TRANSFER"],
	});
	detail.amount_paid = "125.00";
	expect((await query()).status).toBe("review");
	detail.amount_paid = "125.01";
	detail.payment_method = "NGN_BANK_TRANSFER";
	expect(await query()).toMatchObject({
		status: "succeeded",
		money,
		channel: "bank_transfer",
		refundable: false,
	});
	expect(await prepare()).toMatchObject({
		type: "refused",
		error: { code: "REFUND_UNAVAILABLE" },
	});
	detail.payment_method = "NGN_OPAY";
	expect((await query()).status).toBe("review");
});

test("Bachs rejects foreign accounts and altered webhook bytes before issuing a refund hint", async () => {
	const { registry } = await open();
	const event = {
		id: "evt_first",
		type: "refund.paid",
		organization_id: "acct_shop",
		data: { refund_id: "rfnd_first", reference: refundReference },
	};
	const raw = JSON.stringify(event);
	const headers = { "x-bachs-signature-v2": signature(raw) };
	expect(await webhook(registry, raw, headers)).toMatchObject({
		type: "event",
		event: {
			reference: refundReference,
			evidence: "rfnd_first",
			facts: [{ type: "refund_hint", providerReference: "rfnd_first" }],
		},
	});
	expect((await webhook(registry, raw + " ", headers)).type).toBe("untrusted");
	const foreign = JSON.stringify({
		...event,
		organization_id: "acct_elsewhere",
	});
	expect(
		await webhook(registry, foreign, {
			"x-bachs-signature-v2": signature(foreign),
		}),
	).toMatchObject({ type: "event", event: { eventId: null, facts: [] } });
});

test("Bachs verifies settlement currency before refunding and checks the returned amount", async () => {
	const { prepare, charge, payments, sent, refund } = await open();
	const plan = await prepare();
	if (plan.type !== "ready") throw new Error("Missing refund attempt.");
	charge.settlement_currency = "USD";
	expect((await payments.refund.send(plan.attempt, signal)).type).toBe(
		"refused",
	);
	expect(sent).toHaveLength(0);
	charge.settlement_currency = "NGN";
	expect(await payments.refund.send(plan.attempt, signal)).toMatchObject({
		type: "started",
		providerReference: "rfnd_first",
	});
	expect(sent[0]).toMatchObject({
		charge_id: "ch_first",
		amount: "25.01",
		fee_bearer: "org",
	});
	const check = () =>
		payments.refund.query(
			{ ...plan.attempt, providerReference: "rfnd_first" },
			signal,
		);
	expect((await check()).status).toBe("pending");
	Object.assign(refund, {
		status: "success",
		completed_at: completed,
		refunded_amount: "25.00",
	});
	expect((await check()).status).toBe("review");
	refund.refunded_amount = "25.01";
	expect(await check()).toMatchObject({
		status: "succeeded",
		transactionId: "rfnd_first",
		money: { currency: "NGN", amount: 2501 },
	});
});
