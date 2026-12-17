import { ApiError } from "@senly/errors";
import { AgentOrderStatus, Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	buildAgentQuoteSnapshot,
	evaluateAgentAuthorizationPolicy,
} from "@/core/agents/commerce";
import {
	agentOrderApprovalWindowElapsed,
	canCreateAgentCheckoutSession,
	getAgentApprovalUpdate,
	getCheckoutCreatedAgentOrderUpdate,
	getCompletedAgentOrderUpdate,
	getExpiredAgentOrderUpdate,
	getInitialAgentOrderState,
	getRejectedAgentOrderUpdate,
} from "@/core/agents/order-state-machine";
import { stripPrefix } from "@/core/db/utils";
import {
	agentAuthorizationPolicyCreateRequestSchema,
	agentOrderApproveRequestSchema,
	agentOrderRejectRequestSchema,
	agentQuoteCreateRequestSchema,
} from "@/core/schemas";
import type { AgentOrderRecord, PaymentContext } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

const policy = {
	active: true,
	allowed_providers: ["DARAJA"],
	limits: [{ currency: Currency.KES, max_amount: 10_000 }],
};

const errorCode = (operation: () => void): string | undefined => {
	try {
		operation();
		return undefined;
	} catch (error) {
		return error instanceof ApiError ? error.errorCode : undefined;
	}
};

type TableRow = {
	id: string;
	[field: string]: string | number | boolean | null;
};

const tableAdapter = (tables: Record<string, TableRow[]>) => ({
	findMany: async ({
		model,
		where,
	}: {
		model: string;
		where?: Array<{ field: string; value: unknown }>;
	}) => {
		const rows = tables[model] ?? [];
		const ids = where?.find((clause) => clause.field === "id")?.value;
		return Array.isArray(ids)
			? rows.flatMap((row) => (ids.includes(row.id) ? [row] : []))
			: rows;
	},
});

