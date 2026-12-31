import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import {
	AgentOrderStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { buildAgentQuoteSnapshot } from "@/core/agents/commerce";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	approveAgentOrder,
	createAgentAuthorizationPolicy,
	createAgentIdentity,
	createAgentOrder,
	createAgentOrderCheckoutSession,
	createAgentQuote,
} from "@/core/api/routes/agents/index";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { createRuntimeEvents } from "@/core/runtime/events";
import {
	agentAuthorizationPolicyResponseSchema,
	agentIdentityResponseSchema,
	agentOrderResponseSchema,
	agentQuoteResponseSchema,
	CheckoutSessionResponseSchema,
	customerCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const { settleConfiguredPrompt, settlementRegistry } =
	await createSettlementFixture();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };
type JsonObject = Record<string, JsonValue>;

// STRUCTURAL: type-erased direct-call helper for payment endpoints whose bodies and JSON responses vary by route.
const invoke = async (
	endpoint: unknown,
	context: PaymentContext,
	input: { body?: JsonObject; params?: Record<string, string> },
): Promise<unknown> => {
	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const callEndpoint = endpoint as DirectEndpoint;
	// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
	const response = (await callEndpoint({
		...input,
		context,
		request: new Request("https://merchant.example.com", {
			method: "POST",
			headers: { "idempotency-key": randomUUID() },
		}),
		asResponse: true,
	})) as Response;
	return response.json();
};

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

