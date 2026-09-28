/**
 * The checkout session writes. The lane's own edges, pure: the exact body
 * and header create sends, the path alone for expire, and what each refuses
 * before any callable.
 */
import { describe, expect, it } from "vitest";

import type { CheckoutSessionSummary } from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import {
	createCheckoutSession,
	expireCheckoutSession,
} from "../src/lanes/domain/write";
import type {
	CheckoutSessionSummaryOf,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const SESSION_ID = "cs_0199a0a0-0000-7000-8000-000000000030";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000031";
const PRICE_ID = "price_0199a0a0-0000-7000-8000-000000000032";

const BODY = {
	customerId: CUSTOMER_ID,
	lineItems: [{ priceId: PRICE_ID, quantity: 2 }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	idempotencyKey: "studio-7f3a",
};

/** The row the lane reads back after a write. */
const summary: CheckoutSessionSummary = {
	id: SESSION_ID,
	customerId: CUSTOMER_ID,
	customerName: "Ada Lovelace",
	customerEmail: "ada@example.com",
	mode: "PAYMENT",
	status: "OPEN",
	pastExpiry: false,
	amount: 3_000,
	currency: "KES",
	itemCount: 1,
	linkUrl: null,
	paymentIntentId: null,
	subscriptionId: null,
	expiresAt: "2023-11-15T00:13:20.000Z",
	completedAt: null,
	createdAt: "2023-11-14T22:13:20.000Z",
};

const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await pending;
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the write to reject, but it resolved");
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step = "checkout.sessions.create" | "checkout.sessions.expire" | "summary";

/**
 * A callable tree whose checkout callables record each call in order and
 * answer from `answers`, and a summary reader that records its reads in the
 * same log. A step with no answer fails the case.
 */
const checkoutApi = (
	answers: Partial<Record<Exclude<Step, "summary">, DomainWriteCallable>>,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "summary">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: {
			sessions: {
				create: record("checkout.sessions.create"),
				expire: record("checkout.sessions.expire"),
			},
		},
	};
	const summaryOf: CheckoutSessionSummaryOf = async (sessionId) => {
		calls.push({ op: "summary", context: { params: { id: sessionId } } });
		return summary;
	};
	return {
		api,
		summaryOf,
		calls,
		ops: () => calls.map((call) => call.op),
		sent: () => calls.find((call) => call.op !== "summary")?.context,
	};
};

describe("checkout session writes", () => {
	it("creates a payment session with the key as a header and no link config without a base", async () => {
		const { api, summaryOf, sent, calls } = checkoutApi({
			"checkout.sessions.create": async () => ({ id: SESSION_ID }),
		});
		expect(await createCheckoutSession(api, BODY, summaryOf)).toEqual(summary);
		expect(sent()).toEqual({
			body: {
				mode: "PAYMENT",
				customer_id: CUSTOMER_ID,
				line_items: [{ price_id: PRICE_ID, quantity: 2 }],
				success_url: "/checkout/success",
				cancel_url: "/checkout/cancel",
			},
			headers: { "idempotency-key": "studio-7f3a" },
		});
		expect(calls.map((call) => [call.op, call.context?.params?.id])).toEqual([
			["checkout.sessions.create", undefined],
			["summary", SESSION_ID],
		]);
	});

	it("sends the link base as checkout.base_url only when one is given", async () => {
		const { api, summaryOf, sent } = checkoutApi({
			"checkout.sessions.create": async () => ({ id: SESSION_ID }),
		});
		await createCheckoutSession(
			api,
			{ ...BODY, linkBaseUrl: "https://pay.example.co.ke" },
			summaryOf,
		);
		expect(sent()?.body).toMatchObject({
			checkout: { base_url: "https://pay.example.co.ke" },
		});
	});

	it("expires by the path id alone", async () => {
		const { api, summaryOf, sent, ops } = checkoutApi({
			"checkout.sessions.expire": async () => ({ id: SESSION_ID }),
		});
		await expireCheckoutSession(api, SESSION_ID, summaryOf);
		expect(sent()).toEqual({ params: { id: SESSION_ID } });
		expect(ops()).toEqual(["checkout.sessions.expire", "summary"]);
	});

	it("refuses a bad body and a malformed id before any callable", async () => {
		const { api, summaryOf, calls } = checkoutApi({});
		expect(
			(
				await rejection(
					createCheckoutSession(api, { ...BODY, lineItems: [] }, summaryOf),
				)
			).code,
		).toBe("invalid_input");
		expect(
			(await rejection(expireCheckoutSession(api, "cs_nope", summaryOf))).code,
		).toBe("unknown_checkout_session");
		expect(calls).toEqual([]);
	});
});
