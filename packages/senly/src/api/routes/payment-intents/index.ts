import { isDeepStrictEqual } from "node:util";

import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
	paymentErrorFor,
} from "@senly/errors";
import {
	paymentIntentLifecycle,
	transitionPaymentIntent,
} from "@senly/machines/payment_intent/payment_intent.transition.machine";
import type { Currency, Providers } from "@senly/shared";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";
import * as z from "zod";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { settleC2BConfirmationBody } from "@/core/api/routes/providers/daraja-c2b";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import {
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	lastErrorOpenApi,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { replayedBody } from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	runCustomerBalanceEffects,
	stalePaymentIntentAmount,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	idempotencyRequestHashes,
	readIdempotencyKey,
	renewIdempotencyLock,
	settleIdempotencyFailure,
	violatesConstraint,
} from "@/core/idempotency";
import { SETTLEABLE_INVOICE_STATUSES } from "@/core/invoices/settle-invoice";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import {
	earlierCheckoutRequestIds,
	hasInitiationClaim,
	promptPhoneNumbers,
	providerMetadataRecord,
} from "@/core/payments/initiation-attempt";
import {
	refuseAmountNotWholeShillings,
	refuseUnchargeableAmount,
} from "@/core/payments/money-scale";
import {
	emitPaymentProgress,
	PaymentProgress,
} from "@/core/payments/progress-events";
import { PaymentPromptEnqueueError } from "@/core/payments/prompt-enqueue-error";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import { creditReconciledPaymentIntent } from "@/core/payments/stk-reconciliation";
import {
	assertDarajaCallbackSourceNotBlocked,
	isRejectedDarajaCallback,
	recordDarajaCallbackFailure,
} from "@/core/providers/daraja/callback-failure-limit";
import type {
	CallbackLog,
	CallbackLogClose,
} from "@/core/providers/daraja/callback-log";
import {
	c2bReceiptLinks,
	callbackErrorClose,
	callbackKindForEnvelope,
	closeCallbackLog,
	darajaCallbackOutcome,
	openCallbackLog,
	PULLED_RECOVERY_OUTCOMES,
} from "@/core/providers/daraja/callback-log";
import { assertAllowedDarajaCallbackSource } from "@/core/providers/daraja/callback-source";
import {
	checkStkCallbackToken,
	extractStkCheckoutRequestId,
	getCallbackTokenSecret,
	isStkCallbackBody,
	verifyCallbackToken,
} from "@/core/providers/daraja/callback-token";
import {
	darajaCallbackEnvelope,
	mayOwnUnrecordedStkPrompt,
	processDarajaCallback,
} from "@/core/providers/daraja/process";
import type {
	ExternalReversalCreateRequest,
	PaymentIntentCancelRequest,
	PaymentIntentConfirmRequest,
	PaymentIntentCreateRequest,
	PaymentIntentListRequest,
	PaymentIntentResponse,
	PaymentIntentUpdateRequest,
} from "@/core/schemas";
import {
	externalReversalCreateRequestSchema,
	paymentIntentCancelRequestSchema,
	paymentIntentConfirmRequestSchema,
	paymentIntentCreateRequestSchema,
	paymentIntentCreditBalanceRequestSchema,
	paymentIntentListRequestSchema,
	paymentIntentRetrieveRequestSchema,
	paymentIntentUpdateRequestSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import type { Metadata } from "@/core/utils/metadata";
import {
	getCallbackSourceIp,
	getAuditIpAddress,
} from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";
import { paymentPromptLimitResponse } from "../pay/link-payment";
import { refundResponseOpenApiSchema } from "../refunds";

const paymentIntentResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("pi"),
		object: { type: "string", enum: ["payment_intent"] },
		amount: { type: "integer" },
		currency: { type: "string", enum: ["KES"] },
		customer_id: publicIdOpenApi("cus"),
		phone_number: { type: "string" },
		provider: { type: "string", enum: [PaymentProviders.DARAJA] },
		status: {
			type: "string",
			enum: [
				"REQUIRES_CONFIRMATION",
				"PROCESSING",
				"REQUIRES_ACTION",
				"SUCCEEDED",
				"FAILED",
				"CANCELED",
			],
		},
		provider_transaction_id: { type: "string", nullable: true },
		provider_metadata: {
			type: "object",
			nullable: true,
			description:
				"M-PESA references: merchant_request_id, checkout_request_id, provider_receipt_number, result_code, result_desc and provider_callback_id, plus STK prompt state such as initiation_attempt and prompt_sent_at. Holds no payer name, phone number or raw callback body; GET /provider_callbacks/{id} returns the redacted body.",
		},
		idempotency_key: { type: "string", nullable: true },
		description: { type: "string", nullable: true },
		subscription_id: publicIdOpenApi("sub", { nullable: true }),
		invoice_id: publicIdOpenApi("in", { nullable: true }),
		last_error: lastErrorOpenApi("payment"),
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		metadata: {
			type: "object",
			additionalProperties: { type: "string" },
		},
		created_at: { type: "integer", description: "Unix timestamp" },
		updated_at: { type: "integer", nullable: true },
		completed_at: { type: "integer", nullable: true },
		canceled_at: { type: "integer", nullable: true },
	},
	required: [
		"id",
		"object",
		"amount",
		"currency",
		"customer_id",
		"phone_number",
		"provider",
		"status",
		"metadata",
		"created_at",
	],
};

const paymentIntentListResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["list"] },
		data: {
			type: "array",
			items: paymentIntentResponseOpenApiSchema,
		},
		has_more: {
			type: "boolean",
			description: "Whether there are more results available after this page",
		},
		url: { type: "string" },
	},
	required: ["object", "data", "has_more", "url"],
};

type PaymentIntentRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

type PaymentIntentRequestEventMeta = {
	requestId: string | null;
	method: string | null;
	route: string;
	statusCode: number;
	durationMs: number;
	userAgent: string | null;
	forwardedFor: string | null;
	realIp: string | null;
};

type PaymentIntentApiEventMeta = {
	id: string;
	type: string;
	objectType: string | null;
	objectId: string | null;
	apiVersion: string;
};

const getPaymentIntentRequestMeta = (
	ctx: PaymentIntentRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): PaymentIntentRequestEventMeta => {
	return {
		requestId: ctx.context.requestId ?? null,
		method: ctx.request?.method ?? null,
		route,
		statusCode,
		durationMs: getDurationMs(startedAt),
		userAgent: ctx.request?.headers.get("user-agent") ?? null,
		forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
		realIp: ctx.request?.headers.get("x-real-ip") ?? null,
	};
};

const getPaymentIntentApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string;
	} | null,
): PaymentIntentApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type,
				objectId: event.object_id,
				apiVersion: event.api_version,
			}
		: null;

const emitPaymentIntentFailure = (
	ctx: PaymentIntentRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		paymentIntentId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "payment_intent",
			action: options.type.replace(/^payment_intent\./, ""),
			outcome: "failed",
			resource: options.paymentIntentId
				? { id: options.paymentIntentId }
				: null,
			request: getPaymentIntentRequestMeta(
				ctx,
				options.route,
				options.startedAt,
				errorMeta.statusCode,
			),
			details: {
				input: options.input ?? null,
			},
			error: errorMeta,
		}),
	});
};