describe.skipIf(skip !== null)(
	"agent one-time order tax (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let phoneSeq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase(undefined, () => settlementRegistry);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: settlementRegistry,
				runtimeEvents: createRuntimeEvents(),
				internalQueues: { payment: { add: async () => ({}) } },
				requestId: "agent-tax-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					logWarning: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		type ProductSeedInput = { name: string; type: Product; tax?: number };
		const seedTaxedPrice = async (unitAmount: number, tax?: number) => {
			const productInput: ProductSeedInput = {
				name: `Agent product ${randomUUID()}`,
				type: Product.SERVICE,
			};
			if (tax !== undefined) productInput.tax = tax;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse(productInput),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
		};

		test("quotes add each line's VAT at its product rate, rounded half up like invoices", async () => {
			const random = mulberry32(16);
			const rates = [undefined, 1, 8, 16, 30];
			const prices = await Promise.all(
				rates.map((rate) =>
					seedTaxedPrice(1 + Math.floor(random() * 250_000), rate),
				),
			);
			for (let round = 0; round < 25; round += 1) {
				const picked = prices
					.map((price, index) => ({ price, rate: rates[index] ?? 0 }))
					.filter(() => random() < 0.6);
				if (picked.length === 0) continue;
				const lineItems = picked.map(({ price }) => ({
					price_id: price.id,
					quantity: 1 + Math.floor(random() * 7),
				}));
				const snapshot = await buildAgentQuoteSnapshot(context, lineItems);
				const expectedTaxes = picked.map(({ price, rate }, index) =>
					Math.floor(
						((price.unit_amount ?? 0) *
							(lineItems[index]?.quantity ?? 0) *
							rate +
							50) /
							100,
					),
				);
				expect(snapshot.lineItems.map((line) => line.tax_amount)).toEqual(
					expectedTaxes,
				);
				expect(snapshot.totalAmount).toBe(
					snapshot.lineItems.reduce(
						(sum, line) => sum + line.amount + line.tax_amount,
						0,
					),
				);
			}
		});

		test("a policy with no provider cannot authorize an inactive account", async () => {
			const identity = await kit.internalAdapter.createAgentIdentity({
				name: "Inactive account",
				external_id: randomUUID(),
			});
			const refusal = await inactiveRefusal(() =>
				invoke(
					createAgentAuthorizationPolicy(rateLimiters),
					{ ...context, paymentRegistry: createInactivePaymentRegistry() },
					{
						body: {
							agent_identity_id: identity.id,
							name: "No implicit authorization",
							limits: [{ currency: "KES", max_amount: 5_000 }],
						},
					},
				),
			);
			expect(refusal?.code).toBe("PAYMENT_METHOD_INACTIVE");
			const rows = await kit.pool.query(
				"select id from agent_authorization_policies where agent_identity_id = $1",
				[stripPrefix(identity.id)],
			);
			expect(rows.rowCount).toBe(0);
		});

		const seedApprovedOrder = async (
			unitAmount: number,
			total: number,
			maxAmount = 100_000,
		) => {
			phoneSeq += 1;
			const phone = `+2547${String(20_000_000 + phoneSeq).slice(-8)}`;
			const customer = await kit.internalAdapter.createCustomer(
				customerCreateSchema.parse({
					email: `agent-tax-${randomUUID()}@example.com`,
					first_name: "Ada",
					phone_number: phone,
				}),
			);
			const paymentMethod = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "daraja",
			});
			const price = await seedTaxedPrice(unitAmount, 16);
			const identity = agentIdentityResponseSchema.parse(
				await invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: "Tax agent" },
				}),
			);
			const policy = agentAuthorizationPolicyResponseSchema.parse(
				await invoke(createAgentAuthorizationPolicy(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						name: "Tax policy",
						limits: [{ currency: "KES", max_amount: maxAmount }],
					},
				}),
			);
			const quote = agentQuoteResponseSchema.parse(
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						customer_id: customer.id,
						authorization_policy_id: policy.id,
						line_items: [{ price_id: price.id, quantity: 3 }],
					},
				}),
			);
			expect(policy.allowed_providers).toEqual(["daraja"]);
			expect(quote.provider).toBe("daraja");
			expect(quote.total_amount).toBe(total);

			const order = agentOrderResponseSchema.parse(
				await invoke(createAgentOrder(rateLimiters), context, {
					body: { quote_id: quote.id },
				}),
			);
			const approved = agentOrderResponseSchema.parse(
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: { approved_by_type: "human", approved_by_id: "operator-1" },
				}),
			);
			expect(approved.status).toBe(AgentOrderStatus.APPROVED);
			return { order, paymentMethod, quote };
		};

		test("an agent order whose VAT total is not whole shillings is refused before a payment intent exists", async () => {
			const { order, paymentMethod, quote } = await seedApprovedOrder(
				1_050,
				3_654,
			);
			expect(quote.line_items.map((line) => line.tax_amount)).toEqual([504]);
			const intentsBefore = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);

			const refusal = await invoke(
				createAgentOrderCheckoutSession(rateLimiters),
				context,
				{
					params: { id: order.id },
					body: {
						payment_method_id: paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				},
			).then(
				() => null,
				(error: { cause?: { errorCode?: string; statusCode?: number } }) =>
					error.cause,
			);

			expect(refusal).toMatchObject({
				errorCode: "INVALID_AMOUNT",
				statusCode: 400,
			});
			const intentsAfter = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);
			expect(intentsAfter.rows[0]!.n).toBe(intentsBefore.rows[0]!.n);
		});

		test("an agent one-time order above KES 250,000 is refused with PAYMENT_AMOUNT_EXCEEDS_LIMIT before a checkout session or payment intent exists", async () => {
			const { order, paymentMethod } = await seedApprovedOrder(
				7_200_000,
				25_056_000,
				30_000_000,
			);
			const rows = async () =>
				(
					await kit.pool.query<{ intents: number; sessions: number }>(
						"select (select count(*)::int from payment_intents) as intents, (select count(*)::int from checkout_sessions) as sessions",
					)
				).rows[0];
			const before = await rows();

			const refusal = await invoke(
				createAgentOrderCheckoutSession(rateLimiters),
				context,
				{
					params: { id: order.id },
					body: {
						payment_method_id: paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				},
			).then(
				() => null,
				(error: { cause?: { errorCode?: string; statusCode?: number } }) =>
					error.cause,
			);

			expect(refusal).toMatchObject({
				errorCode: "PAYMENT_AMOUNT_EXCEEDS_LIMIT",
				statusCode: 400,
			});
			expect(await rows()).toEqual(before);
		});

		test("an agent order checkout answers the buyer PAYMENT_METHOD_INACTIVE while M-PESA is inactive and creates no payment intent", async () => {
			const { order, paymentMethod } = await seedApprovedOrder(2_500, 8_700);
			const intentsBefore = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);

			const refusal = await inactiveRefusal(() =>
				invoke(
					createAgentOrderCheckoutSession(rateLimiters),
					{ ...context, paymentRegistry: createInactivePaymentRegistry() },
					{
						params: { id: order.id },
						body: {
							payment_method_id: paymentMethod.id,
							success_url: "/success",
							cancel_url: "/cancel",
						},
					},
				),
			);

			expect(refusal).toEqual({
				status: 400,
				code: "PAYMENT_METHOD_INACTIVE",
				audience: "buyer",
			});
			const intentsAfter = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_intents",
			);
			expect(intentsAfter.rows[0]!.n).toBe(intentsBefore.rows[0]!.n);
		});

		test("an agent one-time order charges product VAT and the capture books it to VAT_PAYABLE", async () => {
			const { order, paymentMethod } = await seedApprovedOrder(2_500, 8_700);
			const checkout = z
				.object({
					order: agentOrderResponseSchema,
					checkout_session: CheckoutSessionResponseSchema,
				})
				.parse(
					await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
						params: { id: order.id },
						body: {
							payment_method_id: paymentMethod.id,
							success_url: "/success",
							cancel_url: "/cancel",
						},
					}),
				);
			const paymentIntentId = checkout.order.payment_intent_id ?? "";
			const intent =
				await kit.internalAdapter.findPaymentIntentById(paymentIntentId);
			expect(intent?.amount).toBe(8_700);
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				paymentIntentId,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);

			const callback: PaymentCallbackJobData = {
				provider: "daraja",
				provider_account_id: "600000",
				payment_intent_id: paymentIntentId,
				provider_transaction_id: `ws_CO_${randomUUID()}`,
				provider_receipt_number: "RKL0000002",
				merchant_request_id: randomUUID(),
				result_code: 0,
				result_description: "The service request is processed successfully.",
				amount: 8_700,
				provider_event_id: `stk-${randomUUID()}`,
				provider_event_payload_hash: `hash-${randomUUID()}`,
			};
			await settleConfiguredPrompt(context, callback);

			const { rows } = await kit.pool.query<{
				account: string;
				amount: string;
			}>(
				"select account, sum(amount)::text as amount from ledger_entries where source_id in ($1, $2) and direction = 'CREDIT' group by account",
				[paymentIntentId, stripPrefix(paymentIntentId)],
			);
			expect(
				Object.fromEntries(
					rows.map((row) => [row.account, Number(row.amount)]),
				),
			).toEqual({ REVENUE: 7_500, VAT_PAYABLE: 1_200 });
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);
