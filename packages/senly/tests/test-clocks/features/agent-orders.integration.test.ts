// An agent order on a test clock pays through the real checkout route, worker and simulator callback.
import {
	AgentOrderStatus,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

const JAN_1_2030 = new Date("2030-01-01T00:00:00Z");
const DAY = 86_400;
const orderEventData = z.object({
	agent_order: z.object({ status: z.string() }),
});

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type RequestBody = { [key: string]: Json };
type Row = { id: string };
type AgentOrder = Row & {
	status: string;
	total_amount: number;
	approval_expires_at: number;
	checkout_session_id: string | null;
	payment_intent_id: string | null;
};
type CheckoutSession = Row & {
	status: string;
	payment_intent_id: string | null;
	completed_at: number | null;
};
type PaymentIntent = Row & {
	status: string;
	amount: number;
	test_clock_id: string | null;
};

describe.skipIf(skip !== null)("agent orders on a test clock", () => {
	let app: TestClockApp;

	beforeAll(async () => {
		app = await createTestClockApp();
	}, 120_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const ok = async <T = Row>(
		method: string,
		path: string,
		body?: RequestBody,
	) => {
		const result = await app.request<T>(method, path, body);
		expect(
			result.status,
			`${method} ${path}: ${JSON.stringify(result.json)}`,
		).toBeLessThan(300);
		return result.json;
	};

	it("takes an agent order from checkout through payment to fulfilled", async () => {
		const clock = await app.clock("agent orders", JAN_1_2030);
		const frozenTime = clock.frozen_time;
		const customer = await app.customer(clock.id, "254708000001");
		const paymentMethod = await ok("POST", "/payment_methods", {
			customer_id: customer.id,
			phone_number: "+254708000001",
			provider: PaymentProviders.DARAJA,
		});

		const product = await ok("POST", "/products", {
			name: "Agent bundle",
			type: Product.SERVICE,
		});
		const price = await ok("POST", "/prices", {
			product_id: product.id,
			unit_amount: 2_500,
			currency: Currency.KES,
			type: Price.ONE_TIME,
		});
		const benefit = await ok("POST", "/benefits", {
			type: "CUSTOM",
			name: "Agent bundle access",
			slug: `agent-bundle-${crypto.randomUUID().slice(0, 8)}`,
		});
		await ok("POST", `/products/${product.id}/benefits`, {
			benefit_id: benefit.id,
		});

		const identity = await ok("POST", "/agents/identities", {
			name: "Shopping agent",
		});
		const policy = await ok("POST", "/agents/policies", {
			agent_identity_id: identity.id,
			name: "Up to KES 100",
			max_amount: 10_000,
		});
		const quote = await ok<Row & { total_amount: number }>(
			"POST",
			"/agents/quotes",
			{
				agent_identity_id: identity.id,
				customer_id: customer.id,
				authorization_policy_id: policy.id,
				line_items: [{ price_id: price.id, quantity: 2 }],
			},
		);
		expect(quote.total_amount).toBe(5_000);

		const order = await ok<AgentOrder>("POST", "/agents/orders", {
			quote_id: quote.id,
		});
		expect(order.status).toBe(AgentOrderStatus.REQUIRES_APPROVAL);
		// The default 1440-minute approval window runs from the clock's time, not the wall clock.
		expect(order.approval_expires_at).toBe(frozenTime + DAY);

		const approved = await ok<AgentOrder>(
			"POST",
			`/agents/orders/${order.id}/approve`,
			{ approved_by_type: "human", approved_by_id: "operator-1" },
		);
		expect(approved.status).toBe(AgentOrderStatus.APPROVED);

		const checkout = await ok<{
			order: AgentOrder;
			checkout_session: CheckoutSession;
		}>("POST", `/agents/orders/${order.id}/checkout_session`, {
			payment_method_id: paymentMethod.id,
			success_url: "/success",
			cancel_url: "/cancel",
		});
		expect(checkout.order.status).toBe(AgentOrderStatus.CHECKOUT_CREATED);
		const paymentIntentId = checkout.order.payment_intent_id ?? "";
		expect(paymentIntentId).not.toBe("");
		expect(checkout.checkout_session.payment_intent_id).toBe(paymentIntentId);

		const confirmed = await ok<PaymentIntent>(
			"POST",
			`/payment_intents/${paymentIntentId}/confirm`,
			{},
		);
		expect(confirmed.status).toBe(PaymentIntentStatus.PROCESSING);

		const fulfilled = await app.waitFor(
			() => ok<AgentOrder>("GET", `/agents/orders/${order.id}`),
			(row) => row.status === AgentOrderStatus.COMPLETED,
		);
		expect(fulfilled.payment_intent_id).toBe(paymentIntentId);

		const intent = await ok<PaymentIntent>(
			"GET",
			`/payment_intents/${paymentIntentId}`,
		);
		expect(intent).toMatchObject({
			status: PaymentIntentStatus.SUCCEEDED,
			amount: 5_000,
			test_clock_id: clock.id,
		});

		const session = await ok<CheckoutSession>(
			"GET",
			`/checkout/sessions/${checkout.checkout_session.id}`,
		);
		expect(session.status).toBe(CheckoutSessionStatus.COMPLETE);
		expect(session.completed_at).toBe(frozenTime);

		const grants = await app.waitFor(
			async () =>
				(
					await app.database.pool.query<{
						status: string;
						payment_intent_id: string | null;
					}>(
						"select status, payment_intent_id from benefit_grants where customer_id = $1 and benefit_id = $2",
						[stripPrefix(customer.id), stripPrefix(benefit.id)],
					)
				).rows,
			(rows) => rows.some((row) => row.status === "GRANTED"),
		);
		expect(grants).toEqual([
			{ status: "GRANTED", payment_intent_id: stripPrefix(paymentIntentId) },
		]);

		const orderEvents = (await app.events("agent_order.updated")).filter(
			(event) => event.object_id === stripPrefix(order.id),
		);
		const orderStatuses = orderEvents.map(
			(event) => orderEventData.parse(event.data).agent_order.status,
		);
		expect(orderStatuses).toContain(AgentOrderStatus.COMPLETED);
		const sessionEvents = (
			await app.events("checkout_session.completed")
		).filter(
			(event) => event.object_id === stripPrefix(checkout.checkout_session.id),
		);
		expect(sessionEvents).toHaveLength(1);

		const { rows: ledger } = await app.database.pool.query<{
			direction: string;
			amount: string;
		}>(
			"select direction, sum(amount)::text as amount from ledger_entries where source_id in ($1, $2) group by direction",
			[paymentIntentId, stripPrefix(paymentIntentId)],
		);
		expect(
			Object.fromEntries(
				ledger.map((row) => [row.direction, Number(row.amount)]),
			),
		).toEqual({ DEBIT: 5_000, CREDIT: 5_000 });
		expect(await app.ledgerViolations()).toEqual([]);
		expect(app.safaricomCalls()).toHaveLength(0);
	}, 120_000);
});