const requirePaymentQueues = (
	ctx: PaymentIntentRouteContext,
): InternalQueues => {
	const queues = ctx.context.internalQueues;

	if (!queues) {
		throw new ApiError(
			"Payment queues are not configured",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}

	return queues;
};

const requireApiEvent = (
	event: PaymentIntentApiEventMeta | null,
): PaymentIntentApiEventMeta => {
	if (!event) {
		throw new Error("Expected payment intent API event to exist");
	}

	return event;
};

const getPaymentIntentAuditContext = (
	ctx: PaymentIntentRouteContext,
	apiVersion: string,
) => {
	return {
		api_version: apiVersion,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
		...(ctx.context.requestId
			? { metadata: { request_id: ctx.context.requestId } }
			: {}),
	};
};

const assertInvoiceAcceptsPayment = (
	invoice: {
		id: string;
		customer_id: string;
		status: string;
		amount_due: number;
	},
	payment: { customerId: string; amount: number },
) => {
	if (stripPrefix(invoice.customer_id) !== stripPrefix(payment.customerId)) {
		throw new ApiError(
			`Invoice ${invoice.id} belongs to customer ${invoice.customer_id}; set customer_id to ${invoice.customer_id}`,
			"INVOICE_CUSTOMER_MISMATCH",
			400,
		);
	}
	if (
		!SETTLEABLE_INVOICE_STATUSES.some((status) => status === invoice.status)
	) {
		throw new ApiError(
			`Invoice ${invoice.id} is ${invoice.status}; only ${SETTLEABLE_INVOICE_STATUSES.join(" or ")} invoices accept payments`,
			"INVOICE_NOT_OPEN",
			409,
		);
	}
	if (payment.amount > invoice.amount_due) {
		throw new ApiError(
			`Amount ${payment.amount} exceeds the ${invoice.amount_due} due on invoice ${invoice.id}; set amount to at most ${invoice.amount_due}`,
			"PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
			400,
		);
	}
};

const INITIATION_UNSENT_SOURCES = paymentIntentLifecycle.sources({
	type: "INITIATION_UNSENT",
});

const revertUnsentConfirmation = (
	ctx: PaymentIntentRouteContext,
	paymentIntent: PaymentIntentResponse,
) =>
	atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			if (paymentIntent.invoice_id) {
				await ctx.context.internalAdapter.lockInvoice(paymentIntent.invoice_id);
			}
			await ctx.context.internalAdapter.lockPaymentIntent(paymentIntent.id);
			const live = await ctx.context.internalAdapter.findPaymentIntentById(
				paymentIntent.id,
			);
			if (!live || hasInitiationClaim(live)) return null;
			const reverted =
				await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntent.id,
					INITIATION_UNSENT_SOURCES,
					{
						status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
						last_error: paymentErrorFor(
							"payment_initiation_failed",
							realClock.now(),
						),
					},
				);
			return reverted;
		},
		event: (reverted) =>
			reverted
				? {
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: reverted,
							previous_attributes: { status: PaymentIntentStatus.PROCESSING },
						},
						object_type: "payment_intent",
						object_id: reverted.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_UPDATED,
							reverted.id,
						),
					}
				: null,
	});

const paymentIntentExample = {
	id: "pi_01923f3a-7c2e-7000-8000-000000000050",
	object: "payment_intent",
	amount: 250000,
	currency: "KES",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	phone_number: "+254712345678",
	provider: "DARAJA",
	status: "REQUIRES_CONFIRMATION",
	provider_transaction_id: null,
	provider_metadata: null,
	idempotency_key: null,
	description: "Growth plan for August",
	subscription_id: null,
	invoice_id: null,
	last_error: null,
	test_clock_id: null,
	metadata: {
		order_id: "ord_8842",
	},
	created_at: 1756290000,
	updated_at: null,
	completed_at: null,
	canceled_at: null,
};

