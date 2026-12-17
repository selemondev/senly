import { ApiError, EndpointError } from "@senly/errors";
import {
	AgentIdentityStatus,
	AgentOrderStatus,
	AgentQuoteStatus,
	AuditActor,
	BenefitGrantStatus,
	BenefitType,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	approveAgentOrder,
	cancelAgentOrder,
	cancelAgentQuote,
	createAgentAuthorizationPolicy,
	createAgentIdentity,
	createAgentOrder,
	createAgentOrderCheckoutSession,
	createAgentQuote,
	listAgentOrderApprovals,
	rejectAgentOrder,
	updateAgentAuthorizationPolicy,
	updateAgentIdentity,
} from "@/core/api/routes/agents/index";
import {
	cancelPaymentIntent,
	confirmPaymentIntent,
} from "@/core/api/routes/payment-intents";
import { expireOpenCheckoutSession } from "@/core/checkout/expire-session";
import { stripPrefix } from "@/core/db/utils";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	createRuntimeEvents,
	type SenlyRuntimeEvent,
} from "@/core/runtime/events";
import {
	agentAuthorizationPolicyResponseSchema,
	agentIdentityResponseSchema,
	agentOrderApprovalListResponseSchema,
	agentOrderResponseSchema,
	agentQuoteResponseSchema,
	CheckoutSessionResponseSchema,
	customerCreateSchema,
	MAX_CHECKOUT_SESSION_LINE_ITEMS,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { JsonValue } from "@/core/schemas/response-snapshot";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type JsonObject = Record<string, JsonValue>;

type AgentRouteEndpoint =
	| ReturnType<typeof approveAgentOrder>
	| ReturnType<typeof cancelAgentOrder>
	| ReturnType<typeof cancelAgentQuote>
	| ReturnType<typeof createAgentAuthorizationPolicy>
	| ReturnType<typeof createAgentIdentity>
	| ReturnType<typeof createAgentOrder>
	| ReturnType<typeof createAgentOrderCheckoutSession>
	| ReturnType<typeof createAgentQuote>
	| ReturnType<typeof listAgentOrderApprovals>
	| ReturnType<typeof rejectAgentOrder>
	| ReturnType<typeof updateAgentAuthorizationPolicy>
	| ReturnType<typeof updateAgentIdentity>
	| ReturnType<typeof cancelPaymentIntent>
	| ReturnType<typeof confirmPaymentIntent>;

const invoke = async (
	endpoint: AgentRouteEndpoint,
	context: PaymentContext,
	input: {
		body?: JsonObject;
		method?: "GET" | "POST";
		params?: Record<string, string>;
		query?: JsonObject;
		headers?: Record<string, string>;
	},
): Promise<Response> => {
	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const direct = endpoint as DirectEndpoint;
	// SAFETY: invoke passes asResponse: true, so the endpoint resolves to a Response.
	return (await direct({
		...input,
		context,
		request: new Request("https://merchant.example.com", {
			method: input.method ?? "POST",
			headers: input.headers,
		}),
		asResponse: true,
	})) as Response;
};

const expectApiError = async <T>(operation: () => Promise<T>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error("Expected ApiError");
		}
		return cause;
	}
	throw new Error("Expected ApiError");
};

const checkoutResultSchema = z.object({
	order: agentOrderResponseSchema,
	checkout_session: CheckoutSessionResponseSchema,
});

