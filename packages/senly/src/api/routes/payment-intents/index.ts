import { isDeepStrictEqual } from "node:util";

import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";
import {
	paymentIntentLifecycle,
	transitionPaymentIntent,
} from "@senly/machines/payment_intent/payment_intent.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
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
import { stalePaymentIntentAmount } from "@/core/customer-balance";
import { callerIntentMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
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
import {
	closeLiveAttempts,
	hasPromptSendClaim,
} from "@/core/payments/attempts/attempt-rounds";
import {
	confirmAccount,
	resolveConfirm,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
import {
	servePaymentIntent,
	servePaymentIntents,
} from "@/core/payments/attempts/served-intent";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import {
	receiptLinks,
	recordCallbackCandidate,
} from "@/core/payments/inbound/callback-log";
import {
	jsonInboundResponse,
	receiveInbound,
} from "@/core/payments/inbound/pipeline";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import { validateOperatorActor } from "@/core/payments/operator-actor";
import {
	holdForOperatorApproval,
	operatorApprovalReasons,
	operatorWriterOf,
	requestOperatorApproval,
	reversalAssetAmount,
} from "@/core/payments/operator-controls";
import {
	emitPaymentProgress,
	PaymentProgress,
} from "@/core/payments/progress-events";
import { PaymentPromptEnqueueError } from "@/core/payments/prompt-enqueue-error";
import {
	paymentErrorForOwner,
	withServedPaymentError,
} from "@/core/payments/provider-errors";
import { PULLED_RECOVERY_OUTCOMES } from "@/core/payments/pull-sweeper";
import { refundModeOf } from "@/core/payments/recorded-refund";
import { foldSettleChecks } from "@/core/payments/settle-check";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import { callbackReceivedAt } from "@/core/providers/daraja/callback-replay";
import {
	checkStkCallbackToken,
	extractStkCheckoutRequestId,
	getCallbackTokenSecret,
	isStkCallbackBody,
	verifyCallbackToken,
} from "@/core/providers/daraja/callback-token";
import {
	callbackKindForEnvelope,
	darajaCallbackEnvelope,
	darajaCallbackOutcome,
	findStkPromptOwner,
	mayOwnUnrecordedStkPrompt,
	processDarajaCallback,
} from "@/core/providers/daraja/process";
import { scheduleAttemptExpireJob } from "@/core/queue/queues/jobs";
import type {
	ExternalReversalCreateRequest,
	OperatorApprovalRequest,
	OperatorApprovalResponse,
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
	paymentIntentListRequestSchema,
	paymentIntentRetrieveQuerySchema,
	paymentIntentRetrieveRequestSchema,
	paymentIntentUpdateRequestSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
	PUBLISHED_PROVIDER,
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
import { operatorApprovalOpenApiSchema } from "../operator-approvals";
import { paymentPromptLimitResponse } from "../pay/link-payment";
import { refundResponseOpenApiSchema } from "../refunds";

const paymentAttemptNextActionOpenApiSchema = {
	nullable: true,
	description: "Next action required from the payer to complete this attempt.",
	oneOf: [
		{
			type: "object" as const,
			properties: {
				type: { type: "string" as const, enum: ["approve_on_phone"] },
				expires_at: { type: "integer" as const, nullable: true },
			},
			required: ["type", "expires_at"],
		},
		{
			type: "object" as const,
			properties: {
				type: { type: "string" as const, enum: ["pay_with_reference"] },
				network: { type: "string" as const },
				account: {
					type: "string" as const,
					description: "Account the payer pays into, such as a paybill number.",
				},
				reference: {
					type: "string" as const,
					description:
						"Reference the payer enters with the payment, such as an account number.",
				},
				amount: {
					type: "integer" as const,
					description:
						"Exact amount to pay, in the currency's minor units. Any other amount goes to review.",
				},
				currency: { type: "string" as const },
				expires_at: { type: "integer" as const, nullable: true },
			},
			required: [
				"type",
				"network",
				"account",
				"reference",
				"amount",
				"currency",
				"expires_at",
			],
		},
		{
			type: "object" as const,
			properties: {
				type: { type: "string" as const, enum: ["send_transfer"] },
				network: { type: "string" as const },
				asset_id: { type: "string" as const },
				recipient: { type: "string" as const },
				amount: { type: "string" as const },
				payment_uri: { type: "string" as const, nullable: true },
				reference: { type: "string" as const, nullable: true },
				expires_at: { type: "integer" as const, nullable: true },
			},
			required: [
				"type",
				"network",
				"asset_id",
				"recipient",
				"amount",
				"payment_uri",
				"reference",
				"expires_at",
			],
		},
	],
};

const paymentAttemptResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("pat"),
		object: { type: "string", enum: ["payment_attempt"] },
		payment_intent_id: publicIdOpenApi("pi"),
		network: { type: "string" },
		flow: {
			type: "string",
			enum: ["PUSH_PROMPT", "PAYER_TRANSFER", "UNSOLICITED"],
		},
		status: {
			type: "string",
			enum: [
				"STARTED",
				"PENDING",
				"OUTCOME_UNKNOWN",
				"SUCCEEDED",
				"SUCCEEDED_LATE",
				"FAILED",
				"SUPERSEDED",
			],
		},
		amount: { type: "integer" },
		currency: { type: "string" },
		asset_id: { type: "string" },
		asset_symbol: { type: "string" },
		asset_decimals: { type: "integer" },
		asset_amount: { type: "string" },
		payer: {
			type: "object",
			nullable: true,
			properties: {
				type: { type: "string", enum: ["phone", "address"] },
				display: { type: "string" },
			},
			required: ["type", "display"],
		},
		payment_line: {
			type: "object",
			nullable: true,
			properties: {
				text: { type: "string" },
				explorer_url: { type: "string", nullable: true },
			},
			required: ["text", "explorer_url"],
		},
		next_action: paymentAttemptNextActionOpenApiSchema,
		last_error: lastErrorOpenApi("payment"),
		receipt_id: publicIdOpenApi("rcpt", { nullable: true }),
		expires_at: { type: "integer", nullable: true },
		created_at: { type: "integer", description: "Unix timestamp" },
		updated_at: { type: "integer", nullable: true },
	},
	required: [
		"id",
		"object",
		"payment_intent_id",
		"network",
		"flow",
		"status",
		"amount",
		"currency",
		"asset_id",
		"asset_symbol",
		"asset_decimals",
		"asset_amount",
		"payer",
		"payment_line",
		"next_action",
		"last_error",
		"receipt_id",
		"expires_at",
		"created_at",
		"updated_at",
	],
};

const paymentIntentResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("pi"),
		object: { type: "string", enum: ["payment_intent"] },
		amount: { type: "integer" },
		amount_received: { type: "integer" },
		currency: { type: "string", enum: [...PUBLISHED_CURRENCIES] },
		customer_id: publicIdOpenApi("cus"),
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
		latest_attempt: {
			...paymentAttemptResponseOpenApiSchema,
			nullable: true,
		},
		attempts: {
			type: "array",
			items: paymentAttemptResponseOpenApiSchema,
			description: "Populated when expand includes 'attempts'.",
		},
		next_action: paymentAttemptNextActionOpenApiSchema,
		idempotency_key: { type: "string", nullable: true },
		description: { type: "string", nullable: true },
		subscription_id: publicIdOpenApi("sub", { nullable: true }),
		invoice_id: publicIdOpenApi("in", { nullable: true }),
		mode: { type: "string", enum: ["live", "test"] },
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		reporting: { $ref: "#/components/schemas/ReportingValue", nullable: true },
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
		"amount_received",
		"currency",
		"customer_id",
		"status",
		"latest_attempt",
		"next_action",
		"mode",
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

const extractExpand = (query?: {
	expand?: readonly string[];
	"expand[]"?: readonly string[];
}): string[] => [...(query?.expand ?? []), ...(query?.["expand[]"] ?? [])];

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
			if (
				!live ||
				(await hasPromptSendClaim(ctx.context.internalAdapter, live.id))
			) {
				return null;
			}
			const storedPayer =
				await ctx.context.internalAdapter.findPaymentIntentPayer(live.id);
			const paymentError = paymentErrorForOwner(
				ctx.context.paymentRegistry,
				{
					provider: storedPayer?.provider ?? PUBLISHED_PROVIDER,
					network: live.latest_attempt?.network,
				},
				"payment_initiation_failed",
				realClock.now(),
			);
			const reverted =
				await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntent.id,
					INITIATION_UNSENT_SOURCES,
					{
						status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					},
				);
			if (reverted) {
				const revertedAt = realClock.now();
				const existingAttempts =
					await ctx.context.internalAdapter.listPaymentAttemptsForIntent(
						reverted.id,
					);
				await closeLiveAttempts(ctx.context, reverted.id, "FAIL", {
					last_error: paymentError,
				});
				if (ctx.context.internalAdapter.releasePaymentAttemptMatchKeys) {
					for (const candidate of existingAttempts) {
						if (
							candidate.status === "STARTED" ||
							candidate.status === "PENDING" ||
							candidate.status === "OUTCOME_UNKNOWN"
						) {
							await ctx.context.internalAdapter.releasePaymentAttemptMatchKeys(
								candidate.id,
								{
									released_at: revertedAt,
									quarantine_until: revertedAt,
								},
							);
						}
					}
				}
				return (
					(await ctx.context.internalAdapter.findPaymentIntentById(
						reverted.id,
					)) ?? reverted
				);
			}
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
							`${reverted.id}:reverted:${reverted.latest_attempt?.id ?? ctx.context.requestId}`,
						),
					}
				: null,
	});