export const createPaymentIntent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents",
		{
			method: "POST",
			operationId: "createPaymentIntent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: paymentIntentCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentIntentCreateRequest,
				},
				openapi: openapi({
					summary: "Create a payment intent",
					tags: ["Payment Intents"],
					description:
						"Create a payment intent to initiate a mobile money payment. " +
						"The payment intent starts in REQUIRES_CONFIRMATION status and must be " +
						"confirmed via POST /payment_intents/:id/confirm to trigger the STK push.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["amount", "phone_number", "customer_id"],
									properties: {
										amount: {
											type: "integer",
											minimum: 1,
											description:
												"Amount in the smallest currency unit (e.g. cents). Must be positive.",
										},
										currency: {
											type: "string",
											enum: ["KES"],
											default: "KES",
											description:
												"Three-letter currency code. Currently only KES is supported.",
										},
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description:
												"Kenyan phone number in E.164 format (e.g. +254712345678)",
										},
										customer_id: publicIdOpenApi("cus", {
											description: "ID of the customer making this payment",
										}),
										provider: {
											type: "string",
											enum: [PaymentProviders.DARAJA],
											default: PaymentProviders.DARAJA,
											description: "Mobile money provider to use",
										},
										description: {
											type: "string",
											description:
												"Arbitrary description for this payment intent",
										},
										subscription_id: publicIdOpenApi("sub", {
											description:
												"ID of the subscription this payment is for, if applicable",
										}),
										invoice_id: publicIdOpenApi("in", {
											description:
												"ID of the invoice this payment is for, if applicable",
										}),
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description: "Arbitrary key-value pairs",
										},
									},
								},
								example: {
									amount: 250000,
									currency: "KES",
									phone_number: "+254712345678",
									customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
									provider: "DARAJA",
									description: "Growth plan for August",
									metadata: {
										order_id: "ord_8842",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Payment intent created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: paymentIntentExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, the amount or customer does not match the linked invoice, or the amount is not in whole shillings or is above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"INVOICE_CUSTOMER_MISMATCH",
											"PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
											"INVALID_AMOUNT",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Referenced resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "The linked invoice is not open or uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"INVOICE_NOT_OPEN",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "Idempotency key reused with a different request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const {
				amount,
				currency,
				phone_number,
				customer_id,
				provider,
				description,
				subscription_id,
				invoice_id,
				metadata,
			} = ctx.body;
			let acquiredIdempotencyRecordId: string | null = null;
			let acquiredIdempotencyLockToken: number | null = null;
			let idempotencyKey = "";

			try {
				idempotencyKey = readIdempotencyKey(ctx) ?? "";
				const idempotencyScope = `payment_intent.create:${customer_id}`;
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const requestHashes = idempotencyRequestHashes({
					amount,
					currency,
					customer_id,
					phone_number,
					provider,
					description: description ?? null,
					subscription_id: subscription_id ?? null,
					invoice_id: invoice_id ?? null,
					metadata: metadata ?? null,
				});

				const replay = await findIdempotencyReplay(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});
				if (replay) {
					return ctx.json(
						replayedBody<PaymentIntentResponse>(replay.response),
						{
							status: replay.responseStatus ?? 201,
						},
					);
				}

				const customer =
					await ctx.context.internalAdapter.findCustomerById(customer_id);
				if (!customer) {
					throw new ApiError(
						`Customer ${customer_id} not found`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				if (subscription_id) {
					const subscription =
						await ctx.context.internalAdapter.findSubscriptionById(
							subscription_id,
						);
					if (!subscription) {
						throw new ApiError(
							`Subscription ${subscription_id} not found`,
							"SUBSCRIPTION_NOT_FOUND",
							404,
						);
					}
				}

				if (invoice_id) {
					const invoice =
						await ctx.context.internalAdapter.findInvoiceById(invoice_id);
					if (!invoice) {
						throw new ApiError(
							`Invoice ${invoice_id} not found`,
							"INVOICE_NOT_FOUND",
							404,
						);
					}
					assertInvoiceAcceptsPayment(invoice, {
						customerId: customer_id,
						amount,
					});
				}

				refuseUnchargeableAmount(amount);

				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});

				if (idempotency.kind === "replay") {
					return ctx.json(
						replayedBody<PaymentIntentResponse>(idempotency.response),
						{
							status: idempotency.responseStatus ?? 201,
						},
					);
				}
				acquiredIdempotencyRecordId = idempotency.recordId;
				acquiredIdempotencyLockToken = idempotency.lockToken;

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							await ctx.context.internalAdapter.lockCustomer(customer_id);
							if (
								!(await ctx.context.internalAdapter.findCustomerById(
									customer_id,
								))
							) {
								throw new ApiError(
									`Customer ${customer_id} not found`,
									"CUSTOMER_NOT_FOUND",
									404,
								);
							}
							return ctx.context.internalAdapter.createPaymentIntent({
								amount,
								currency: currency as Currency,
								phone_number,
								customer_id,
								provider: provider as Providers,
								description,
								subscription_id,
								invoice_id,
								idempotency_key: idempotencyKey,
								metadata,
							});
						},
						event: (paymentIntent) => ({
							type: EventsEnum.PAYMENT_INTENT_CREATED,
							data: { payment_intent: paymentIntent },
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CREATED,
								paymentIntent.id,
							),
						}),
						afterEvent: async ({ result: paymentIntent, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: paymentIntent.id,
								changes: { after: paymentIntent },
								...getPaymentIntentAuditContext(ctx, event.api_version),
							});
							await completeIdempotencyRecord(ctx.context, {
								recordId: acquiredIdempotencyRecordId!,
								lockToken: acquiredIdempotencyLockToken!,
								responseBody: paymentIntent,
								responseStatus: 201,
							});
						},
					},
				);
				acquiredIdempotencyRecordId = null;
				acquiredIdempotencyLockToken = null;

				const apiEvent = requireApiEvent(getPaymentIntentApiEventMeta(event));

				await runPostCommitEffects(ctx, {
					event,
					scope: "payment_intent.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_intent.created",
							data: buildEventData({
								domain: "payment_intent",
								action: "created",
								resource: result,
								request: getPaymentIntentRequestMeta(
									ctx,
									"/payment_intents",
									startedAt,
									201,
								),
								apiEvent,
								related: {
									customerId: customer_id,
									subscriptionId: subscription_id ?? null,
									invoiceId: invoice_id ?? null,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				if (violatesConstraint(error, "payment_intent_idempotency_key_idx")) {
					const existing =
						await ctx.context.internalAdapter.findPaymentIntentByIdempotencyKey(
							idempotencyKey,
						);
					const sameRequest =
						existing != null &&
						stripPrefix(existing.customer_id) === stripPrefix(customer_id) &&
						existing.amount === amount &&
						existing.currency === currency &&
						existing.phone_number === phone_number &&
						existing.provider === provider &&
						(existing.invoice_id ? stripPrefix(existing.invoice_id) : null) ===
							(invoice_id ? stripPrefix(invoice_id) : null) &&
						(existing.subscription_id
							? stripPrefix(existing.subscription_id)
							: null) ===
							(subscription_id ? stripPrefix(subscription_id) : null);

					if (sameRequest) {
						if (acquiredIdempotencyRecordId) {
							await completeIdempotencyRecord(ctx.context, {
								recordId: acquiredIdempotencyRecordId,
								lockToken: acquiredIdempotencyLockToken!,
								responseBody: existing,
								responseStatus: 201,
							});
							acquiredIdempotencyRecordId = null;
							acquiredIdempotencyLockToken = null;
						}
						return ctx.json(existing, {
							status: 201,
						});
					}

					const reuse = new IdempotencyKeyReuseError(
						`payment_intent.create:${customer_id}`,
					);
					if (acquiredIdempotencyRecordId) {
						throw await settleIdempotencyFailure(ctx.context, {
							recordId: acquiredIdempotencyRecordId,
							lockToken: acquiredIdempotencyLockToken!,
							error: reuse,
							requestId: ctx.context.requestId,
						});
					}
					throw reuse;
				}

				const refusal = acquiredIdempotencyRecordId
					? await settleIdempotencyFailure(ctx.context, {
							recordId: acquiredIdempotencyRecordId,
							lockToken: acquiredIdempotencyLockToken!,
							error,
							requestId: ctx.context.requestId,
						})
					: error;

				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.create_failed",
					route: "/payment_intents",
					startedAt,
					error,
					input: {
						amount,
						currency,
						phone_number,
						customer_id,
						provider,
						description: description ?? null,
						subscription_id: subscription_id ?? null,
						invoice_id: invoice_id ?? null,
						metadata: metadata ?? null,
					},
				});
				throw refusal;
			}
		},
	);
