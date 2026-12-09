import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import {
	createTestClockApp,
	type JsonObject,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const PRICE = 10_000;

type PaymentIntent = { id: string; status: string; amount: number };
type Refund = {
	id: string;
	status: string;
	amount: number;
	last_error: JsonObject | null;
};

describe.skipIf(unavailable !== null)(
	"refunds on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is forwarded to TestClockApp.request for any route payload.
		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const grantStatuses = async (paymentIntentId: string) =>
			(
				await app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
					paymentIntentId,
				)
			).map((grant) => grant.status);

		const buyOneTime = async (name: string, phone: string) => {
			const clock = await app.clock(name, new Date("2030-01-01T00:00:00Z"));
			const customer = await app.customer(clock.id, phone);
			const product = await created<{ id: string }>("/products", {
				name: `${name} pack`,
				type: "service",
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: "KES",
				type: "ONE_TIME",
			});
			const slug = `${name.replaceAll(" ", "-")}-${crypto.randomUUID().slice(0, 8)}`;
			const benefit = await created<{ id: string }>("/benefits", {
				type: "CUSTOM",
				name: `${name} access`,
				slug,
			});
			await created(`/products/${product.id}/benefits`, {
				benefit_id: benefit.id,
			});
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			const identity = await created<{ id: string }>("/agents/identities", {
				name: `${name} agent`,
			});
			const policy = await created<{ id: string }>("/agents/policies", {
				agent_identity_id: identity.id,
				name: `${name} policy`,
				limits: [{ currency: "KES", max_amount: 1_000_000 }],
			});
			const quote = await created<{ id: string }>("/agents/quotes", {
				agent_identity_id: identity.id,
				customer_id: customer.id,
				authorization_policy_id: policy.id,
				line_items: [{ price_id: price.id, quantity: 1 }],
			});
			const order = await created<{ id: string }>("/agents/orders", {
				quote_id: quote.id,
			});
			await created(`/agents/orders/${order.id}/approve`, {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			});
			const checkout = await created<{
				order: { payment_intent_id: string | null };
			}>(`/agents/orders/${order.id}/checkout_session`, {
				payment_method_id: method.id,
				success_url: "/success",
				cancel_url: "/cancel",
			});
			const intentId = checkout.order.payment_intent_id;
			if (!intentId) throw new Error("The checkout created no payment intent");
			await created(`/payment_intents/${intentId}/confirm`, {});

			const intent = await app.waitFor(
				async () =>
					(
						await app.request<PaymentIntent>(
							"GET",
							`/payment_intents/${intentId}`,
						)
					).json,
				(row) => row.status === "SUCCEEDED",
			);
			expect(intent.amount).toBe(PRICE);
			await app.waitFor(
				() => grantStatuses(intentId),
				(statuses) => statuses.length === 1 && statuses[0] === "GRANTED",
			);
			return { clock, customer, intent };
		};

		const refund = async (paymentIntentId: string, amount?: number) => {
			const pending = await created<Refund>("/refunds", {
				payment_intent_id: paymentIntentId,
				...(amount !== undefined && { amount }),
			});
			expect(pending.status).toBe("PENDING");
			await created(`/refunds/${pending.id}/process`, {});
			const settled = await app.waitFor(
				async () =>
					(await app.request<Refund>("GET", `/refunds/${pending.id}`)).json,
				(row) => row.status === "SUCCEEDED" || row.status === "FAILED",
			);
			const queues = await app.senly.$queues;
			if (!queues) throw new Error("The instance runs no queues");
			await app.waitFor(
				() => queues.payment.getJobCounts("active", "waiting", "prioritized"),
				(counts) => Object.values(counts).every((count) => count === 0),
			);
			return settled;
		};

		const refundEvents = async (type: string, refundId: string) =>
			(await app.events(type)).filter(
				(event) => stripPrefix(event.object_id ?? "") === stripPrefix(refundId),
			);

		it("a full refund reverses the payment and revokes the purchase's benefits", async () => {
			const { intent } = await buyOneTime("full refund", "254708000001");

			const settled = await refund(intent.id);
			expect(settled).toMatchObject({ status: "SUCCEEDED", amount: PRICE });
			expect(await refundEvents("refund.succeeded", settled.id)).toHaveLength(
				1,
			);
			expect(await grantStatuses(intent.id)).toEqual(["REVOKED"]);

			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("a partial refund keeps the benefits; refunding the rest revokes them", async () => {
			const { intent } = await buyOneTime("partial refund", "254708100002");

			const partial = await refund(intent.id, 4_000);
			expect(partial).toMatchObject({ status: "SUCCEEDED", amount: 4_000 });
			expect(await grantStatuses(intent.id)).toEqual(["GRANTED"]);

			const rest = await refund(intent.id);
			expect(rest).toMatchObject({
				status: "SUCCEEDED",
				amount: PRICE - 4_000,
			});
			expect(await grantStatuses(intent.id)).toEqual(["REVOKED"]);

			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("a queued refund failure leaves the refund FAILED and the benefits granted", async () => {
			const { clock, intent } = await buyOneTime(
				"failed refund",
				"254708100003",
			);
			await app.senly.testClocks.queueOutcomes({
				id: clock.id,
				outcomes: [
					{ kind: "refund", network: "mpesa", outcome: "insufficient_funds" },
				],
			});

			const failed = await refund(intent.id);
			expect(failed.status).toBe("FAILED");
			expect(failed.last_error).toEqual({
				type: "payment_error",
				code: "reversal_insufficient_balance",
				message:
					"The M-PESA business account balance was too low to reverse this payment.",
				action:
					"Top up the M-PESA business account, then refund the payment again.",
				agent: {
					retry: "none",
					needs_customer: false,
					instruction:
						"Do not retry until the M-PESA business account is topped up; then retry the refund with POST /refunds/:id/process.",
				},
				url: "https://senly.dev/docs/errors/reversal-insufficient-balance",
				provider_code: "1",
				timestamp: expect.any(String),
			});
			expect(failed).not.toHaveProperty("failure_reason");
			const failedEvents = await refundEvents("refund.failed", failed.id);
			expect(failedEvents).toHaveLength(1);
			expect(failedEvents[0]?.data.error).toEqual(failed.last_error);
			expect(await refundEvents("refund.succeeded", failed.id)).toEqual([]);
			expect(await grantStatuses(intent.id)).toEqual(["GRANTED"]);

			const { rows } = await app.database.pool.query(
				"select id from ledger_entries where source_id = any($1::text[])",
				[[failed.id, stripPrefix(failed.id)]],
			);
			expect(rows).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);
	},
);