describe.skipIf(skip !== null)("agent purchase flow (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let emittedEvents: SenlyRuntimeEvent[];

	beforeAll(async () => {
		kit = await createTestDatabase();
		emittedEvents = [];
		const runtimeEvents = createRuntimeEvents();
		runtimeEvents.subscribe((event) => {
			emittedEvents.push(event);
		});
		context = partialFake<PaymentContext & { requestId: string }>({
			options: {
				version: "2026-11-26",
				redis: {
					consumeAll: async (limits) =>
						limits.map(() => ({ admitted: true, reset: Date.now() })),
				},
			},
			secret: "agent-test-instance-secret-0123456789",
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents,
			paymentRegistry: createTestPaymentRegistry(),
			internalQueues: {
				payment: {
					add: async () => ({}),
				},
			},
			requestId: "agent-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		});
	}, 120_000);

	const createPendingOrder = async (options?: {
		requiredApprovals?: number;
		approvalWindowMinutes?: number;
	}) => {
		const suffix = `${Date.now()}-${crypto.randomUUID()}`;
		const customer = await kit.internalAdapter.createCustomer(
			customerCreateSchema.parse({
				email: `approval-${suffix}@example.com`,
				first_name: "Approval",
				phone_number: "+254700000000",
			}),
		);
		const paymentMethod = await kit.internalAdapter.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: "+254700000000" },
			provider: "DARAJA",
		});
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Approval product ${suffix}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 200,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			}),
		);
		const identity = agentIdentityResponseSchema.parse(
			await (
				await invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: `Approval agent ${suffix}` },
				})
			).json(),
		);
		const policy = agentAuthorizationPolicyResponseSchema.parse(
			await (
				await invoke(createAgentAuthorizationPolicy(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						name: `Approval policy ${suffix}`,
						limits: [{ currency: Currency.KES, max_amount: 1_000 }],
						required_approvals: options?.requiredApprovals ?? 1,
						approval_window_minutes: options?.approvalWindowMinutes ?? 60,
					},
				})
			).json(),
		);
		const quote = agentQuoteResponseSchema.parse(
			await (
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						customer_id: customer.id,
						authorization_policy_id: policy.id,
						line_items: [{ price_id: price.id, quantity: 1 }],
					},
				})
			).json(),
		);
		const order = agentOrderResponseSchema.parse(
			await (
				await invoke(createAgentOrder(rateLimiters), context, {
					body: { quote_id: quote.id },
				})
			).json(),
		);
		return { customer, paymentMethod, identity, policy, quote, order };
	};
	afterAll(async () => {
		await kit?.teardown();
	}, 30_000);

	test("requires human approval before provider-matched checkout", async () => {
		await kit.reset();
		emittedEvents.length = 0;
		const customer = await kit.internalAdapter.createCustomer(
			customerCreateSchema.parse({
				email: `agent-${Date.now()}@example.com`,
				first_name: "Ada",
				last_name: "Lovelace",
				phone_number: "+254700000000",
			}),
		);
		const paymentMethod = await kit.internalAdapter.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: "+254700000000" },
			provider: "DARAJA",
		});
		const cancellationRaceIntent =
			await kit.internalAdapter.createPaymentIntent({
				amount: 100,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
			});
		let injectedConfirmation = false;
		const racingInternalAdapter: typeof kit.internalAdapter = {
			...kit.internalAdapter,
			updatePaymentIntentStatusIfCurrent: async (
				paymentIntentId,
				expectedStatuses,
				update,
			) => {
				if (
					paymentIntentId === cancellationRaceIntent.id &&
					!injectedConfirmation
				) {
					injectedConfirmation = true;
					await kit.pool.query(
						"update payment_intents set status = $1 where id = $2",
						[
							PaymentIntentStatus.PROCESSING,
							stripPrefix(cancellationRaceIntent.id),
						],
					);
				}
				return kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntentId,
					expectedStatuses,
					update,
				);
			},
		};
		const cancellationRaceError = await expectApiError(() =>
			invoke(
				cancelPaymentIntent(rateLimiters),
				{
					...context,
					internalAdapter: racingInternalAdapter,
				},
				{
					params: { id: cancellationRaceIntent.id },
					body: {},
				},
			),
		);
		expect(cancellationRaceError.errorCode).toBe(
			"PAYMENT_INTENT_STATUS_CHANGED",
		);
		const intentAfterCancellationRace =
			await kit.internalAdapter.findPaymentIntentById(
				cancellationRaceIntent.id,
			);
		expect(intentAfterCancellationRace?.status).toBe(
			PaymentIntentStatus.PROCESSING,
		);
		expect(intentAfterCancellationRace?.metadata).not.toHaveProperty(
			"canceled_from_status",
		);
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Agent product ${Date.now()}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 200,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			}),
		);
		const benefit = await kit.internalAdapter.createBenefit({
			type: BenefitType.CUSTOM,
			name: `Agent benefit ${Date.now()}`,
			slug: `agent-benefit-${Date.now()}`,
			properties: {},
		});
		await kit.pool.query(
			"insert into product_benefits (id, product_id, benefit_id) values ($1, $2, $3)",
			[1, stripPrefix(product.id), stripPrefix(benefit.id)],
		);
		const termsBenefit = await kit.internalAdapter.createBenefit({
			type: BenefitType.LICENSE_KEYS,
			name: `Agent terms benefit ${Date.now()}`,
			slug: `agent-terms-benefit-${Date.now()}`,
			properties: { prefix: "OLD" },
		});
		await kit.pool.query(
			"insert into product_benefits (id, product_id, benefit_id) values ($1, $2, $3)",
			[3, stripPrefix(product.id), stripPrefix(termsBenefit.id)],
		);

		const identity = agentIdentityResponseSchema.parse(
			await (
				await invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: "Purchasing agent" },
				})
			).json(),
		);
		const policy = agentAuthorizationPolicyResponseSchema.parse(
			await (
				await invoke(createAgentAuthorizationPolicy(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						name: "Purchase policy",
						limits: [{ currency: Currency.KES, max_amount: 1_000 }],
					},
				})
			).json(),
		);
		const quote = agentQuoteResponseSchema.parse(
			await (
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						customer_id: customer.id,
						authorization_policy_id: policy.id,
						line_items: [{ price_id: price.id, quantity: 2 }],
					},
				})
			).json(),
		);
		expect(quote.provider).toBe("DARAJA");
		expect(quote.approval_required).toBe(true);

		const order = agentOrderResponseSchema.parse(
			await (
				await invoke(createAgentOrder(rateLimiters), context, {
					body: { quote_id: quote.id },
				})
			).json(),
		);
		expect(order.status).toBe(AgentOrderStatus.REQUIRES_APPROVAL);
		const orderRetryResponse = await invoke(
			createAgentOrder(rateLimiters),
			context,
			{
				body: { quote_id: quote.id },
			},
		);
		expect(orderRetryResponse.status).toBe(200);
		const retriedOrder = agentOrderResponseSchema.parse(
			await orderRetryResponse.json(),
		);
		expect(retriedOrder.id).toBe(order.id);
		const checkoutInput = {
			payment_method_id: paymentMethod.id,
			success_url: "/success",
			cancel_url: "/cancel",
		};
		const preApprovalError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: checkoutInput,
			}),
		);
		expect(preApprovalError.errorCode).toBe("AGENT_ORDER_NOT_APPROVED");

		const approved = agentOrderResponseSchema.parse(
			await (
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
					},
				})
			).json(),
		);
		expect(approved.status).toBe(AgentOrderStatus.APPROVED);
		expect(approved.approved_by_type).toBe("human");
		expect(approved.approved_by_id).toBe("operator-1");
		await invoke(updateAgentAuthorizationPolicy(rateLimiters), context, {
			params: { id: policy.id },
			body: { active: false },
		});
		const inactivePolicyError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: checkoutInput,
			}),
		);
		expect(inactivePolicyError.errorCode).toBe(
			"AGENT_AUTHORIZATION_POLICY_INACTIVE",
		);
		await invoke(updateAgentAuthorizationPolicy(rateLimiters), context, {
			params: { id: policy.id },
			body: { active: true },
		});

		const first = checkoutResultSchema.parse(
			await (
				await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: order.id },
					body: checkoutInput,
				})
			).json(),
		);
		expect(first.order.checkout_session_id).toBe(first.checkout_session.id);
		expect(first.order.payment_intent_id).toBe(
			first.checkout_session.payment_intent_id,
		);
		const paymentIntentId = first.order.payment_intent_id;
		if (!paymentIntentId) throw new Error("Agent order has no payment intent");
		const paymentIntentPayer =
			await kit.internalAdapter.findPaymentIntentPayer(paymentIntentId);
		expect(paymentIntentPayer?.provider).toBe("DARAJA");

		const second = checkoutResultSchema.parse(
			await (
				await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: order.id },
					body: checkoutInput,
				})
			).json(),
		);
		expect(second.checkout_session.id).toBe(first.checkout_session.id);
		expect(second.order.id).toBe(first.order.id);
		await kit.pool.query(
			"update checkout_sessions set metadata = metadata - '_senly_benefit_ids' where id = $1",
			[stripPrefix(first.checkout_session.id)],
		);
		const legacyOpenSession = await kit.internalAdapter.findCheckoutSessionById(
			first.checkout_session.id,
		);
		expect(legacyOpenSession?.metadata).not.toHaveProperty(
			"_senly_benefit_ids",
		);
		const termsGrant = await kit.internalAdapter.createBenefitGrant({
			benefit_id: termsBenefit.id,
			customer_id: customer.id,
			payment_intent_id: paymentIntentId,
			properties: { prefix: "OLD" },
		});
		const failedTermsGrant =
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				termsGrant.id,
				[BenefitGrantStatus.PENDING],
				{
					status: BenefitGrantStatus.FAILED,
					error: "forced terms retry",
				},
			);
		expect(failedTermsGrant?.status).toBe(BenefitGrantStatus.FAILED);
		await kit.internalAdapter.updateBenefit(termsBenefit.id, {
			properties: { prefix: "NEW" },
		});

		const confirmation = await invoke(
			confirmPaymentIntent(rateLimiters),
			context,
			{
				params: { id: paymentIntentId },
				query: {},
				body: {},
				headers: { "idempotency-key": `agent-confirm-${Date.now()}` },
			},
		);
		expect(confirmation.status).toBe(200);
		const processing =
			await kit.internalAdapter.findPaymentIntentById(paymentIntentId);
		expect(processing?.status).toBe(PaymentIntentStatus.PROCESSING);
		const expiredSession = await kit.internalAdapter.expireCheckoutSession(
			first.checkout_session.id,
		);
		expect(expiredSession?.status).toBe(CheckoutSessionStatus.EXPIRED);
		const unsettledPaymentError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: checkoutInput,
			}),
		);
		expect(unsettledPaymentError.errorCode).toBe(
			"AGENT_ORDER_PAYMENT_IN_PROGRESS",
		);
		const canceledWhileProcessing = await invoke(
			cancelPaymentIntent(rateLimiters),
			context,
			{
				params: { id: paymentIntentId },
				body: {},
			},
		);
		expect(canceledWhileProcessing.status).toBe(200);
		const unverifiedCancellationError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: checkoutInput,
			}),
		);
		expect(unverifiedCancellationError.errorCode).toBe(
			"AGENT_ORDER_PAYMENT_CANCELLATION_UNVERIFIED",
		);
		const restoredProcessingIntent =
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				paymentIntentId,
				[PaymentIntentStatus.CANCELED],
				{
					status: PaymentIntentStatus.PROCESSING,
					canceled_at: null,
				},
			);
		expect(restoredProcessingIntent?.status).toBe(
			PaymentIntentStatus.PROCESSING,
		);
		await kit.internalAdapter.updateCheckoutSession(first.checkout_session.id, {
			status: CheckoutSessionStatus.OPEN,
		});
		const providerTransactionId = `agent-txn-${Date.now()}`;
		const callback: PaymentCallbackJobData = {
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: paymentIntentId,
			provider_transaction_id: providerTransactionId,
			provider_event_id: `agent-event-${Date.now()}`,
			provider_event_payload_hash: `agent-hash-${Date.now()}`,
			result_code: 0,
			result_description: "Processed",
			amount: order.total_amount,
		};
		let transactionCalls = 0;
		const rollbackAfterCheckoutAdapter: typeof kit.adapter = {
			...kit.adapter,
			transaction: async (callback) => {
				transactionCalls += 1;
				if (transactionCalls !== 2) {
					return kit.adapter.transaction(callback);
				}
				return kit.adapter.transaction(async (transaction) => {
					await callback(transaction);
					throw new Error("forced checkout completion rollback");
				});
			},
		};
		emittedEvents.length = 0;
		await expect(
			handlePaymentCallbackDurable(
				callback,
				context,
				kit.internalAdapter,
				rollbackAfterCheckoutAdapter,
				DEFAULT_VERSION,
			),
		).rejects.toThrow("forced checkout completion rollback");
		expect(
			emittedEvents.some((event) => event.type === "agent_order.updated"),
		).toBe(false);

		await handlePaymentCallbackDurable(
			callback,
			context,
			kit.internalAdapter,
			kit.adapter,
			DEFAULT_VERSION,
		);
		const succeededPaymentIntent =
			await kit.internalAdapter.findPaymentIntentById(paymentIntentId);
		expect(succeededPaymentIntent?.status).toBe(PaymentIntentStatus.SUCCEEDED);
		const completedSession =
			await kit.internalAdapter.findCheckoutSessionByAgentOrderId(order.id);
		expect(completedSession?.status).toBe(CheckoutSessionStatus.COMPLETE);
		const completedOrder = await kit.internalAdapter.findAgentOrderById(
			order.id,
		);
		expect(completedOrder?.status).toBe(AgentOrderStatus.COMPLETED);
		const grantedBenefit = await kit.internalAdapter.findBenefitGrantByScope(
			benefit.id,
			customer.id,
			null,
		);
		expect(grantedBenefit?.status).toBe(BenefitGrantStatus.GRANTED);
		const termsLicenseKeys = await kit.internalAdapter.findLicenseKeysByGrant(
			termsGrant.id,
		);
		expect(termsLicenseKeys).toHaveLength(1);
		expect(termsLicenseKeys[0]?.display_key.startsWith("OLD-")).toBe(true);
		if (!grantedBenefit) throw new Error("Agent benefit was not granted");
		const failedBenefit =
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				grantedBenefit.id,
				[BenefitGrantStatus.GRANTED],
				{
					status: BenefitGrantStatus.FAILED,
					error: "forced retry",
				},
			);
		expect(failedBenefit?.status).toBe(BenefitGrantStatus.FAILED);
		await handlePaymentCallbackDurable(
			callback,
			context,
			kit.internalAdapter,
			kit.adapter,
			DEFAULT_VERSION,
		);
		const retriedBenefit = await kit.internalAdapter.findBenefitGrantByScope(
			benefit.id,
			customer.id,
			null,
		);
		expect(retriedBenefit?.status).toBe(BenefitGrantStatus.GRANTED);
		const lateBenefit = await kit.internalAdapter.createBenefit({
			type: BenefitType.CUSTOM,
			name: `Late agent benefit ${Date.now()}`,
			slug: `late-agent-benefit-${Date.now()}`,
			properties: {},
		});
		await kit.pool.query(
			"insert into product_benefits (id, product_id, benefit_id) values ($1, $2, $3)",
			[2, stripPrefix(product.id), stripPrefix(lateBenefit.id)],
		);
		await handlePaymentCallbackDurable(
			callback,
			context,
			kit.internalAdapter,
			kit.adapter,
			DEFAULT_VERSION,
		);
		const retroactiveGrant = await kit.internalAdapter.findBenefitGrantByScope(
			lateBenefit.id,
			customer.id,
			null,
		);
		expect(retroactiveGrant).toBeNull();

		await kit.unguardedQuery(
			["agent_orders"],
			"update agent_orders set status = $2 where id = $1",
			[stripPrefix(order.id), AgentOrderStatus.CHECKOUT_CREATED],
		);
		let rejectRepairAudit = true;
		const failingAuditInternalAdapter: typeof kit.internalAdapter = {
			...kit.internalAdapter,
			createAuditLog: async (input) => {
				if (rejectRepairAudit && input.object_type === "agent_order") {
					rejectRepairAudit = false;
					throw new Error("forced repair audit rollback");
				}
				return kit.internalAdapter.createAuditLog(input);
			},
		};
		await expect(
			handlePaymentCallbackDurable(
				callback,
				context,
				failingAuditInternalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			),
		).rejects.toThrow("forced repair audit rollback");
		const orderAfterRepairRollback =
			await kit.internalAdapter.findAgentOrderById(order.id);
		expect(orderAfterRepairRollback?.status).toBe(
			AgentOrderStatus.CHECKOUT_CREATED,
		);
		await handlePaymentCallbackDurable(
			callback,
			context,
			kit.internalAdapter,
			kit.adapter,
			DEFAULT_VERSION,
		);
		const repairedCompleteOrder = await kit.internalAdapter.findAgentOrderById(
			order.id,
		);
		expect(repairedCompleteOrder?.status).toBe(AgentOrderStatus.COMPLETED);

		await kit.internalAdapter.updateCheckoutSession(first.checkout_session.id, {
			status: CheckoutSessionStatus.OPEN,
		});
		await kit.unguardedQuery(
			["events"],
			"delete from events where type = $1 and object_id = $2",
			["checkout_session.completed", stripPrefix(first.checkout_session.id)],
		);
		await kit.unguardedQuery(
			["agent_orders"],
			"update agent_orders set status = $2 where id = $1",
			[stripPrefix(order.id), AgentOrderStatus.CHECKOUT_CREATED],
		);
		await handlePaymentCallbackDurable(
			callback,
			context,
			kit.internalAdapter,
			kit.adapter,
			DEFAULT_VERSION,
		);
		const reconciledSession =
			await kit.internalAdapter.findCheckoutSessionByAgentOrderId(order.id);
		expect(reconciledSession?.status).toBe(CheckoutSessionStatus.COMPLETE);
		const reconciledOrder = await kit.internalAdapter.findAgentOrderById(
			order.id,
		);
		expect(reconciledOrder?.status).toBe(AgentOrderStatus.COMPLETED);
		const expiredQuote = agentQuoteResponseSchema.parse(
			await (
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: identity.id,
						customer_id: customer.id,
						authorization_policy_id: policy.id,
						line_items: [{ price_id: price.id, quantity: 1 }],
					},
				})
			).json(),
		);
		await kit.pool.query(
			"update agent_quotes set expires_at = now() - interval '1 minute' where id = $1",
			[stripPrefix(expiredQuote.id)],
		);
		const acceptedExpiredQuote = await kit.internalAdapter.acceptOpenAgentQuote(
			expiredQuote.id,
		);
		expect(acceptedExpiredQuote).toBeNull();
	}, 30_000);

	test("requires distinct approval attestations before checkout", async () => {
		await kit.reset();
		const { order, paymentMethod } = await createPendingOrder({
			requiredApprovals: 2,
		});
		expect(order.required_approvals).toBe(2);
		expect(order.approval_count).toBe(0);

		const firstApproval = agentOrderResponseSchema.parse(
			await (
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
						metadata: { role: "manager" },
					},
				})
			).json(),
		);
		expect(firstApproval.status).toBe(AgentOrderStatus.REQUIRES_APPROVAL);
		expect(firstApproval.approval_count).toBe(1);

		const duplicateApproval = agentOrderResponseSchema.parse(
			await (
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
					},
				})
			).json(),
		);
		expect(duplicateApproval.approval_count).toBe(1);

		const checkoutInput = {
			payment_method_id: paymentMethod.id,
			success_url: "/success",
			cancel_url: "/cancel",
		};
		const pendingApprovalError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: checkoutInput,
			}),
		);
		expect(pendingApprovalError.errorCode).toBe("AGENT_ORDER_NOT_APPROVED");

		const firstApprovalList = agentOrderApprovalListResponseSchema.parse(
			await (
				await invoke(listAgentOrderApprovals(rateLimiters), context, {
					method: "GET",
					params: { id: order.id },
					query: {},
				})
			).json(),
		);
		expect(firstApprovalList.data).toHaveLength(1);
		expect(firstApprovalList.data[0]?.approved_by_id).toBe("operator-1");
		expect(firstApprovalList.data[0]?.metadata).toEqual({ role: "manager" });

		const approved = agentOrderResponseSchema.parse(
			await (
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-2",
					},
				})
			).json(),
		);
		expect(approved.status).toBe(AgentOrderStatus.APPROVED);
		expect(approved.approval_count).toBe(2);
		expect(approved.approved_by_id).toBe("operator-2");

		const approvalList = agentOrderApprovalListResponseSchema.parse(
			await (
				await invoke(listAgentOrderApprovals(rateLimiters), context, {
					method: "GET",
					params: { id: order.id },
					query: {},
				})
			).json(),
		);
		expect(approvalList.data).toHaveLength(2);

		const checkoutResponse = await invoke(
			createAgentOrderCheckoutSession(rateLimiters),
			context,
			{
				params: { id: order.id },
				body: checkoutInput,
			},
		);
		expect(checkoutResponse.status).toBe(201);
	}, 30_000);

	test("serializes concurrent distinct and duplicate approvals", async () => {
		await kit.reset();
		const { order } = await createPendingOrder({ requiredApprovals: 2 });
		const approvalResponses = await Promise.all(
			["operator-1", "operator-2"].map((approvedById) =>
				invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: approvedById,
					},
				}),
			),
		);
		expect(approvalResponses.every((response) => response.status === 200)).toBe(
			true,
		);
		const completedApprovalOrder = await kit.internalAdapter.findAgentOrderById(
			order.id,
		);
		expect(completedApprovalOrder?.status).toBe(AgentOrderStatus.APPROVED);
		expect(completedApprovalOrder?.approval_count).toBe(2);
		const approvals = await kit.internalAdapter.listAgentOrderApprovals(
			order.id,
		);
		expect(approvals.data).toHaveLength(2);

		await kit.reset();
		const duplicateCase = await createPendingOrder();
		const duplicateResponses = await Promise.all(
			[1, 2].map(() =>
				invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: duplicateCase.order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
					},
				}),
			),
		);
		expect(
			duplicateResponses.every((response) => response.status === 200),
		).toBe(true);
		const duplicateOrder = await kit.internalAdapter.findAgentOrderById(
			duplicateCase.order.id,
		);
		expect(duplicateOrder?.approval_count).toBe(1);
		const duplicateApprovals =
			await kit.internalAdapter.listAgentOrderApprovals(duplicateCase.order.id);
		expect(duplicateApprovals.data).toHaveLength(1);
	}, 30_000);

	test("counts one approver once across case and padding differences", async () => {
		await kit.reset();
		const { order } = await createPendingOrder({ requiredApprovals: 2 });
		const responses = await Promise.all(
			["alice", "Alice", "  ALICE "].map((approvedById) =>
				invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: { approved_by_type: "human", approved_by_id: approvedById },
				}),
			),
		);
		expect(responses.every((response) => response.status === 200)).toBe(true);
		const pending = await kit.internalAdapter.findAgentOrderById(order.id);
		expect(pending?.status).toBe(AgentOrderStatus.REQUIRES_APPROVAL);
		expect(pending?.approval_count).toBe(1);
		const approvals = await kit.internalAdapter.listAgentOrderApprovals(
			order.id,
		);
		expect(approvals.data.map((approval) => approval.approved_by_id)).toEqual([
			"alice",
		]);
	}, 30_000);

	test("records rejection without creating a payment", async () => {
		await kit.reset();
		const { order, paymentMethod } = await createPendingOrder();
		const rejected = agentOrderResponseSchema.parse(
			await (
				await invoke(rejectAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						rejected_by_type: "human",
						rejected_by_id: "operator-3",
						reason: "  Incorrect quantity ",
					},
				})
			).json(),
		);
		expect(rejected.status).toBe(AgentOrderStatus.REJECTED);
		expect(rejected.rejection_reason).toBe("Incorrect quantity");
		expect(rejected.rejected_by_id).toBe("operator-3");
		expect(rejected.payment_intent_id).toBeNull();
		const rejectionRetry = agentOrderResponseSchema.parse(
			await (
				await invoke(rejectAgentOrder(rateLimiters), context, {
					params: { id: order.id },
					body: {
						rejected_by_type: "human",
						rejected_by_id: "operator-3",
						reason: "Incorrect quantity",
					},
				})
			).json(),
		);
		expect(rejectionRetry.id).toBe(rejected.id);
		expect(rejectionRetry.status).toBe(AgentOrderStatus.REJECTED);

		const approvalError = await expectApiError(() =>
			invoke(approveAgentOrder(rateLimiters), context, {
				params: { id: order.id },
				body: {
					approved_by_type: "human",
					approved_by_id: "operator-4",
				},
			}),
		);
		expect(approvalError.errorCode).toBe("AGENT_ORDER_APPROVAL_NOT_REQUIRED");

		const checkoutError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: order.id },
				body: {
					payment_method_id: paymentMethod.id,
					success_url: "/success",
					cancel_url: "/cancel",
				},
			}),
		);
		expect(checkoutError.errorCode).toBe("AGENT_ORDER_NOT_APPROVED");
		expect(
			await kit.internalAdapter.findCheckoutSessionByAgentOrderId(order.id),
		).toBeNull();
	}, 30_000);

	test("expires approval windows before approval and checkout", async () => {
		await kit.reset();
		const pending = await createPendingOrder({ approvalWindowMinutes: 1 });
		await kit.pool.query(
			"update agent_orders set approval_expires_at = now() - interval '1 minute' where id = $1",
			[stripPrefix(pending.order.id)],
		);
		const expiredApprovalError = await expectApiError(() =>
			invoke(approveAgentOrder(rateLimiters), context, {
				params: { id: pending.order.id },
				body: {
					approved_by_type: "human",
					approved_by_id: "operator-1",
				},
			}),
		);
		expect(expiredApprovalError.errorCode).toBe("AGENT_ORDER_APPROVAL_EXPIRED");
		const expiredPendingOrder = await kit.internalAdapter.findAgentOrderById(
			pending.order.id,
		);
		expect(expiredPendingOrder?.status).toBe(AgentOrderStatus.EXPIRED);

		await kit.reset();
		const ready = await createPendingOrder({ approvalWindowMinutes: 1 });
		const approved = agentOrderResponseSchema.parse(
			await (
				await invoke(approveAgentOrder(rateLimiters), context, {
					params: { id: ready.order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
					},
				})
			).json(),
		);
		expect(approved.status).toBe(AgentOrderStatus.APPROVED);
		await kit.pool.query(
			"update agent_orders set approval_expires_at = now() - interval '1 minute' where id = $1",
			[stripPrefix(ready.order.id)],
		);
		const expiredCheckoutError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: ready.order.id },
				body: {
					payment_method_id: ready.paymentMethod.id,
					success_url: "/success",
					cancel_url: "/cancel",
				},
			}),
		);
		expect(expiredCheckoutError.errorCode).toBe("AGENT_ORDER_APPROVAL_EXPIRED");
		const expiredApprovedOrder = await kit.internalAdapter.findAgentOrderById(
			ready.order.id,
		);
		expect(expiredApprovedOrder?.status).toBe(AgentOrderStatus.EXPIRED);
		expect(
			await kit.internalAdapter.findCheckoutSessionByAgentOrderId(
				ready.order.id,
			),
		).toBeNull();
	}, 30_000);

	test("issues a new checkout session after the previous one expires", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		await invoke(approveAgentOrder(rateLimiters), context, {
			params: { id: pending.order.id },
			body: {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			},
		});
		const checkoutInput = {
			payment_method_id: pending.paymentMethod.id,
			success_url: "/success",
			cancel_url: "/cancel",
		};
		const first = checkoutResultSchema.parse(
			await (
				await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: pending.order.id },
					body: checkoutInput,
				})
			).json(),
		);
		await expireOpenCheckoutSession(
			context,
			stripPrefix(first.checkout_session.id),
			AuditActor.SYSTEM,
		);
		const orderAfterExpiry = await kit.internalAdapter.findAgentOrderById(
			pending.order.id,
		);
		expect(orderAfterExpiry?.status).toBe(AgentOrderStatus.CHECKOUT_CREATED);

		const replacement = await invoke(
			createAgentOrderCheckoutSession(rateLimiters),
			context,
			{ params: { id: pending.order.id }, body: checkoutInput },
		);
		expect(replacement.status).toBe(201);
		const second = checkoutResultSchema.parse(await replacement.json());
		expect(second.checkout_session.id).not.toBe(first.checkout_session.id);
		expect(second.checkout_session.status).toBe(CheckoutSessionStatus.OPEN);
		expect(second.order.status).toBe(AgentOrderStatus.CHECKOUT_CREATED);
		expect(second.order.checkout_session_id).toBe(second.checkout_session.id);
	}, 30_000);

	test("turns a recurring quote into a subscription order with its first invoice", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${crypto.randomUUID()}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 500,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const quote = agentQuoteResponseSchema.parse(
			await (
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: pending.identity.id,
						customer_id: pending.customer.id,
						authorization_policy_id: pending.policy.id,
						line_items: [{ price_id: price.id, quantity: 1 }],
					},
				})
			).json(),
		);
		expect(quote.mode).toBe("SUBSCRIPTION");
		const order = agentOrderResponseSchema.parse(
			await (
				await invoke(createAgentOrder(rateLimiters), context, {
					body: { quote_id: quote.id },
				})
			).json(),
		);
		expect(order.mode).toBe("SUBSCRIPTION");
		await invoke(approveAgentOrder(rateLimiters), context, {
			params: { id: order.id },
			body: { approved_by_type: "human", approved_by_id: "operator-1" },
		});
		const checkout = checkoutResultSchema.parse(
			await (
				await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: order.id },
					body: {
						payment_method_id: pending.paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				})
			).json(),
		);
		expect(checkout.order.status).toBe(AgentOrderStatus.CHECKOUT_CREATED);
		expect(checkout.order.invoice_id).not.toBeNull();
		const session = await kit.internalAdapter.findCheckoutSessionById(
			stripPrefix(checkout.checkout_session.id),
		);
		expect(session?.subscription_id).not.toBeNull();
		const invoice = await kit.internalAdapter.findInvoiceById(
			stripPrefix(checkout.order.invoice_id ?? ""),
		);
		expect(invoice?.amount_due).toBe(order.total_amount);
	}, 30_000);

	test("cancels an order with an open checkout session and refuses further checkout", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		await invoke(approveAgentOrder(rateLimiters), context, {
			params: { id: pending.order.id },
			body: { approved_by_type: "human", approved_by_id: "operator-1" },
		});
		const checkoutInput = {
			payment_method_id: pending.paymentMethod.id,
			success_url: "/success",
			cancel_url: "/cancel",
		};
		const checkout = checkoutResultSchema.parse(
			await (
				await invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: pending.order.id },
					body: checkoutInput,
				})
			).json(),
		);

		const canceled = agentOrderResponseSchema.parse(
			await (
				await invoke(cancelAgentOrder(rateLimiters), context, {
					params: { id: pending.order.id },
				})
			).json(),
		);
		expect(canceled.status).toBe(AgentOrderStatus.CANCELED);
		const session = await kit.internalAdapter.findCheckoutSessionById(
			stripPrefix(checkout.checkout_session.id),
		);
		expect(session?.status).toBe(CheckoutSessionStatus.EXPIRED);

		const retry = agentOrderResponseSchema.parse(
			await (
				await invoke(cancelAgentOrder(rateLimiters), context, {
					params: { id: pending.order.id },
				})
			).json(),
		);
		expect(retry.status).toBe(AgentOrderStatus.CANCELED);

		const checkoutError = await expectApiError(() =>
			invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
				params: { id: pending.order.id },
				body: checkoutInput,
			}),
		);
		expect(checkoutError.errorCode).toBe("AGENT_ORDER_NOT_APPROVED");
	}, 30_000);

	test("refuses to cancel an order that still awaits approval", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		const error = await expectApiError(() =>
			invoke(cancelAgentOrder(rateLimiters), context, {
				params: { id: pending.order.id },
			}),
		);
		expect(error.errorCode).toBe("AGENT_ORDER_CANCELLATION_NOT_ALLOWED");
	}, 30_000);

	test("cancels an open quote and refuses to cancel an accepted one", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		const openQuote = agentQuoteResponseSchema.parse(
			await (
				await invoke(createAgentQuote(rateLimiters), context, {
					body: {
						agent_identity_id: pending.identity.id,
						customer_id: pending.customer.id,
						authorization_policy_id: pending.policy.id,
						line_items: pending.quote.line_items.map((item) => ({
							price_id: item.price_id,
							quantity: item.quantity,
						})),
					},
				})
			).json(),
		);
		const canceled = agentQuoteResponseSchema.parse(
			await (
				await invoke(cancelAgentQuote(rateLimiters), context, {
					params: { id: openQuote.id },
				})
			).json(),
		);
		expect(canceled.status).toBe(AgentQuoteStatus.CANCELED);

		const orderError = await expectApiError(() =>
			invoke(createAgentOrder(rateLimiters), context, {
				body: { quote_id: openQuote.id },
			}),
		);
		expect(orderError.errorCode).toBe("AGENT_QUOTE_NOT_OPEN");

		const acceptedError = await expectApiError(() =>
			invoke(cancelAgentQuote(rateLimiters), context, {
				params: { id: pending.quote.id },
			}),
		);
		expect(acceptedError.errorCode).toBe("AGENT_QUOTE_NOT_OPEN");
	}, 30_000);

	test("sends agent_quote.updated with the accepted quote when an order is created", async () => {
		await kit.reset();
		const pending = await createPendingOrder();

		const { rows } = await kit.pool.query<{
			data: {
				agent_quote: { status: string; accepted_at: number | null };
				previous_attributes: { status: string };
			};
		}>("select data from events where type = $1 and object_id = $2", [
			"agent_quote.updated",
			stripPrefix(pending.quote.id),
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]!.data.agent_quote).toMatchObject({
			status: AgentQuoteStatus.ACCEPTED,
			accepted_at: expect.any(Number),
		});
		expect(rows[0]!.data.previous_attributes.status).toBe(
			AgentQuoteStatus.OPEN,
		);
	}, 30_000);

	test("answers a repeated create call with the first response and one row", async () => {
		await kit.reset();
		const pending = await createPendingOrder();
		const count = async (table: string) =>
			Number(
				(await kit.pool.query(`select count(*) as total from ${table}`)).rows[0]
					.total,
			);
		const send = async (
			endpoint: AgentRouteEndpoint,
			key: string,
			body: JsonObject,
		) =>
			await (
				await invoke(endpoint, context, {
					body,
					headers: { "Idempotency-Key": key },
				})
			).json();

		const identityBody = { name: "Retry agent" };
		const firstIdentity = await send(
			createAgentIdentity(rateLimiters),
			"identity-key-1",
			identityBody,
		);
		const identities = await count("agent_identities");
		const secondIdentity = await send(
			createAgentIdentity(rateLimiters),
			"identity-key-1",
			identityBody,
		);
		expect(secondIdentity).toEqual(firstIdentity);
		expect(await count("agent_identities")).toBe(identities);

		const policyBody = {
			agent_identity_id: pending.identity.id,
			name: "Retry policy",
			limits: [{ currency: Currency.KES, max_amount: 1_000 }],
		};
		const firstPolicy = await send(
			createAgentAuthorizationPolicy(rateLimiters),
			"policy-key-1",
			policyBody,
		);
		const policies = await count("agent_authorization_policies");
		const secondPolicy = await send(
			createAgentAuthorizationPolicy(rateLimiters),
			"policy-key-1",
			policyBody,
		);
		expect(secondPolicy).toEqual(firstPolicy);
		expect(await count("agent_authorization_policies")).toBe(policies);

		const quoteBody = {
			agent_identity_id: pending.identity.id,
			customer_id: pending.customer.id,
			authorization_policy_id: pending.policy.id,
			line_items: pending.quote.line_items.map((item) => ({
				price_id: item.price_id,
				quantity: item.quantity,
			})),
		};
		const firstQuote = await send(
			createAgentQuote(rateLimiters),
			"quote-key-1",
			quoteBody,
		);
		const quotes = await count("agent_quotes");
		const secondQuote = await send(
			createAgentQuote(rateLimiters),
			"quote-key-1",
			quoteBody,
		);
		expect(secondQuote).toEqual(firstQuote);
		expect(await count("agent_quotes")).toBe(quotes);

		const reuse = await expectApiError(() =>
			send(createAgentIdentity(rateLimiters), "identity-key-1", {
				name: "Another agent",
			}),
		);
		expect(reuse.errorCode).toBe("IDEMPOTENCY_KEY_REUSE");

		const withoutKey = await Promise.all(
			[1, 2].map(() =>
				invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: "Keyless agent" },
				}),
			),
		);
		expect(withoutKey.every((response) => response.status === 201)).toBe(true);
		expect(await count("agent_identities")).toBe(identities + 2);
	}, 30_000);

	test("rechecks approval deadlines at locked commit points", async () => {
		await kit.reset();
		const approvalCase = await createPendingOrder();
		let approvalLockObserved = false;
		const lateApprovalAdapter: typeof kit.internalAdapter = {
			...kit.internalAdapter,
			updateAgentOrderIfStatus: async (
				orderId,
				expectedStatuses,
				update,
				conditions,
			) => {
				const result = await kit.internalAdapter.updateAgentOrderIfStatus(
					orderId,
					expectedStatuses,
					update,
					conditions,
				);
				if (
					!approvalLockObserved &&
					update.status === AgentOrderStatus.REQUIRES_APPROVAL
				) {
					approvalLockObserved = true;
					return result
						? {
								...result,
								approval_expires_at: Math.floor(Date.now() / 1000) - 1,
							}
						: result;
				}
				return result;
			},
		};
		const lateApprovalError = await expectApiError(() =>
			invoke(
				approveAgentOrder(rateLimiters),
				{ ...context, internalAdapter: lateApprovalAdapter },
				{
					params: { id: approvalCase.order.id },
					body: {
						approved_by_type: "human",
						approved_by_id: "operator-1",
					},
				},
			),
		);
		expect(lateApprovalError.errorCode).toBe("AGENT_ORDER_APPROVAL_EXPIRED");
		expect(
			await kit.internalAdapter.countAgentOrderApprovals(approvalCase.order.id),
		).toBe(0);

		await kit.reset();
		const rejectionCase = await createPendingOrder();
		let rejectionLockObserved = false;
		const lateRejectionAdapter: typeof kit.internalAdapter = {
			...kit.internalAdapter,
			updateAgentOrderIfStatus: async (
				orderId,
				expectedStatuses,
				update,
				conditions,
			) => {
				const result = await kit.internalAdapter.updateAgentOrderIfStatus(
					orderId,
					expectedStatuses,
					update,
					conditions,
				);
				if (
					!rejectionLockObserved &&
					update.status === AgentOrderStatus.REQUIRES_APPROVAL
				) {
					rejectionLockObserved = true;
					return result
						? {
								...result,
								approval_expires_at: Math.floor(Date.now() / 1000) - 1,
							}
						: result;
				}
				return result;
			},
		};
		const lateRejectionError = await expectApiError(() =>
			invoke(
				rejectAgentOrder(rateLimiters),
				{ ...context, internalAdapter: lateRejectionAdapter },
				{
					params: { id: rejectionCase.order.id },
					body: {
						rejected_by_type: "human",
						rejected_by_id: "operator-1",
						reason: "Too late",
					},
				},
			),
		);
		expect(lateRejectionError.errorCode).toBe("AGENT_ORDER_APPROVAL_EXPIRED");
		const expiredRejectionOrder = await kit.internalAdapter.findAgentOrderById(
			rejectionCase.order.id,
		);
		expect(expiredRejectionOrder?.status).toBe(AgentOrderStatus.EXPIRED);

		await kit.reset();
		const checkoutCase = await createPendingOrder();
		await invoke(approveAgentOrder(rateLimiters), context, {
			params: { id: checkoutCase.order.id },
			body: {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			},
		});
		let checkoutTransitionObserved = false;
		const lateCheckoutAdapter: typeof kit.internalAdapter = {
			...kit.internalAdapter,
			updateAgentOrderIfStatus: async (
				orderId,
				expectedStatuses,
				update,
				conditions,
			) => {
				let effectiveConditions = conditions;
				if (
					!checkoutTransitionObserved &&
					update.status === AgentOrderStatus.CHECKOUT_CREATED
				) {
					checkoutTransitionObserved = true;
					effectiveConditions = {
						approval_expires_after: checkoutCase.order.approval_expires_at + 1,
					};
				}
				return kit.internalAdapter.updateAgentOrderIfStatus(
					orderId,
					expectedStatuses,
					update,
					effectiveConditions,
				);
			},
		};
		const lateCheckoutError = await expectApiError(() =>
			invoke(
				createAgentOrderCheckoutSession(rateLimiters),
				{ ...context, internalAdapter: lateCheckoutAdapter },
				{
					params: { id: checkoutCase.order.id },
					body: {
						payment_method_id: checkoutCase.paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				},
			),
		);
		expect(lateCheckoutError.errorCode).toBe("AGENT_ORDER_APPROVAL_EXPIRED");
		expect(
			await kit.internalAdapter.findCheckoutSessionByAgentOrderId(
				checkoutCase.order.id,
			),
		).toBeNull();
		const expiredCheckoutOrder = await kit.internalAdapter.findAgentOrderById(
			checkoutCase.order.id,
		);
		expect(expiredCheckoutOrder?.status).toBe(AgentOrderStatus.EXPIRED);
	}, 30_000);

	describe("an approved order whose agent or policy was switched off", () => {
		const approve = async (orderId: string) =>
			agentOrderResponseSchema.parse(
				await (
					await invoke(approveAgentOrder(rateLimiters), context, {
						params: { id: orderId },
						body: { approved_by_type: "human", approved_by_id: "operator-1" },
					})
				).json(),
			);

		const countRows = async (
			table: "checkout_sessions" | "payment_intents",
		) => {
			const { rows } = await kit.pool.query<{ count: string }>(
				`select count(*)::text as count from ${table}`,
			);
			return Number(rows[0]?.count);
		};

		const expectNoPaymentCreated = async (orderId: string) => {
			expect(await countRows("checkout_sessions")).toBe(0);
			expect(await countRows("payment_intents")).toBe(0);
			expect(
				await kit.internalAdapter.findCheckoutSessionByAgentOrderId(orderId),
			).toBeNull();
			const order = await kit.internalAdapter.findAgentOrderById(orderId);
			expect(order?.status).toBe(AgentOrderStatus.APPROVED);
			expect(order?.checkout_session_id ?? null).toBeNull();
			expect(order?.payment_intent_id ?? null).toBeNull();
		};

		test("a revoked agent identity refuses checkout with AGENT_IDENTITY_NOT_ACTIVE and creates no payment", async () => {
			await kit.reset();
			const pending = await createPendingOrder();
			await approve(pending.order.id);
			const revoked = await invoke(updateAgentIdentity(rateLimiters), context, {
				method: "POST",
				params: { id: pending.identity.id },
				body: { status: AgentIdentityStatus.REVOKED },
			});
			expect(revoked.status).toBe(200);

			const error = await expectApiError(() =>
				invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: pending.order.id },
					body: {
						payment_method_id: pending.paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				}),
			);

			expect(error.errorCode).toBe("AGENT_IDENTITY_NOT_ACTIVE");
			await expectNoPaymentCreated(pending.order.id);
		}, 30_000);

		test("an inactive authorization policy refuses checkout with AGENT_AUTHORIZATION_POLICY_INACTIVE and creates no payment", async () => {
			await kit.reset();
			const pending = await createPendingOrder();
			await approve(pending.order.id);
			const deactivated = await invoke(
				updateAgentAuthorizationPolicy(rateLimiters),
				context,
				{
					method: "POST",
					params: { id: pending.policy.id },
					body: { active: false },
				},
			);
			expect(deactivated.status).toBe(200);

			const error = await expectApiError(() =>
				invoke(createAgentOrderCheckoutSession(rateLimiters), context, {
					params: { id: pending.order.id },
					body: {
						payment_method_id: pending.paymentMethod.id,
						success_url: "/success",
						cancel_url: "/cancel",
					},
				}),
			);

			expect(error.errorCode).toBe("AGENT_AUTHORIZATION_POLICY_INACTIVE");
			await expectNoPaymentCreated(pending.order.id);
		}, 30_000);
	});

	test("rejects a policy owned by another agent", async () => {
		await kit.reset();
		const firstIdentity = agentIdentityResponseSchema.parse(
			await (
				await invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: "Policy owner" },
				})
			).json(),
		);
		const secondIdentity = agentIdentityResponseSchema.parse(
			await (
				await invoke(createAgentIdentity(rateLimiters), context, {
					body: { name: "Other agent" },
				})
			).json(),
		);
		const policy = agentAuthorizationPolicyResponseSchema.parse(
			await (
				await invoke(createAgentAuthorizationPolicy(rateLimiters), context, {
					body: {
						agent_identity_id: firstIdentity.id,
						name: "Owner policy",
						limits: [{ currency: Currency.KES, max_amount: 1_000 }],
					},
				})
			).json(),
		);
		const customer = await kit.internalAdapter.createCustomer(
			customerCreateSchema.parse({
				email: `agent-mismatch-${Date.now()}@example.com`,
				first_name: "Mismatch",
			}),
		);
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Mismatch product ${Date.now()}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 10,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			}),
		);

		const error = await expectApiError(() =>
			invoke(createAgentQuote(rateLimiters), context, {
				body: {
					agent_identity_id: secondIdentity.id,
					customer_id: customer.id,
					authorization_policy_id: policy.id,
					line_items: [{ price_id: price.id, quantity: 1 }],
				},
			}),
		);
		expect(error.errorCode).toBe("AGENT_AUTHORIZATION_POLICY_MISMATCH");
	});

	test("rejects a quote with more line items than a checkout session holds", async () => {
		const error = await invoke(createAgentQuote(rateLimiters), context, {
			body: {
				agent_identity_id: "agi_01923f3a-7c2e-7000-8000-000000000001",
				customer_id: "cus_01923f3a-7c2e-7000-8000-000000000004",
				authorization_policy_id: "agp_01923f3a-7c2e-7000-8000-000000000002",
				line_items: Array.from(
					{ length: MAX_CHECKOUT_SESSION_LINE_ITEMS + 1 },
					() => ({
						price_id: "price_01923f3a-7c2e-7000-8000-000000000003",
						quantity: 1,
					}),
				),
			},
		}).then(() => null, toCallError);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			errorCode: "VALIDATION_ERROR",
			statusCode: 400,
		});
	});
});