export const retrievePaymentIntent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id",
		{
			method: "GET",
			operationId: "retrievePaymentIntent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: paymentIntentRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a payment intent",
					tags: ["Payment Intents"],
					description:
						"Retrieve a payment intent by its ID. Returns the full payment intent " +
						"object including current status, provider details, and any errors.",
					responses: {
						"200": {
							description: "Payment intent retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: {
										...paymentIntentExample,
										status: "SUCCEEDED",
										provider_transaction_id: "SFJ4X2K9QW",
										updated_at: 1756293600,
										completed_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			try {
				const paymentIntent =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!paymentIntent) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "payment_intent.retrieved",
					data: buildEventData({
						domain: "payment_intent",
						action: "retrieved",
						resource: paymentIntent,
						request: getPaymentIntentRequestMeta(
							ctx,
							"/payment_intents/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(paymentIntent, { status: 200 });
			} catch (error) {
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.retrieve_failed",
					route: "/payment_intents/:id",
					startedAt,
					error,
					paymentIntentId: id,
				});
				throw error;
			}
		},
	);
class UnchangedPaymentIntent extends Error {
	constructor(readonly paymentIntent: PaymentIntentResponse) {
		super();
	}
}

export const updatePaymentIntent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id",
		{
			method: "PUT",
			operationId: "updatePaymentIntent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: paymentIntentRetrieveRequestSchema,
			body: paymentIntentUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentIntentUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a payment intent",
					tags: ["Payment Intents"],
					description:
						"Update a payment intent. Only payment intents with status " +
						"REQUIRES_CONFIRMATION, REQUIRES_ACTION, or FAILED can be updated. " +
						"Once processing begins or the payment intent reaches a terminal state, it is immutable.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										amount: {
											type: "integer",
											minimum: 1,
											description:
												"Updated amount in the smallest currency unit. Must be positive.",
										},
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description:
												"Updated Kenyan phone number in E.164 format",
										},
										description: {
											type: "string",
											description: "Updated description",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description:
												"Updated metadata. This replaces the entire metadata object.",
										},
									},
								},
								example: {
									amount: 300000,
									description: "Growth plan for August (revised)",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment intent updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: {
										...paymentIntentExample,
										amount: 300000,
										description: "Growth plan for August (revised)",
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request body, the payment intent already succeeded or was canceled, the amount or customer does not match the linked invoice, or the amount is not in whole shillings or is above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_CUSTOMER_MISMATCH",
											"PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
											"INVALID_AMOUNT",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_INTENT_ALREADY_CANCELED",
											"PAYMENT_INTENT_ALREADY_SUCCEEDED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent or its linked invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
										"PAYMENT_INTENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment intent is processing or changed state during the update, or the linked invoice is not open or uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["INVOICE_NOT_OPEN", "PAYMENT_INTENT_NOT_UPDATABLE"],
										{
											context: {
												type: "object",
												properties: { status: { type: "string" } },
											},
										},
									),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { amount, phone_number, description, metadata } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!existing) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				transitionPaymentIntent(existing.status as PaymentIntentStatus, {
					type: "UPDATE",
				});

				const updateData: {
					amount?: number;
					phone_number?: string;
					description?: string;
					metadata?: Metadata;
				} = {};
				if (amount !== undefined) updateData.amount = amount;
				if (phone_number !== undefined) updateData.phone_number = phone_number;
				if (description !== undefined) updateData.description = description;
				if (metadata !== undefined) updateData.metadata = metadata;

				const previousAttributes: Record<string, unknown> = {};
				if (amount !== undefined) previousAttributes.amount = existing.amount;
				if (phone_number !== undefined)
					previousAttributes.phone_number = existing.phone_number;
				if (description !== undefined)
					previousAttributes.description = existing.description;
				if (metadata !== undefined)
					previousAttributes.metadata = existing.metadata;

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							await ctx.context.internalAdapter.lockPaymentIntent(id);
							const locked =
								await ctx.context.internalAdapter.findPaymentIntentById(id);
							if (locked) {
								transitionPaymentIntent(locked.status as PaymentIntentStatus, {
									type: "UPDATE",
								});
								if (
									(amount === undefined || amount === locked.amount) &&
									(phone_number === undefined ||
										phone_number === locked.phone_number) &&
									(description === undefined ||
										description === locked.description) &&
									(metadata === undefined ||
										isDeepStrictEqual(metadata, locked.metadata))
								) {
									throw new UnchangedPaymentIntent(locked);
								}
							}
							if (amount !== undefined && amount !== locked?.amount) {
								refuseUnchargeableAmount(amount);
							}
							if (amount !== undefined && existing.invoice_id) {
								const invoice =
									await ctx.context.internalAdapter.findInvoiceById(
										existing.invoice_id,
									);
								if (!invoice) {
									throw new ApiError(
										`Invoice ${existing.invoice_id} not found`,
										"INVOICE_NOT_FOUND",
										404,
									);
								}
								assertInvoiceAcceptsPayment(invoice, {
									customerId: existing.customer_id,
									amount,
								});
							}
							const promptPhones = locked ? promptPhoneNumbers(locked) : {};
							const unphonedPrompts =
								locked?.phone_number &&
								phone_number !== undefined &&
								phone_number !== locked.phone_number
									? [
											locked.provider_transaction_id,
											...earlierCheckoutRequestIds(locked),
										].filter(
											(checkoutRequestId): checkoutRequestId is string =>
												!!checkoutRequestId &&
												promptPhones[checkoutRequestId] === undefined,
										)
									: [];
							const updated =
								await ctx.context.internalAdapter.updatePaymentIntentIfUpdatable(
									id,
									locked && unphonedPrompts.length > 0
										? {
												...updateData,
												provider_metadata: {
													...providerMetadataRecord(locked),
													prompt_phone_numbers: {
														...promptPhones,
														...Object.fromEntries(
															unphonedPrompts.map((checkoutRequestId) => [
																checkoutRequestId,
																locked.phone_number,
															]),
														),
													},
												},
											}
										: updateData,
								);

							if (!updated) {
								const current =
									await ctx.context.internalAdapter.findPaymentIntentById(id);
								if (current) {
									transitionPaymentIntent(
										current.status as PaymentIntentStatus,
										{ type: "UPDATE" },
									);
								}
								throw new ApiError(
									`Payment intent ${id} was modified concurrently and can no longer be updated`,
									"PAYMENT_INTENT_NOT_UPDATABLE",
									409,
									current ? { status: current.status } : undefined,
								);
							}

							return updated;
						},
						event: (paymentIntent) => ({
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: paymentIntent,
								previous_attributes: previousAttributes,
							},
							object_type: "payment_intent",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								id,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: id,
								changes: {
									before: previousAttributes,
									after: updateData,
								},
								...getPaymentIntentAuditContext(ctx, event.api_version),
							});
						},
					},
				);

				const apiEvent = requireApiEvent(getPaymentIntentApiEventMeta(event));

				await runPostCommitEffects(ctx, {
					event,
					scope: "payment_intent.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_intent.updated",
							data: buildEventData({
								domain: "payment_intent",
								action: "updated",
								resource: result,
								request: getPaymentIntentRequestMeta(
									ctx,
									"/payment_intents/:id",
									startedAt,
									200,
								),
								apiEvent,
								details: {
									previousAttributes,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (error instanceof UnchangedPaymentIntent) {
					return ctx.json(error.paymentIntent, { status: 200 });
				}
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.update_failed",
					route: "/payment_intents/:id",
					startedAt,
					error,
					paymentIntentId: id,
					input: {
						amount: amount ?? null,
						phone_number: phone_number ?? null,
						description: description ?? null,
						metadata: metadata ?? null,
					},
				});
				throw error;
			}
		},
	);
export const listPaymentIntents = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents",
		{
			method: "GET",
			operationId: "listPaymentIntents",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: paymentIntentListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as PaymentIntentListRequest,
				},
				openapi: openapi({
					summary: "List payment intents",
					tags: ["Payment Intents"],
					description:
						"List payment intents with optional filtering by customer and status. " +
						"Results are sorted by creation date descending and support cursor-based pagination.",
					parameters: [
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
							description: "Filter by customer ID",
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: [
									"REQUIRES_CONFIRMATION",
									"PROCESSING",
									"REQUIRES_ACTION",
									"SUCCEEDED",
									"FAILED",
									"CANCELED",
								],
							},
							description: "Filter by payment intent status",
						},
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: "10",
							},
							description: "Number of results to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("pi"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("pi"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Payment intents retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentListResponseOpenApiSchema,
									example: {
										object: "list",
										data: [paymentIntentExample],
										has_more: false,
										url: "/api/billing/payment_intents",
									},
								},
							},
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { customer_id, status, limit, starting_after, ending_before } =
				ctx.query;

			try {
				const result = await ctx.context.internalAdapter.listPaymentIntents(
					limit,
					starting_after,
					ending_before,
					{
						customer_id: customer_id,
						status: status as PaymentIntentStatus,
					},
				);

				emitEvent(ctx.context, {
					type: "payment_intent.listed",
					data: buildEventData({
						domain: "payment_intent",
						action: "listed",
						request: getPaymentIntentRequestMeta(
							ctx,
							"/payment_intents",
							startedAt,
							200,
						),
						details: {
							filters: {
								customer_id: customer_id ?? null,
								status: status ?? null,
								limit,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
							},
							count: result.data.length,
							has_more: result.has_more,
						},
					}),
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.list_failed",
					route: "/payment_intents",
					startedAt,
					error,
					input: {
						customer_id: customer_id ?? null,
						status: status ?? null,
						limit,
						starting_after: starting_after ?? null,
						ending_before: ending_before ?? null,
					},
				});
				throw error;
			}
		},
	);