describe("agent authorization policy", () => {
	test("defaults the provider allowlist and quote provider to Daraja", () => {
		const parsedPolicy = agentAuthorizationPolicyCreateRequestSchema.parse({
			agent_identity_id: "agi_01923f3a-7c2e-7000-8000-000000000001",
			name: "Purchasing limit",
			limits: [{ currency: Currency.KES, max_amount: 10_000 }],
		});
		const quote = agentQuoteCreateRequestSchema.parse({
			agent_identity_id: "agi_01923f3a-7c2e-7000-8000-000000000001",
			authorization_policy_id: "agp_01923f3a-7c2e-7000-8000-000000000002",
			customer_id: "cus_01923f3a-7c2e-7000-8000-000000000004",
			line_items: [
				{
					price_id: "price_01923f3a-7c2e-7000-8000-000000000003",
					quantity: 1,
				},
			],
		});

		expect(parsedPolicy.allowed_providers).toEqual(["DARAJA"]);
		expect(quote.provider).toBe("DARAJA");
		expect(parsedPolicy.required_approvals).toBe(1);
		expect(parsedPolicy.approval_window_minutes).toBe(1440);
	});

	test("rejects inactive prices", async () => {
		const context = partialFake<PaymentContext>({
			adapter: tableAdapter({
				prices: [{ id: "01923f3a-7c2e-7000-8000-000000000003", active: false }],
			}),
		});

		try {
			await buildAgentQuoteSnapshot(context, [
				{
					price_id: "price_01923f3a-7c2e-7000-8000-000000000003",
					quantity: 1,
				},
			]);
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("PRICE_NOT_ACTIVE");
			return;
		}
		throw new Error("Expected inactive price rejection");
	});

	test("rejects prices of inactive products", async () => {
		const productId = "prod_01923f3a-7c2e-7000-8000-000000000004";
		const context = partialFake<PaymentContext>({
			adapter: tableAdapter({
				products: [
					{
						id: stripPrefix(productId),
						active: false,
						type: "SERVICE",
						tax: 0,
					},
				],
				prices: [
					{
						id: "01923f3a-7c2e-7000-8000-000000000005",
						product_id: stripPrefix(productId),
						active: true,
						archived_at: null,
						unit_amount: 1_000,
						currency: Currency.KES,
					},
				],
			}),
		});

		try {
			await buildAgentQuoteSnapshot(context, [
				{
					price_id: "price_01923f3a-7c2e-7000-8000-000000000005",
					quantity: 1,
				},
			]);
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("PRODUCT_NOT_ACTIVE");
			expect(error.message).toBe(`Product '${productId}' is not active`);
			return;
		}
		throw new Error("Expected inactive product rejection");
	});

	describe("recurring prices", () => {
		const productId = "01923f3a-7c2e-7000-8000-000000000009";
		const recurringPrice = (id: string, overrides = {}) => ({
			id,
			product_id: productId,
			type: "RECURRING",
			active: true,
			archived_at: null,
			unit_amount: 1_500,
			currency: Currency.KES,
			billing_interval: "MONTH",
			billing_interval_count: 1,
			trial_period_days: null,
			...overrides,
		});
		const contextFor = (prices: Record<string, TableRow>) =>
			partialFake<PaymentContext>({
				options: {},
				adapter: tableAdapter({
					products: [
						{
							id: productId,
							active: true,
							type: "SERVICE",
							name: "Pro plan",
							tax: 0,
						},
					],
					prices: Object.values(prices),
				}),
			});
		const refusal = async (
			context: PaymentContext,
			lineItems: Array<{ price_id: string; quantity: number }>,
		) => {
			try {
				await buildAgentQuoteSnapshot(context, lineItems);
			} catch (error) {
				return error instanceof ApiError ? error.errorCode : undefined;
			}
			return undefined;
		};

		test("quotes recurring prices as a subscription", async () => {
			const snapshot = await buildAgentQuoteSnapshot(
				contextFor({ monthly: recurringPrice("monthly") }),
				[{ price_id: "monthly", quantity: 2 }],
			);
			expect(snapshot.mode).toBe("SUBSCRIPTION");
			expect(snapshot.currency).toBe(Currency.KES);
			expect(snapshot.totalAmount).toBe(3_000);
		});

		test("quotes packages while preserving the units ordered and refuses a zero charge", async () => {
			const context = contextFor({
				monthly: recurringPrice("monthly", {
					model: "PACKAGE",
					transform_quantity_divide_by: 100,
					transform_quantity_round: "NEAREST",
				}),
			});
			const snapshot = await buildAgentQuoteSnapshot(context, [
				{ price_id: "monthly", quantity: 120 },
			]);
			expect(snapshot).toMatchObject({
				totalAmount: 1500,
				currency: "KES",
				lineItems: [{ quantity: 120, amount: 1500 }],
			});
			expect(
				await refusal(context, [{ price_id: "monthly", quantity: 49 }]),
			).toBe("PRICE_NOT_QUOTABLE");
		});

		test("refuses a trial, mixed intervals and a repeated price", async () => {
			const prices = {
				monthly: recurringPrice("monthly"),
				yearly: recurringPrice("yearly", { billing_interval: "YEAR" }),
				trial: recurringPrice("trial", { trial_period_days: 7 }),
			};
			const context = contextFor(prices);
			expect(await refusal(context, [{ price_id: "trial", quantity: 1 }])).toBe(
				"AGENT_COMMERCE_TRIAL_NOT_SUPPORTED",
			);
			expect(
				await refusal(context, [
					{ price_id: "monthly", quantity: 1 },
					{ price_id: "yearly", quantity: 1 },
				]),
			).toBe("PRICE_BILLING_INTERVAL_MISMATCH");
			expect(
				await refusal(context, [
					{ price_id: "monthly", quantity: 1 },
					{ price_id: "monthly", quantity: 1 },
				]),
			).toBe("SUBSCRIPTION_ITEM_DUPLICATE_PRICE");
		});

		test("refuses tiered and volume prices with PRICE_NOT_QUOTABLE, not CURRENCY_MISMATCH", async () => {
			const tiered = recurringPrice("tiered", {
				model: "TIERED",
				unit_amount: 0,
			});
			const volume = recurringPrice("volume", {
				model: "VOLUME",
				unit_amount: 0,
			});
			const context = contextFor({ tiered, volume });
			expect(
				await refusal(context, [{ price_id: "tiered", quantity: 1 }]),
			).toBe("PRICE_NOT_QUOTABLE");
			expect(
				await refusal(context, [{ price_id: "volume", quantity: 1 }]),
			).toBe("PRICE_NOT_QUOTABLE");
			let usdCode: string | undefined;
			try {
				await buildAgentQuoteSnapshot(
					context,
					[{ price_id: "tiered", quantity: 1 }],
					Currency.USD,
				);
			} catch (error) {
				usdCode = error instanceof ApiError ? error.errorCode : undefined;
			}
			expect(usdCode).toBe("PRICE_NOT_QUOTABLE");
		});

		test("refuses an archived price with PRICE_NOT_ACTIVE, not PRICE_NOT_FOUND", async () => {
			const archived = recurringPrice("archived", {
				archived_at: new Date("2030-01-10T00:00:00Z"),
			});
			const context = contextFor({ archived });
			expect(
				await refusal(context, [{ price_id: "archived", quantity: 1 }]),
			).toBe("PRICE_NOT_ACTIVE");
			expect(
				await refusal(context, [{ price_id: "missing", quantity: 1 }]),
			).toBe("PRICE_NOT_FOUND");
		});
	});

	test("requires a policy and always requires human approval", () => {
		expect(
			errorCode(() =>
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 100,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					null,
				),
			),
		).toBe("AGENT_AUTHORIZATION_POLICY_REQUIRED");

		expect(
			evaluateAgentAuthorizationPolicy(
				{
					totalAmount: 100,
					currency: Currency.KES,
					provider: "DARAJA",
				},
				policy,
			),
		).toEqual({ approvalRequired: true });
		expect(getInitialAgentOrderState().status).toBe(
			AgentOrderStatus.REQUIRES_APPROVAL,
		);
		expect(() =>
			agentOrderApproveRequestSchema.parse({
				approved_by_type: "agent",
				approved_by_id: "agent-1",
			}),
		).toThrow();
	});

	test("reads approver ids trimmed and in lower case", () => {
		const parse = (approved_by_id: string) =>
			agentOrderApproveRequestSchema.parse({
				approved_by_type: "human",
				approved_by_id,
			}).approved_by_id;

		expect(parse("Alice")).toBe("alice");
		expect(parse("  alice  ")).toBe("alice");
		expect(parse("ALICE")).toBe(parse("alice"));
		expect(() => parse("   ")).toThrow();
		expect(() =>
			agentOrderApproveRequestSchema.parse({
				approved_by_type: "human",
				approved_by_id: "a".repeat(256),
			}),
		).toThrow();
	});

	test("counts distinct attestations before approval and supports rejection or expiry", () => {
		const order = partialFake<AgentOrderRecord>({
			status: AgentOrderStatus.REQUIRES_APPROVAL,
			required_approvals: 2,
		});

		expect(
			getAgentApprovalUpdate(order, {
				approval_count: 1,
				approved_by_id: "operator-1",
			}),
		).toEqual({ approval_count: 1 });
		expect(
			getAgentApprovalUpdate(order, {
				approval_count: 2,
				approved_by_id: "operator-2",
				approved_at: 100,
			}),
		).toEqual({
			status: AgentOrderStatus.APPROVED,
			approval_count: 2,
			approved_at: 100,
			approved_by_type: "human",
			approved_by_id: "operator-2",
		});
		expect(
			getRejectedAgentOrderUpdate(order, {
				rejected_by_id: "operator-3",
				reason: "Incorrect quantity",
				rejected_at: 101,
			}),
		).toEqual({
			status: AgentOrderStatus.REJECTED,
			rejected_at: 101,
			rejected_by_type: "human",
			rejected_by_id: "operator-3",
			rejection_reason: "Incorrect quantity",
		});
		expect(getExpiredAgentOrderUpdate(order)).toEqual({
			status: AgentOrderStatus.EXPIRED,
		});
		expect(() =>
			agentOrderRejectRequestSchema.parse({
				rejected_by_type: "agent",
				rejected_by_id: "agent-1",
				reason: "No",
			}),
		).toThrow();
	});

	test("refuses an agent order move the lifecycle forbids and allows a replaced checkout", () => {
		const approved = partialFake<AgentOrderRecord>({
			status: AgentOrderStatus.APPROVED,
			required_approvals: 2,
		});

		try {
			getCompletedAgentOrderUpdate(approved);
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("AGENT_ORDER_INVALID_STATE_TRANSITION");
			expect(error.statusCode).toBe(409);
			expect(error.message).toBe(
				"Agent order cannot transition from APPROVED to COMPLETED during agent order completion",
			);
		}
		expect(
			errorCode(() =>
				getAgentApprovalUpdate(approved, {
					approval_count: 1,
					approved_by_id: "operator-1",
				}),
			),
		).toBe("AGENT_ORDER_INVALID_STATE_TRANSITION");
		expect(
			errorCode(() =>
				getExpiredAgentOrderUpdate({
					...approved,
					status: AgentOrderStatus.EXPIRED,
				}),
			),
		).toBe("AGENT_ORDER_INVALID_STATE_TRANSITION");
		expect(
			errorCode(() =>
				getRejectedAgentOrderUpdate(
					{ ...approved, status: AgentOrderStatus.REJECTED },
					{ rejected_by_id: "operator-1", reason: "Second rejection" },
				),
			),
		).toBe("AGENT_ORDER_INVALID_STATE_TRANSITION");
		expect(
			errorCode(() =>
				getCompletedAgentOrderUpdate({
					...approved,
					status: AgentOrderStatus.COMPLETED,
				}),
			),
		).toBe("AGENT_ORDER_INVALID_STATE_TRANSITION");
		expect(
			getCheckoutCreatedAgentOrderUpdate(
				{ ...approved, status: AgentOrderStatus.CHECKOUT_CREATED },
				{ checkout_session_id: "cs_2", payment_intent_id: "pi_2" },
			),
		).toEqual({
			status: AgentOrderStatus.CHECKOUT_CREATED,
			checkout_session_id: "cs_2",
			payment_intent_id: "pi_2",
			invoice_id: null,
		});
		expect(
			getCheckoutCreatedAgentOrderUpdate(
				{ ...approved, status: AgentOrderStatus.APPROVED },
				{
					checkout_session_id: "cs_3",
					payment_intent_id: "pi_3",
					invoice_id: "in_3",
				},
			).invoice_id,
		).toBe("in_3");
		expect(canCreateAgentCheckoutSession(AgentOrderStatus.EXPIRED)).toBe(false);
		expect(
			agentOrderApprovalWindowElapsed({ approval_expires_at: 100 }, 100),
		).toBe(true);
		expect(
			agentOrderApprovalWindowElapsed({ approval_expires_at: 101 }, 100),
		).toBe(false);
	});

	test("enforces authorized currency limits, the provider allowlist, and max amount", () => {
		expect(
			errorCode(() =>
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 100,
						currency: Currency.USD,
						provider: "DARAJA",
					},
					policy,
				),
			),
		).toBe("AGENT_CURRENCY_NOT_AUTHORIZED");

		expect(
			evaluateAgentAuthorizationPolicy(
				{
					totalAmount: 775,
					currency: Currency.USD,
					provider: "DARAJA",
				},
				{
					active: true,
					allowed_providers: ["DARAJA"],
					limits: [
						{ currency: Currency.KES, max_amount: 10_000 },
						{ currency: Currency.USD, max_amount: 2_000 },
					],
				},
			),
		).toEqual({ approvalRequired: true });

		expect(
			errorCode(() =>
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 100,
						currency: Currency.KES,
						provider: "FUTURE_PROVIDER",
					},
					policy,
				),
			),
		).toBe("AGENT_POLICY_PROVIDER_NOT_ALLOWED");

		expect(
			errorCode(() =>
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 10_001,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					policy,
				),
			),
		).toBe("AGENT_POLICY_MAX_AMOUNT_EXCEEDED");

		expect(
			errorCode(() =>
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 100,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					{
						active: true,
						allowed_providers: ["DARAJA"],
						limits: [{ currency: Currency.USD, max_amount: 10_000 }],
					},
				),
			),
		).toBe("AGENT_CURRENCY_NOT_AUTHORIZED");
	});
});