const paymentIntentExample = {
	id: "pi_01923f3a-7c2e-7000-8000-000000000050",
	object: "payment_intent",
	amount: 250000,
	amount_received: 0,
	currency: PUBLISHED_CURRENCY,
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	status: "REQUIRES_CONFIRMATION",
	latest_attempt: null,
	next_action: null,
	idempotency_key: null,
	description: "Growth plan for August",
	subscription_id: null,
	invoice_id: null,
	mode: "test",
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
									required: ["amount", "currency", "customer_id"],
									properties: {
										amount: {
											type: "integer",
											minimum: 1,
											description:
												"Amount in the smallest currency unit (e.g. cents). Must be positive.",
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description: "Three-letter ISO currency code.",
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
											enum: ["DARAJA"],
											default: "DARAJA",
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
									currency: PUBLISHED_CURRENCY,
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
				metadata: callerMetadata,
			} = ctx.body;
			const metadata =
				callerMetadata === undefined || callerMetadata === null
					? callerMetadata
					: callerIntentMetadata(callerMetadata);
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
					phone_number: phone_number ?? null,
					provider: provider ?? null,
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

				refuseAmountOffStep(
					amount,
					currency,
					ctx.context.paymentRegistry.router().amountRules(currency),
				);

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
								currency,
								phone_number,
								customer_id,
								provider,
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
					const existingPayer = existing
						? await ctx.context.internalAdapter.findPaymentIntentPayer(
								existing.id,
							)
						: null;
					const sameRequest =
						existing != null &&
						stripPrefix(existing.customer_id) === stripPrefix(customer_id) &&
						existing.amount === amount &&
						existing.currency === currency &&
						(existingPayer?.phone_number ?? null) === (phone_number ?? null) &&
						(existingPayer?.provider ?? null) === (provider ?? null) &&
						(existing.invoice_id ? stripPrefix(existing.invoice_id) : null) ===
							(invoice_id ? stripPrefix(invoice_id) : null) &&
						(existing.subscription_id
							? stripPrefix(existing.subscription_id)
							: null) ===
							(subscription_id ? stripPrefix(subscription_id) : null);

					if (sameRequest) {
						const served = await servePaymentIntent(ctx.context, existing);
						if (acquiredIdempotencyRecordId) {
							await completeIdempotencyRecord(ctx.context, {
								recordId: acquiredIdempotencyRecordId,
								lockToken: acquiredIdempotencyLockToken!,
								responseBody: served,
								responseStatus: 201,
							});
							acquiredIdempotencyRecordId = null;
							acquiredIdempotencyLockToken = null;
						}
						return ctx.json(served, { status: 201 });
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
			query: paymentIntentRetrieveQuerySchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a payment intent",
					tags: ["Payment Intents"],
					description:
						"Retrieve a payment intent by its ID. Returns the payment intent " +
						"object including current status, latest attempt, and next action.",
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
										amount_received: 250000,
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

				return ctx.json(
					await servePaymentIntent(ctx.context, paymentIntent, {
						expand: extractExpand(ctx.query),
					}),
					{
						status: 200,
					},
				);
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

				const sanitizedMetadata =
					metadata !== undefined ? callerIntentMetadata(metadata) : undefined;

				const updateData: {
					amount?: number;
					phone_number?: string;
					description?: string;
					metadata?: Metadata;
				} = {};
				if (amount !== undefined) updateData.amount = amount;
				if (phone_number !== undefined) updateData.phone_number = phone_number;
				if (description !== undefined) updateData.description = description;
				if (sanitizedMetadata !== undefined)
					updateData.metadata = sanitizedMetadata;

				const existingPayer =
					phone_number !== undefined
						? await ctx.context.internalAdapter.findPaymentIntentPayer(id)
						: null;

				const previousAttributes: Record<string, unknown> = {};
				if (amount !== undefined) previousAttributes.amount = existing.amount;
				if (description !== undefined)
					previousAttributes.description = existing.description;
				if (sanitizedMetadata !== undefined)
					previousAttributes.metadata = existing.metadata;
				const auditBefore =
					phone_number !== undefined
						? {
								...previousAttributes,
								phone_number: existingPayer?.phone_number ?? null,
							}
						: previousAttributes;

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
								const lockedPayer =
									phone_number !== undefined
										? await ctx.context.internalAdapter.findPaymentIntentPayer(
												id,
											)
										: null;
								if (
									(amount === undefined || amount === locked.amount) &&
									(phone_number === undefined ||
										phone_number === lockedPayer?.phone_number) &&
									(description === undefined ||
										description === locked.description) &&
									(sanitizedMetadata === undefined ||
										isDeepStrictEqual(sanitizedMetadata, locked.metadata))
								) {
									throw new UnchangedPaymentIntent(locked);
								}
							}
							if (amount !== undefined && amount !== locked?.amount) {
								refuseAmountOffStep(
									amount,
									existing.currency,
									ctx.context.paymentRegistry
										.router()
										.amountRules(existing.currency),
								);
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
							const updated =
								await ctx.context.internalAdapter.updatePaymentIntentIfUpdatable(
									id,
									updateData,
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
								`${id}:updated:${ctx.context.requestId}`,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: id,
								changes: {
									before: auditBefore,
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

				return ctx.json(await servePaymentIntent(ctx.context, result), {
					status: 200,
				});
			} catch (error) {
				if (error instanceof UnchangedPaymentIntent) {
					return ctx.json(
						await servePaymentIntent(ctx.context, error.paymentIntent),
						{ status: 200 },
					);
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

				return ctx.json(
					{
						...result,
						data: await servePaymentIntents(ctx.context, result.data, {
							expand: extractExpand(ctx.query),
						}),
					},
					{ status: 200 },
				);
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
			query: paymentIntentRetrieveQuerySchema,
			body: paymentIntentConfirmRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentIntentConfirmRequest,
				},
				openapi: openapi({
					summary: "Confirm a payment intent",
					tags: ["Payment Intents"],
					description:
						"Confirm a payment intent with a payment method and create a payment attempt. " +
						"The payment intent must be in REQUIRES_CONFIRMATION, REQUIRES_ACTION, or FAILED status. " +
						"After confirmation, the status transitions to PROCESSING and `next_action` describes the payer's next step.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										payment_method: {
											description:
												"Payment method to confirm with (mobile_money, stablecoin, or saved pm_... id).",
											oneOf: [
												{
													type: "object",
													required: ["type", "network"],
													properties: {
														type: { type: "string", enum: ["mobile_money"] },
														network: { type: "string" },
														phone: {
															type: "string",
															description:
																"Payer's phone number for an approval prompt. Leave it out to get pay_with_reference instructions instead, where the network supports them.",
														},
													},
												},
												{
													type: "object",
													required: ["type", "network", "asset"],
													properties: {
														type: { type: "string", enum: ["stablecoin"] },
														network: { type: "string" },
														asset: { type: "string" },
													},
												},
												{
													type: "object",
													required: ["id"],
													properties: {
														id: publicIdOpenApi("pm"),
													},
												},
											],
										},
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description:
												"Optional phone number override for this confirmation.",
										},
									},
								},
								example: {
									payment_method: {
										type: "mobile_money",
										network: "mpesa",
										phone: "+254712345678",
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description:
								"Payment intent confirmed and payment attempt created. Status is now PROCESSING.",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentIntentResponseOpenApiSchema,
									example: {
										...paymentIntentExample,
										status: "PROCESSING",
										next_action: {
											type: "approve_on_phone",
											expires_at: 1756293900,
										},
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, invalid payer identifier, the payment intent already succeeded or was canceled, its amount is not a multiple of the payment method's step or is above the payment method's limit for one payment, its amount or customer does not match the linked invoice, or its payment method is inactive on this server",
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
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_INTENT_ALREADY_CANCELED",
											"PAYMENT_INTENT_ALREADY_SUCCEEDED",
											"PAYMENT_METHOD_INACTIVE",
											"PAYMENT_NETWORK_UNAVAILABLE",
											"PAYMENT_PAYER_INVALID",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Payment intent, payment method, or linked invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
										"PAYMENT_INTENT_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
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
						"503": {
							...serviceUnavailableResponse,
							description:
								"Service temporarily unavailable or reservation capacity exhausted for this amount",
							content: {
								"application/json": {
									schema: errorSchema("api_error", [
										"SERVICE_UNAVAILABLE",
										"DATABASE_UNAVAILABLE",
										"DATABASE_LOCK_CONFLICT",
										"PAYMENT_RESERVATION_CAPACITY_EXHAUSTED",
									]),
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { payment_method, phone_number } = ctx.body;
			const expand = extractExpand(ctx.query);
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
					payment_method: payment_method ?? null,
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
				const storedPayer =
					await ctx.context.internalAdapter.findPaymentIntentPayer(id);
				const route = await resolveConfirm(ctx.context, {
					intent: existing,
					paymentMethod: payment_method ?? {
						provider: storedPayer?.provider ?? PUBLISHED_PROVIDER,
						phone: phone_number ?? storedPayer?.phone_number ?? null,
					},
					audience: "operator",
					payWithReference: true,
				});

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

				if (route.flow === "PUSH_PROMPT" && route.payer) {
					await consumeStkPromptAllowance(ctx.context, {
						paymentLinkId: existing.invoice_id ?? existing.id,
						phoneNumber: route.payer,
						testClockId: existing.test_clock_id,
					});
				}

				const preparedAttempt = {
					provider: route.provider,
					network: route.network.id,
					flow: route.flow,
					asset_id: route.asset.id,
					asset_symbol: route.asset.symbol,
					asset_decimals: route.asset.decimals,
					asset_unit: route.asset.unit,
					asset_amount: route.prepared?.amount ?? BigInt(existing.amount),
					expected_amount: route.prepared?.expectedAmount,
					asset_offset: route.prepared?.offset ?? 0n,
					account: confirmAccount(route, route.prepared),
					payer_type:
						route.payer !== null &&
						(route.network.payer.type === "phone" ||
							route.network.payer.type === "address")
							? route.network.payer.type
							: null,
					payer_identifier: route.payer,
					next_action: route.prepared?.nextAction ?? null,
					match_keys: route.prepared?.matchKeys ?? [],
				};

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
								await ctx.context.internalAdapter.confirmPaymentIntent(
									id,
									ctx.body,
									{ prepared: preparedAttempt },
								);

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
								},
							},
							object_type: "payment_intent",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								`${id}:confirmed:${paymentIntent.latest_attempt?.id ?? ctx.context.requestId}`,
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
									},
									after: {
										status: paymentIntent.status,
										network: route.network.id,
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
					if (route.flow === "PUSH_PROMPT" && route.adapter.collect?.send) {
						await enqueueAttemptSend(
							ctx.context,
							requirePaymentQueues(ctx),
							route,
							result,
						);
					} else if (
						route.flow === "PAYER_TRANSFER" &&
						ctx.context.internalQueues &&
						result.latest_attempt
					) {
						const storedAttempt =
							await ctx.context.internalAdapter.findPaymentAttempt(
								result.latest_attempt.id,
							);
						if (storedAttempt?.watch_until) {
							await scheduleAttemptExpireJob(
								ctx.context.internalQueues,
								{
									attempt_id: storedAttempt.id,
									network: storedAttempt.network,
								},
								storedAttempt.watch_until,
							);
						}
					}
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
				const served = await servePaymentIntent(ctx.context, result, {
					expand,
				});
				acquiredIdempotencyRecordId = null;
				acquiredIdempotencyLockToken = null;
				await completeIdempotencyRecord(ctx.context, {
					recordId: idempotency.recordId,
					lockToken,
					responseBody: served,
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
								resource: served,
								request: getPaymentIntentRequestMeta(
									ctx,
									"/payment_intents/:id/confirm",
									startedAt,
									200,
								),
								apiEvent,
								details: {
									previousStatus,
									network: route.network.id,
								},
							}),
						});
					},
				});

				return ctx.json(served, {
					status: 200,
				});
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
						payment_method: payment_method ?? null,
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

							await closeLiveAttempts(ctx.context, id, "SUPERSEDE");
							return (
								(await ctx.context.internalAdapter.findPaymentIntentById(id)) ??
								canceled
							);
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

				return ctx.json(await servePaymentIntent(ctx.context, result), {
					status: 200,
				});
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

const externalReversalExample = {
	id: "ref_01923f3a-7c2e-7000-8000-000000000021",
	object: "refund",
	payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000001",
	transaction_id: null,
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000003",
	amount: 150000,
	from_balance: false,
	currency: PUBLISHED_CURRENCY,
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
						"changes nothing. On a chain network with recorded refunds, the " +
						"request is accepted only when the 24-hour recheck found the " +
						"payment's settled transfer missing from the chain. It needs note " +
						"and an Idempotency-Key header, takes no provider_reference, and " +
						"always answers 202 with a pending operator approval. After a " +
						"second approval Senly records a SUCCEEDED refund with reason " +
						"TRANSFER_MISSING whose provider_reference is the receipt id, once " +
						"per receipt.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["actor"],
									properties: {
										actor: {
											type: "string",
											minLength: 3,
											maxLength: 64,
											description:
												"The operator recording the reversal. Cannot start with studio:.",
										},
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
											description:
												"The M-PESA receipt number of the reversal. Required except on chain networks, where the missing receipt is the reference.",
										},
										reversed_at: {
											type: "integer",
											minimum: 0,
											description:
												"When Safaricom reversed the payment, in epoch seconds. Defaults to the time of the request.",
										},
										note: {
											type: "string",
											minLength: 1,
											maxLength: 1000,
											description:
												"Why the reversal is recorded. Required on chain networks; kept on the audit log.",
										},
									},
								},
								example: {
									actor: "ops-wanjiku",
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
						"202": {
							description:
								"The reversal is stored as a pending operator approval and nothing is recorded until another operator approves it, or the same operator approves it after 24 hours. A chain reversal of a missing transfer always takes this path; any other reversal takes it when the reversed asset amount is at or above the paid asset's high_value_from",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: operatorApprovalOpenApiSchema },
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
										[
											"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
											"VALIDATION_ERROR",
											"OPERATOR_ACTOR_INVALID",
											"IDEMPOTENCY_KEY_REQUIRED",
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
							description:
								"A refund of another payment intent, or one with a different amount, already holds this provider_reference, the amount is above what remains refundable, the payment intent has nothing left to reverse and an external reversal is recorded on it, or a chain payment has no receipt that the recheck found missing",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"REFUND_PROVIDER_REFERENCE_IN_USE",
											"REFUND_AMOUNT_EXCEEDS_PAYMENT",
											"PAYMENT_INTENT_ALREADY_REVERSED",
											"EXTERNAL_REVERSAL_TRANSFER_NOT_MISSING",
											"PAYMENT_CAPABILITY_UNSUPPORTED",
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
			const {
				actor: rawActor,
				amount,
				provider_reference,
				reversed_at,
				note,
			} = ctx.body;
			let claim: { recordId: string; lockToken: number } | null = null;

			try {
				const actor = validateOperatorActor(rawActor);
				const intent =
					await ctx.context.internalAdapter.findPaymentIntentById(id);
				if (!intent) {
					throw new ApiError(
						`Payment intent ${id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}

				const reversalAmount = amount ?? intent.amount;
				const intentProvider =
					(await ctx.context.internalAdapter.findPaymentIntentPayer(intent.id))
						?.provider ?? "DARAJA";
				const chainPaid =
					intentProvider !== "DARAJA" ||
					(
						await ctx.context.internalAdapter.listPaymentAttemptsForIntent(
							intent.id,
						)
					).some(
						(attempt) =>
							attempt.status === "SUCCEEDED" && attempt.network !== "mpesa",
					);
				if (chainPaid) {
					if (
						refundModeOf(
							ctx.context.paymentRegistry,
							intentProvider,
							intent.test_clock_id ?? null,
						) !== "recorded"
					) {
						throw new ApiError(
							`Payment intent ${intent.id} was paid on a chain network whose provider does not record refunds`,
							"PAYMENT_CAPABILITY_UNSUPPORTED",
							409,
						);
					}
					if (amount !== undefined) {
						throw new ApiError(
							"A reversal of a missing chain transfer reverses what is left of the payment and takes no amount",
							"VALIDATION_ERROR",
							400,
							{ param: "amount", location: "body" },
						);
					}
					if (note === undefined) {
						throw new ApiError(
							"A reversal of a chain payment needs note",
							"VALIDATION_ERROR",
							400,
							{ param: "note", location: "body" },
						);
					}
					const idempotencyScope = `payment_intent.external_reversal:${intent.id}`;
					const idempotencyKey = readIdempotencyKey(ctx);
					if (!idempotencyKey) {
						throw new IdempotencyKeyRequiredError(idempotencyScope);
					}
					const idempotency = await claimIdempotencyRecord(ctx.context, {
						scope: idempotencyScope,
						key: idempotencyKey,
						...idempotencyRequestHashes({
							payment_intent_id: intent.id,
							actor,
							note,
							amount: amount ?? null,
							reversed_at: reversed_at ?? null,
						}),
					});
					if (idempotency.kind === "replay") {
						return ctx.json(
							replayedBody<OperatorApprovalResponse>(idempotency.response),
							{ status: idempotency.responseStatus ?? 202 },
						);
					}
					const acquired = {
						recordId: idempotency.recordId,
						lockToken: idempotency.lockToken,
					};
					claim = acquired;

					const receipt =
						await ctx.context.internalAdapter.findSettledReceiptForPaymentIntent(
							intent.id,
						);
					if (receipt?.review_reason !== "settled_transfer_missing") {
						throw new ApiError(
							`Payment intent ${intent.id} has no settled receipt that the recheck found missing from the chain`,
							"EXTERNAL_REVERSAL_TRANSFER_NOT_MISSING",
							409,
						);
					}
					const reversed =
						await ctx.context.internalAdapter.findRefundByProviderReference(
							receipt.id,
						);
					if (reversed) {
						throw new ApiError(
							`Receipt ${receipt.id} is already reversed by refund ${reversed.id}`,
							"REFUND_PROVIDER_REFERENCE_IN_USE",
							409,
							{ refund_id: reversed.id },
						);
					}

					const missing: OperatorApprovalRequest = {
						action: "payment_intent.external_reversal",
						payload: {
							provider_reference: receipt.id,
							note,
							reason: "TRANSFER_MISSING",
						},
					};
					if (reversed_at !== undefined) {
						missing.payload.reversed_at = reversed_at;
					}
					const reasons = operatorApprovalReasons(
						await reversalAssetAmount(
							ctx.context.internalAdapter,
							ctx.context.paymentRegistry,
							intent,
							reversalAmount,
						),
					);
					const pending = await runWithTransaction(
						ctx.context.adapter,
						async () => {
							const requested = await requestOperatorApproval(
								ctx.context.internalAdapter,
								ctx.context.adapter,
								{
									request: missing,
									reasons: ["transfer_missing", ...reasons],
									objectType: "payment_intent",
									objectId: intent.id,
									amount: reversalAmount,
									currency: intent.currency,
									actor,
								},
								operatorWriterOf(ctx),
							);
							await completeIdempotencyRecord(ctx.context, {
								recordId: acquired.recordId,
								lockToken: acquired.lockToken,
								responseBody: requested.approval,
								responseStatus: 202,
							});
							return requested;
						},
						{ requireTransaction: true },
					);
					claim = null;
					await runPostCommitEffects(ctx, {
						event: pending.event,
						scope: "payment_intent.external_reversal.approval_requested",
					});
					return ctx.json(pending.approval, { status: 202 });
				}
				if (provider_reference === undefined) {
					throw new ApiError(
						"An external reversal needs provider_reference",
						"VALIDATION_ERROR",
						400,
						{ param: "provider_reference", location: "body" },
					);
				}

				const request: OperatorApprovalRequest = {
					action: "payment_intent.external_reversal",
					payload: { provider_reference },
				};
				if (amount !== undefined) request.payload.amount = amount;
				if (reversed_at !== undefined) {
					request.payload.reversed_at = reversed_at;
				}
				const held = await holdForOperatorApproval(ctx, {
					request,
					reasons: operatorApprovalReasons(
						await reversalAssetAmount(
							ctx.context.internalAdapter,
							ctx.context.paymentRegistry,
							intent,
							reversalAmount,
						),
					),
					objectType: "payment_intent",
					objectId: intent.id,
					amount: reversalAmount,
					currency: intent.currency,
					actor,
				});
				if (held !== null) return ctx.json(held, { status: 202 });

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
									actor_id: actor,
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

				return ctx.json(
					withServedPaymentError(ctx.context.paymentRegistry, reversal.refund),
					{ status },
				);
			} catch (error) {
				let thrown = error;
				if (claim) {
					thrown = await settleIdempotencyFailure(ctx.context, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						error,
						requestId: ctx.context.requestId,
					});
				}
				emitPaymentIntentFailure(ctx, {
					type: "payment_intent.external_reversal_failed",
					route: "/payment_intents/:id/external_reversals",
					startedAt,
					error: thrown,
					paymentIntentId: id,
					input: {
						amount: amount ?? null,
						provider_reference: provider_reference ?? null,
						reversed_at: reversed_at ?? null,
					},
				});
				throw thrown;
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
			disableBody: true,
			metadata: {
				public: true,
				hideFromReference: true,
				inbound: true,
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
										"CALLBACK_SOURCE_IP_FORBIDDEN",
										"CALLBACK_SOURCE_IP_MISSING",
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
						"429": {
							description: "Too many rejected callbacks from this source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("rate_limit_error", [
										"CALLBACK_RATE_LIMITED",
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
			try {
				return await receiveInbound(
					ctx.context,
					ctx.request,
					"/payment_intents/callback",
					async ({ request, log }) => {
						const body: unknown = JSON.parse(
							new TextDecoder().decode(request.body),
						);
						await recordCallbackCandidate(ctx.context, log.id, {
							kind: callbackKindForEnvelope(darajaCallbackEnvelope(body)),
						});
						const callbackTokenSecret = getCallbackTokenSecret();
						const receivedAt = callbackReceivedAt(ctx.request);
						let attestedIntentId: string | undefined;
						if (callbackTokenSecret && isStkCallbackBody(body)) {
							const callbackToken = request.query.t ?? null;
							const checkoutRequestId = extractStkCheckoutRequestId(body);
							const boundIntent = checkoutRequestId
								? ((
										await findStkPromptOwner(
											ctx.context.internalAdapter,
											checkoutRequestId,
										)
									)?.intent ?? null)
								: null;
							const tokenIntentId = verifyCallbackToken(
								callbackToken,
								callbackTokenSecret,
								receivedAt,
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
								(await mayOwnUnrecordedStkPrompt(
									ctx.context.internalAdapter,
									attestedIntent,
								))
									? attestedIntent
									: null);
							if (
								checkStkCallbackToken(
									body,
									callbackToken,
									callbackTokenSecret,
									expectedIntent?.id ?? null,
									receivedAt,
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
							type: `${"DARAJA".toLowerCase()}.callback.received`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "callback.received",
								resource: {
									provider: "DARAJA",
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

						const result = await processDarajaCallback(ctx.context, body, {
							attestedIntentId,
							providerCallbackId: log.id ?? undefined,
						});
						let callbackOutcome = darajaCallbackOutcome(result);
						if (
							result.kind === "b2c_result" &&
							result.matched &&
							!result.interim
						) {
							emitEvent(ctx.context, {
								type: "daraja.b2c.result",
								data: buildEventData({
									domain: "DARAJA".toLowerCase(),
									action: "b2c.result",
									outcome: result.result.success ? "succeeded" : "failed",
									resource: { provider: "DARAJA" },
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
										transaction_receipt:
											result.result.transaction_receipt ?? null,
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
									domain: "DARAJA".toLowerCase(),
									action: "account_balance.result",
									outcome: result.result.success ? "succeeded" : "failed",
									resource: { provider: "DARAJA" },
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
							emitPaymentProgress(
								ctx.context,
								PaymentProgress.CALLBACK_RECEIVED,
								{ id: result.payment_intent_id },
								result.sent_at
									? {
											latency_ms: Math.max(
												0,
												startedAt - result.sent_at.getTime(),
											),
										}
									: {},
							);
						}
						if (result.kind === "transaction_status" && result.c2b_settlement) {
							const settlement = await settleC2BConfirmationBody(
								ctx,
								result.c2b_settlement,
								foldSettleChecks([
									{ source: "transaction_status", outcome: "confirmed" },
								]),
								result.c2b_payer_msisdn,
							);
							callbackOutcome = {
								...callbackOutcome,
								outcome: PULLED_RECOVERY_OUTCOMES[settlement],
								receipt_number: result.c2b_settlement.TransID,
								...(await receiptLinks(
									ctx.context,
									"DARAJA",
									result.c2b_settlement.TransID,
								)),
							};
						}

						emitEvent(ctx.context, {
							type: `${"DARAJA".toLowerCase()}.callback.processed`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "callback.processed",
								resource: {
									provider: "DARAJA",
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

						return {
							outcome: callbackOutcome,
							response:
								result.kind === "c2b"
									? jsonInboundResponse(result.validation_response)
									: undefined,
						};
					},
				);
			} catch (error) {
				emitEvent(ctx.context, {
					type: `${"DARAJA".toLowerCase()}.callback.failed`,
					data: buildEventData({
						domain: "DARAJA".toLowerCase(),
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
			}
		},
	);