export const confirmPaymentIntent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id/confirm",
		{
			method: "POST",
			operationId: "confirmPaymentIntent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentIntentRetrieveRequestSchema,
			body: paymentIntentConfirmRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentIntentConfirmRequest,
				},
				openapi: openapi({
					summary: "Confirm a payment intent",
					tags: ["Payment Intents"],
					description:
						"Confirm a payment intent and trigger the mobile money STK push to the customer's phone. " +
						"The payment intent must be in REQUIRES_CONFIRMATION, REQUIRES_ACTION, or FAILED status. " +
						"Optionally override the phone number for this confirmation. " +
						"After confirmation, the status transitions to PROCESSING.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description:
												"Optional phone number override for this confirmation. " +
												"If not provided, uses the phone number from the payment intent.",
										},
									},
								},
								example: {
									phone_number: "+254712345678",
								},
							},
						},
					},
					responses: {
						"200": {
							description:
								"Payment intent confirmed and STK push initiated. Status is now PROCESSING.",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: {
										...paymentIntentExample,
										status: "PROCESSING",
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, the payment intent already succeeded or was canceled, its amount is not in whole shillings, or its amount or customer does not match the linked invoice",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"INVALID_AMOUNT",
											"INVOICE_CUSTOMER_MISMATCH",
											"PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
											"PAYMENT_INTENT_ALREADY_CANCELED",
											"PAYMENT_INTENT_ALREADY_SUCCEEDED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent or its linked invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
										"PAYMENT_INTENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Payment intent was confirmed concurrently, its amount no longer matches the invoice's amount due, or the linked invoice is not open or uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"PAYMENT_INTENT_AMOUNT_STALE",
										"INVOICE_NOT_OPEN",
										"PAYMENT_INTENT_ALREADY_PROCESSING",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "Idempotency key reused with a different request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
									]),
								},
							},
						},
						"429": paymentPromptLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { phone_number } = ctx.body;
			let acquiredIdempotencyRecordId: string | null = null;
			let acquiredIdempotencyLockToken: number | null = null;
			try {
				const idempotencyKey = readIdempotencyKey(ctx) ?? "";
				const idempotencyScope = `payment_intent.confirm:${id}`;
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const requestHashes = idempotencyRequestHashes({
					payment_intent_id: id,
					phone_number: phone_number ?? null,
				});

				const replay = await findIdempotencyReplay(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});
				if (replay) {
					return ctx.json(
						replayedBody<PaymentIntentResponse>(replay.response),
						{
							status: replay.responseStatus ?? 200,
						},
					);
				}

				const existing =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!existing) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				const previousStatus = existing.status;
				transitionPaymentIntent(existing.status as PaymentIntentStatus, {
					type: "CONFIRM",
				});
				refuseAmountNotWholeShillings(existing.amount);

				if (existing.invoice_id) {
					const invoice = await ctx.context.internalAdapter.findInvoiceById(
						existing.invoice_id,
					);
					if (!invoice) {
						throw new ApiError(
							`Invoice ${existing.invoice_id} not found`,
							"INVOICE_NOT_FOUND",
							404,
						);
					}
					assertInvoiceAcceptsPayment(invoice, {
						customerId: existing.customer_id,
						amount: existing.amount,
					});
				}

				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});

				if (idempotency.kind === "replay") {
					return ctx.json(
						replayedBody<PaymentIntentResponse>(idempotency.response),
						{
							status: idempotency.responseStatus ?? 200,
						},
					);
				}
				acquiredIdempotencyRecordId = idempotency.recordId;
				acquiredIdempotencyLockToken = idempotency.lockToken;

				await consumeStkPromptAllowance(ctx.context, {
					paymentLinkId: existing.invoice_id ?? existing.id,
					phoneNumber: phone_number ?? existing.phone_number,
					testClockId: existing.test_clock_id,
				});

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						requireTransaction: true,
						execute: async () => {
							if (existing.invoice_id) {
								await ctx.context.internalAdapter.lockInvoice(
									existing.invoice_id,
								);
							}
							if (phone_number) {
								await ctx.context.internalAdapter.updatePaymentIntent(id, {
									phone_number,
								});
							}
							const confirmed =
								await ctx.context.internalAdapter.confirmPaymentIntent(id);

							if (!confirmed) {
								const stale = await stalePaymentIntentAmount(
									ctx.context.internalAdapter,
									id,
								);
								if (stale) throw stale;
								const current =
									await ctx.context.internalAdapter.findPaymentIntentById(id);
								if (current) {
									transitionPaymentIntent(
										current.status as PaymentIntentStatus,
										{ type: "CONFIRM" },
									);
								}
								throw new ApiError(
									`Payment intent ${id} was confirmed concurrently`,
									"PAYMENT_INTENT_ALREADY_PROCESSING",
									409,
								);
							}

							return confirmed;
						},
						event: (paymentIntent) => ({
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: paymentIntent,
								previous_attributes: {
									status: previousStatus,
									...(phone_number
										? { phone_number: existing.phone_number }
										: {}),
								},
							},
							object_type: "payment_intent",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								id,
							),
						}),
						afterEvent: async ({ result: paymentIntent, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: id,
								changes: {
									before: {
										status: previousStatus,
										...(phone_number
											? { phone_number: existing.phone_number }
											: {}),
									},
									after: {
										status: paymentIntent.status,
										...(phone_number ? { phone_number } : {}),
									},
								},
								...getPaymentIntentAuditContext(ctx, event.api_version),
							});
						},
					},
				);

				let lockToken = idempotency.lockToken;
				try {
					lockToken = await renewIdempotencyLock(ctx.context, {
						recordId: idempotency.recordId,
						lockToken,
					});
					acquiredIdempotencyLockToken = lockToken;
					await initiateProviderPayment(
						ctx.context.paymentRegistry,
						requirePaymentQueues(ctx),
						result,
					);
				} catch (error) {
					const reverted = await revertUnsentConfirmation(ctx, existing);
					await runPostCommitEffects(ctx, {
						event: reverted.event,
						scope: "payment_intent.confirm_reverted",
					});
					throw error instanceof IdempotencyOwnershipLostError
						? error
						: new PaymentPromptEnqueueError(error);
				}
				acquiredIdempotencyRecordId = null;
				acquiredIdempotencyLockToken = null;
				await completeIdempotencyRecord(ctx.context, {
					recordId: idempotency.recordId,
					lockToken,
					responseBody: result,
					responseStatus: 200,
				});

				const apiEvent = requireApiEvent(getPaymentIntentApiEventMeta(event));

				await runPostCommitEffects(ctx, {
					event,
					scope: "payment_intent.confirm",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_intent.confirmed",
							data: buildEventData({
								domain: "payment_intent",
								action: "confirmed",
								resource: result,
								request: getPaymentIntentRequestMeta(
									ctx,
									"/payment_intents/:id/confirm",
									startedAt,
									200,
								),
								apiEvent,
								details: {
									previousStatus,
									phone_number_override: phone_number ?? null,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				const refusal = acquiredIdempotencyRecordId
					? await settleIdempotencyFailure(ctx.context, {
							recordId: acquiredIdempotencyRecordId,
							lockToken: acquiredIdempotencyLockToken!,
							error,
							requestId: ctx.context.requestId,
						})
					: error;

				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.confirm_failed",
					route: "/payment_intents/:id/confirm",
					startedAt,
					error,
					paymentIntentId: id,
					input: {
						phone_number: phone_number ?? null,
					},
				});
				throw refusal;
			}
		},
	);
export const cancelPaymentIntent = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id/cancel",
		{
			method: "POST",
			operationId: "cancelPaymentIntent",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentIntentRetrieveRequestSchema,
			body: paymentIntentCancelRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentIntentCancelRequest,
				},
				openapi: openapi({
					summary: "Cancel a payment intent",
					tags: ["Payment Intents"],
					description:
						"Cancel a payment intent. Payment intents can be canceled from " +
						"REQUIRES_CONFIRMATION, REQUIRES_ACTION, PROCESSING, or FAILED status. " +
						"Payment intents that have already SUCCEEDED or been CANCELED cannot be canceled. " +
						"Canceling a PROCESSING payment intent is best-effort: The mobile money " +
						"provider may still complete the transaction.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										cancellation_reason: {
											type: "string",
											description:
												"Optional reason for cancellation, stored in metadata for auditing",
										},
									},
								},
								example: {
									cancellation_reason: "requested_by_customer",
								},
							},
						},
					},
					responses: {
						"200": {
							description:
								"Payment intent canceled successfully. Status is now CANCELED.",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: {
										...paymentIntentExample,
										status: "CANCELED",
										updated_at: 1756293600,
										canceled_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, or the payment intent already succeeded or was canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"PAYMENT_INTENT_ALREADY_CANCELED",
											"PAYMENT_INTENT_ALREADY_SUCCEEDED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_STATUS_CHANGED",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { cancellation_reason } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!existing) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				const previousStatus = existing.status;

				transitionPaymentIntent(existing.status as PaymentIntentStatus, {
					type: "CANCEL",
				});

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const canceled =
								await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
									id,
									[previousStatus as PaymentIntentStatus],
									{
										status: PaymentIntentStatus.CANCELED,
										canceled_at: now(),
										metadata: {
											...(existing.metadata as Metadata),
											canceled_from_status: previousStatus,
											...(cancellation_reason ? { cancellation_reason } : {}),
										},
									},
								);

							if (!canceled) {
								const current =
									await ctx.context.internalAdapter.findPaymentIntentById(id);
								if (!current) {
									throw new ApiError(
										`Payment intent ${id} not found`,
										"PAYMENT_INTENT_NOT_FOUND",
										404,
									);
								}
								transitionPaymentIntent(current.status as PaymentIntentStatus, {
									type: "CANCEL",
								});
								throw new ApiError(
									`Payment intent ${id} changed from ${previousStatus} to ${current.status}; retry cancellation`,
									"PAYMENT_INTENT_STATUS_CHANGED",
									409,
								);
							}

							return canceled;
						},
						event: (paymentIntent) => ({
							type: EventsEnum.PAYMENT_INTENT_CANCELED,
							data: { payment_intent: paymentIntent },
							object_type: "payment_intent",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CANCELED,
								id,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CANCEL,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: id,
								changes: {
									before: { status: previousStatus },
									after: {
										status: PaymentIntentStatus.CANCELED,
										...(cancellation_reason ? { cancellation_reason } : {}),
									},
								},
								...getPaymentIntentAuditContext(ctx, event.api_version),
							});
						},
					},
				);

				const apiEvent = requireApiEvent(getPaymentIntentApiEventMeta(event));

				await runPostCommitEffects(ctx, {
					event,
					scope: "payment_intent.cancel",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_intent.canceled",
							data: buildEventData({
								domain: "payment_intent",
								action: "canceled",
								resource: result,
								request: getPaymentIntentRequestMeta(
									ctx,
									"/payment_intents/:id/cancel",
									startedAt,
									200,
								),
								apiEvent,
								details: {
									previousStatus,
									cancellation_reason: cancellation_reason ?? null,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.cancel_failed",
					route: "/payment_intents/:id/cancel",
					startedAt,
					error,
					paymentIntentId: id,
					input: {
						cancellation_reason: cancellation_reason ?? null,
					},
				});
				throw error;
			}
		},
	);

export const creditPaymentIntentBalance = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id/credit_balance",
		{
			method: "POST",
			operationId: "creditPaymentIntentBalance",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentIntentRetrieveRequestSchema,
			body: paymentIntentCreditBalanceRequestSchema,
			metadata: {
				openapi: openapi({
					summary:
						"Credit a reconciled payment intent to the customer's balance",
					tags: ["Payment Intents"],
					description:
						"Credit the amount of a payment intent that received payment_intent.requires_reconciliation to its customer's balance. The M-PESA prompt succeeded after the same receipt number was already recorded, so Senly captured nothing and the customer paid twice. Sending the request again returns the payment intent and credits nothing twice.",
					responses: {
						"200": {
							description: "Amount credited to the customer's balance",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: paymentIntentExample,
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent or customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment intent has no unreconciled M-PESA payment",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_RECONCILIATION_NOT_REQUIRED",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			try {
				const existing =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!existing) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						const credit = await creditReconciledPaymentIntent(
							ctx.context.internalAdapter,
							ctx.context.adapter,
							id,
							{
								apiVersion: ctx.context.version,
								requestId: ctx.context.requestId,
							},
						);
						if (credit.movement?.created) {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: credit.paymentIntent.id,
								changes: {
									before: { reconciliation: "required" },
									after: {
										reconciliation: "credited",
										balance_transaction_id: credit.movement.transaction.id,
									},
								},
								...getPaymentIntentAuditContext(ctx, ctx.context.version),
							});
						}
						await runPostCommitEffects(ctx, {
							event: null,
							scope: "payment_intent.credit_balance",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									event: credit.movement?.event ?? null,
								});
							},
						});
						return ctx.json(credit.paymentIntent, { status: 200 });
					},
				);
			} catch (error) {
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.credit_balance_failed",
					route: "/payment_intents/:id/credit_balance",
					startedAt,
					error,
					paymentIntentId: id,
				});
				throw error;
			}
		},
	);

const externalReversalExample = {
	id: "ref_01923f3a-7c2e-7000-8000-000000000021",
	object: "refund",
	payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000001",
	transaction_id: null,
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000003",
	amount: 150000,
	from_balance: false,
	currency: "KES",
	reason: "EXTERNAL_REVERSAL",
	status: "SUCCEEDED",
	provider: "DARAJA",
	provider_reference: "TJK4H7X2PQ",
	provider_metadata: null,
	idempotency_key: null,
	last_error: null,
	description: "M-PESA reversal made outside Senly",
	test_clock_id: null,
	metadata: {},
	succeeded_at: 1756293600,
	failed_at: null,
	canceled_at: null,
	created_at: 1756294200,
	updated_at: 1756294200,
};

export const createExternalReversal = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_intents/:id/external_reversals",
		{
			method: "POST",
			operationId: "createExternalReversal",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentIntentRetrieveRequestSchema,
			body: externalReversalCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as ExternalReversalCreateRequest,
				},
				openapi: openapi({
					summary: "Record an external reversal",
					tags: ["Payment Intents"],
					description:
						"Record a reversal that Safaricom made outside Senly on a succeeded " +
						"payment intent. Senly makes no M-PESA call. The reversal is a refund " +
						"with reason EXTERNAL_REVERSAL, created in SUCCEEDED status, and " +
						"counts against the payment's refundable amount. A full reversal " +
						"marks the payment transaction REVERSED and emits " +
						"transaction.reversed. A reversal of a credited paybill receipt's " +
						"payment intent takes the amount from the customer balance, down " +
						"to 0. The paid invoice stays PAID. The provider_reference " +
						"identifies the reversal: sending it again for the same payment " +
						"intent and amount returns the recorded refund with status 200 and " +
						"changes nothing.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["provider_reference"],
									properties: {
										amount: {
											type: "integer",
											minimum: 1,
											description:
												"Amount reversed, in minor units. Defaults to the payment's remaining refundable amount.",
										},
										provider_reference: {
											type: "string",
											minLength: 1,
											maxLength: 255,
											description: "The M-PESA receipt number of the reversal",
										},
										reversed_at: {
											type: "integer",
											minimum: 0,
											description:
												"When Safaricom reversed the payment, in epoch seconds. Defaults to the time of the request.",
										},
									},
								},
								example: {
									provider_reference: "TJK4H7X2PQ",
									reversed_at: 1756293600,
								},
							},
						},
					},
					responses: {
						"200": {
							description:
								"The reversal with this provider_reference is already recorded on the payment intent",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: refundResponseOpenApiSchema,
									example: externalReversalExample,
								},
							},
						},
						"201": {
							description: "Reversal recorded as a SUCCEEDED refund",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: refundResponseOpenApiSchema,
									example: externalReversalExample,
								},
							},
						},
						"400": {
							description:
								"The payment intent has not succeeded, or reversed_at is in the future or before the payment",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["REFUND_PAYMENT_INTENT_NOT_SUCCEEDED", "VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment intent not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_INTENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"A refund of another payment intent, or one with a different amount, already holds this provider_reference, the amount is above what remains refundable, or the payment intent has nothing left to reverse and an external reversal is recorded on it",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"REFUND_PROVIDER_REFERENCE_IN_USE",
											"REFUND_AMOUNT_EXCEEDS_PAYMENT",
											"PAYMENT_INTENT_ALREADY_REVERSED",
										],
										{
											context: {
												type: "object",
												properties: {
													refund_id: {
														type: "string",
														description:
															"The refund that holds the provider_reference, or the external reversal that already reversed the payment intent",
													},
													refundable_amount: {
														type: "integer",
														description:
															"The amount left to refund on the payment intent, in minor units",
													},
												},
											},
										},
									),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { amount, provider_reference, reversed_at } = ctx.body;

			try {
				const intent =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!intent) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				const record = () =>
					runWithTransaction(
						ctx.context.adapter,
						async () => {
							const reversal = await recordExternalReversal(
								ctx.context.internalAdapter,
								ctx.context.adapter,
								{
									paymentIntentId: id,
									providerReference: provider_reference,
									amount,
									reversedAt:
										reversed_at === undefined
											? undefined
											: new Date(reversed_at * 1000),
								},
								{
									apiVersion: ctx.context.version,
									requestId: ctx.context.requestId,
								},
							);
							if (reversal.created) {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CREATE,
									actor_type: AuditActor.API,
									object_type: "refund",
									object_id: reversal.refund.id,
									changes: { after: reversal.refund },
									...getPaymentIntentAuditContext(ctx, ctx.context.version),
								});
							}
							return reversal;
						},
						{ requireTransaction: true },
					);

				const reversal = await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						intent.test_clock_id,
					),
					async () => {
						try {
							return await record();
						} catch (error) {
							if (
								violatesConstraint(error, "refunds_provider_reference_idx") ||
								violatesConstraint(
									error,
									"refunds_external_reversal_reference_idx",
								)
							) {
								return await record();
							}
							throw error;
						}
					},
				);

				const status = reversal.created ? 201 : 200;
				if (reversal.created) {
					for (const event of reversal.events) {
						await runPostCommitEffects(ctx, {
							event,
							scope: "payment_intent.external_reversal",
						});
					}
					emitEvent(ctx.context, {
						type: "refund.created",
						data: buildEventData({
							domain: "refund",
							action: "created",
							resource: reversal.refund,
							request: getPaymentIntentRequestMeta(
								ctx,
								"/payment_intents/:id/external_reversals",
								startedAt,
								status,
							),
							apiEvent: getPaymentIntentApiEventMeta(reversal.events[0]),
							related: { paymentIntentId: id },
							details: {
								reason: reversal.refund.reason,
								transaction_reversed: reversal.reversedTransaction !== null,
							},
						}),
					});
				}

				return ctx.json(reversal.refund, { status });
			} catch (error) {
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.external_reversal_failed",
					route: "/payment_intents/:id/external_reversals",
					startedAt,
					error,
					paymentIntentId: id,
					input: {
						amount: amount ?? null,
						provider_reference,
						reversed_at: reversed_at ?? null,
					},
				});
				throw error;
			}
		},
	);

export const receiveDarajaCallback = () =>
	createPaymentEndpoint(
		"/payment_intents/callback",
		{
			method: "POST",
			operationId: "receiveDarajaCallback",
			use: [requestIdMiddleware],
			body: z.unknown(),
			metadata: {
				public: true,
				hideFromReference: true,
				openapi: openapi({
					summary: "Receive a Daraja callback",
					tags: ["Payment Intents"],
					description: "Receive asynchronous Daraja callback payloads.",
					responses: {
						"200": {
							description: "Callback accepted successfully",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid callback payload",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"C2B_CONFIRMATION_INVOICE_MISSING",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": {
							description: "Callback source IP or token not allowed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN",
										"DARAJA_CALLBACK_SOURCE_IP_MISSING",
										"DARAJA_CALLBACK_TOKEN_INVALID",
									]),
								},
							},
						},
						"404": {
							description: "Customer or invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment intent cannot be completed from its current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_PROVIDER_STATE_TRANSITION",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": {
							description: "Too many rejected callbacks from this source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("rate_limit_error", [
										"DARAJA_CALLBACK_RATE_LIMITED",
									]),
								},
							},
						},
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const clientIp = getCallbackSourceIp(ctx.request, ctx.context.options);
			let callbackLog: CallbackLog | null = null;
			let callbackLogClose: CallbackLogClose | undefined;
			try {
				await assertDarajaCallbackSourceNotBlocked(
					ctx.context,
					ctx.request,
					clientIp,
				);
				callbackLog = await openCallbackLog(ctx.context, {
					route: "/payment_intents/callback",
					request: ctx.request,
					kind: callbackKindForEnvelope(darajaCallbackEnvelope(ctx.body)),
					sourceIp: clientIp,
					body: ctx.body,
				});
				if (!clientIp) {
					throw new ApiError(
						"Could not determine the callback source IP. Set trustedIpHeaders in createSenly to the header the proxy or tunnel writes the client IP to, or set trustSocketAddress when the server is reached without a proxy and passes its connection to billing.handler. See https://senly.app/docs/mpesa-callbacks#proxy-only-access",
						"DARAJA_CALLBACK_SOURCE_IP_MISSING",
						403,
					);
				}

				assertAllowedDarajaCallbackSource(ctx.context, clientIp);

				const callbackTokenSecret = getCallbackTokenSecret();
				let attestedIntentId: string | undefined;
				if (callbackTokenSecret && isStkCallbackBody(ctx.body)) {
					const rawUrl = ctx.request?.url;
					const callbackToken = rawUrl
						? new URL(rawUrl).searchParams.get("t")
						: null;
					const checkoutRequestId = extractStkCheckoutRequestId(ctx.body);
					const boundIntent = checkoutRequestId
						? await ctx.context.internalAdapter.findPaymentIntentByProviderTransactionId(
								checkoutRequestId,
							)
						: null;
					const tokenIntentId = verifyCallbackToken(
						callbackToken,
						callbackTokenSecret,
						realClock.now(),
					);
					const attestedIntent =
						!boundIntent && tokenIntentId && checkoutRequestId
							? await ctx.context.internalAdapter.findPaymentIntentById(
									stripPrefix(tokenIntentId),
								)
							: null;
					const expectedIntent =
						boundIntent ??
						(attestedIntent &&
						checkoutRequestId &&
						mayOwnUnrecordedStkPrompt(attestedIntent, checkoutRequestId)
							? attestedIntent
							: null);
					if (
						checkStkCallbackToken(
							ctx.body,
							callbackToken,
							callbackTokenSecret,
							expectedIntent?.id ?? null,
							realClock.now(),
						)
					) {
						throw new ApiError(
							"Invalid or missing callback token",
							"DARAJA_CALLBACK_TOKEN_INVALID",
							403,
						);
					}
					attestedIntentId = boundIntent ? undefined : expectedIntent?.id;
				}

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.callback.received`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "callback.received",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/payment_intents/callback",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
					}),
				});

				const result = await processDarajaCallback(ctx.context, ctx.body, {
					attestedIntentId,
					providerCallbackId: callbackLog.id ?? undefined,
				});
				let callbackOutcome = darajaCallbackOutcome(result);
				if (result.kind === "b2c_result" && result.matched && !result.interim) {
					emitEvent(ctx.context, {
						type: "daraja.b2c.result",
						data: buildEventData({
							domain: PaymentProviders.DARAJA.toLowerCase(),
							action: "b2c.result",
							outcome: result.result.success ? "succeeded" : "failed",
							resource: { provider: PaymentProviders.DARAJA },
							request: {
								requestId: ctx.context.requestId ?? null,
								method: ctx.request?.method ?? null,
								route: "/payment_intents/callback",
								statusCode: 200,
								durationMs: getDurationMs(startedAt),
								userAgent: ctx.request?.headers.get("user-agent") ?? null,
							},
							related: { clientIp },
							details: {
								originator_conversation_id:
									result.result.originator_conversation_id,
								conversation_id: result.result.conversation_id,
								result_code: result.result.result_code,
								result_desc: result.result.result_desc,
								transaction_receipt: result.result.transaction_receipt ?? null,
								amount: result.result.amount ?? null,
								utility_account_funds:
									result.result.utility_account_funds ?? null,
								working_account_funds:
									result.result.working_account_funds ?? null,
								charges_paid_account_funds:
									result.result.charges_paid_account_funds ?? null,
								completed_at: result.result.completed_at ?? null,
							},
						}),
					});
				}
				if (
					result.kind === "account_balance_result" &&
					result.matched &&
					!result.interim
				) {
					emitEvent(ctx.context, {
						type: "daraja.account_balance.result",
						data: buildEventData({
							domain: PaymentProviders.DARAJA.toLowerCase(),
							action: "account_balance.result",
							outcome: result.result.success ? "succeeded" : "failed",
							resource: { provider: PaymentProviders.DARAJA },
							request: {
								requestId: ctx.context.requestId ?? null,
								method: ctx.request?.method ?? null,
								route: "/payment_intents/callback",
								statusCode: 200,
								durationMs: getDurationMs(startedAt),
								userAgent: ctx.request?.headers.get("user-agent") ?? null,
							},
							related: { clientIp },
							details: {
								app: result.app,
								originator_conversation_id:
									result.result.originator_conversation_id,
								conversation_id: result.result.conversation_id,
								result_code: result.result.result_code,
								result_desc: result.result.result_desc,
								accounts: result.result.accounts,
								completed_at: result.result.completed_at ?? null,
							},
						}),
					});
				}
				if (
					result.kind === "stk" &&
					result.matched &&
					result.payment_intent_id
				) {
					const promptSentAt = result.prompt_sent_at
						? Date.parse(result.prompt_sent_at)
						: Number.NaN;
					emitPaymentProgress(
						ctx.context,
						PaymentProgress.CALLBACK_RECEIVED,
						{ id: result.payment_intent_id },
						Number.isNaN(promptSentAt)
							? {}
							: { latency_ms: Math.max(0, startedAt - promptSentAt) },
					);
				}
				if (result.kind === "transaction_status" && result.c2b_settlement) {
					const settlement = await settleC2BConfirmationBody(
						ctx,
						result.c2b_settlement,
						result.c2b_payer_msisdn,
					);
					callbackOutcome = {
						...callbackOutcome,
						outcome: PULLED_RECOVERY_OUTCOMES[settlement],
						receipt_number: result.c2b_settlement.TransID,
						...(await c2bReceiptLinks(
							ctx.context,
							result.c2b_settlement.TransID,
						)),
					};
				}

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.callback.processed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "callback.processed",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/payment_intents/callback",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
						details: { ...callbackOutcome, kind: result.kind },
					}),
				});

				const responseBody =
					result.kind === "c2b"
						? result.validation_response
						: { ResultCode: 0, ResultDesc: "Accepted" };
				callbackLogClose = {
					...callbackOutcome,
					http_status: 200,
					response_body: responseBody,
				};
				return ctx.json(responseBody, { status: 200 });
			} catch (error) {
				callbackLogClose = callbackErrorClose(error);
				if (isRejectedDarajaCallback(error)) {
					await recordDarajaCallbackFailure(ctx.context, ctx.request, clientIp);
				}
				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.callback.failed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "callback.failed",
						outcome: "failed",
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/payment_intents/callback",
							statusCode:
								error instanceof ApiError ? Number(error.statusCode) : 500,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						error: getErrorMeta(error),
					}),
				});
				throw error;
			} finally {
				if (callbackLogClose) {
					await closeCallbackLog(ctx.context, callbackLog, callbackLogClose);
				}
			}
		},
	);
