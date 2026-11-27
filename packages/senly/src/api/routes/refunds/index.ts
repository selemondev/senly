import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
} from "@senly/errors";
import { ProviderRequestStatus } from "@senly/machines";
import {
	refundLifecycle,
	transitionRefund,
} from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	CreditNoteStatus,
	EventsEnum,
	formatMoney,
	InvoiceStatus,
	money,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { idempotencyKeyParameter, openapi } from "@/core/api/utils/openapi";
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
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	creditableOnPayment,
	findCreditNoteByRefund,
} from "@/core/credit-notes/credit-notes";
import {
	debitBalance,
	isBalanceFundingIntent,
	lockCustomer,
	runCustomerBalanceEffects,
	voidInvoicePaidReturnedToBalance,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
	violatesConstraint,
} from "@/core/idempotency";
import {
	isOnAmountStep,
	providerAmountStep,
} from "@/core/payments/money-scale";
import { withServedPaymentError } from "@/core/payments/provider-errors";
import { returnRefundBalance } from "@/core/payments/refund-balance";
import {
	failUnsentRefund,
	findRefundsFlaggedAgainst,
	isReversalClaimedByAnotherRefund,
	isReversalFailureUnconfirmed,
	newAttemptMetadata,
	nextProcessingAttempt,
	previousAttemptMetadata,
	requeueStoredReversalResult,
} from "@/core/payments/refund-reversal-claim";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { findRefundBalanceShortfall } from "@/core/providers/daraja/last-account-balance";
import {
	currentReversalRequest,
	recordRetiredReversalRequest,
} from "@/core/providers/daraja/reversal-requests";
import { darajaOptions } from "@/core/providers/daraja/settings";
import { isDarajaTransactionStatusConfigured } from "@/core/providers/daraja/utils";
import {
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	RefundCancelRequest,
	RefundCreateRequest,
	RefundListRequest,
	RefundResponse,
} from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
	refundCancelRequestSchema,
	refundCreateRequestSchema,
	refundListRequestSchema,
	refundProcessRequestSchema,
	refundRetrieveRequestSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const CANCELABLE_REFUND_STATUSES = refundLifecycle.sources({ type: "CANCEL" });
const CANCELABLE_CLAIMED_REFUND_STATUSES = refundLifecycle.sources({
	type: "CANCEL",
	reversalClaimedByAnotherRefund: true,
});

type RefundRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

const getRefundRequestMeta = (
	ctx: RefundRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
) => ({
	requestId: ctx.context.requestId ?? null,
	method: ctx.request?.method ?? null,
	route,
	statusCode,
	durationMs: getDurationMs(startedAt),
	userAgent: ctx.request?.headers.get("user-agent") ?? null,
	forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
	realIp: ctx.request?.headers.get("x-real-ip") ?? null,
});

const getRefundAuditContext = (
	ctx: RefundRouteContext,
	apiVersion: string,
) => ({
	api_version: apiVersion,
	ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
	user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	...(ctx.context.requestId
		? { metadata: { request_id: ctx.context.requestId } }
		: {}),
});

const requireRefundQueues = (ctx: RefundRouteContext): InternalQueues => {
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

const unconfirmedReversalError = (refundId: string) =>
	new ApiError(
		`Refund ${refundId} failed after its reversal request reached M-PESA, and M-PESA has not yet confirmed through Transaction Status that the reversal failed`,
		"REFUND_REVERSAL_UNCONFIRMED",
		409,
	);

const refuseUnconfirmedReversal = async (
	context: PaymentContext,
	refund: RefundResponse,
): Promise<never> => {
	if (context.internalQueues) {
		try {
			await enqueueRefundCheckJob(context.internalQueues, {
				refund_id: refund.id,
			});
		} catch (error) {
			context.logger.warn(
				"Refund reversal status check could not be queued; the refund stays refused until it is",
				{
					refundId: refund.id,
					error: {
						message: error instanceof Error ? error.message : String(error),
					},
				},
			);
		}
	}
	throw unconfirmedReversalError(refund.id);
};

const refuseRefundOfVoidPaidReturned = async (
	adapter: DBAdapter,
	intent: { id: string; invoice_id?: string | null } | null,
	invoiceStatus: string | undefined,
) => {
	if (
		intent?.invoice_id &&
		invoiceStatus === InvoiceStatus.VOID &&
		(await voidInvoicePaidReturnedToBalance(
			adapter,
			intent.invoice_id,
			intent.id,
		))
	) {
		throw new ApiError(
			`Payment intent ${intent.id} was returned to the customer balance when its invoice was voided`,
			"REFUND_PAYMENT_RETURNED_TO_BALANCE",
			409,
		);
	}
};

export const refundResponseOpenApiSchema = {
	type: "object" as const,
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["refund"] },
		payment_intent_id: { type: "string" },
		amount: { type: "integer" },
		from_balance: {
			type: "boolean",
			description:
				"Whether the refund pays out money the customer holds as balance",
		},
		reason: {
			type: "string",
			enum: [
				"REQUESTED_BY_CUSTOMER",
				"DUPLICATE",
				"FRAUDULENT",
				"OTHER",
				"EXTERNAL_REVERSAL",
			],
			description:
				"EXTERNAL_REVERSAL marks an M-PESA reversal recorded through POST /payment_intents/:id/external_reversals",
		},
		provider_reference: { type: "string", nullable: true },
		status: {
			type: "string",
			enum: ["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "CANCELED"],
		},
		last_error: lastErrorOpenApi("refund"),
		provider_metadata: {
			type: "object",
			nullable: true,
			description:
				"M-PESA reversal references: originator_conversation_id, conversation_id, reversal_ack (response_code, response_description), reversal_result_code, reversal_result_desc, reversal_transaction_id and provider_callback_id, plus reversal state such as processing_attempt, conflicting_refund_id and reconciliation. A refund that M-PESA confirmed after other refunds used the payment also holds review (reason, refund_amount, refundable_amount, flagged_at_ms). Holds no payer name, phone number or raw Result body; GET /provider_callbacks/{id} returns the redacted body.",
		},
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		reporting: { $ref: "#/components/schemas/ReportingValue", nullable: true },
	},
};

export const createRefund = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/refunds",
		{
			method: "POST",
			operationId: "createRefund",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: refundCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as RefundCreateRequest },
				openapi: openapi({
					summary: "Create a refund",
					tags: ["Refunds"],
					description:
						"Create a refund for a succeeded payment intent. Requires an " +
						"Idempotency-Key header. The refund starts in PENDING status and " +
						"must be processed via POST /refunds/:id/process to trigger the " +
						"mobile money reversal. M-PESA reverses whole shillings only, so " +
						"a partial amount must be a multiple of 100 unless it is the full " +
						"remaining refundable balance. A refund of a credited paybill " +
						"receipt's payment intent sets from_balance and debits the " +
						"customer balance when created; a balance below the amount " +
						"returns 409 CUSTOMER_BALANCE_INSUFFICIENT. A failed refund with " +
						"from_balance keeps the debit until it is retried or canceled; a " +
						"canceled one returns its amount to the balance. The " +
						"EXTERNAL_REVERSAL reason is reserved for external reversals.",
					parameters: [idempotencyKeyParameter(true)],
					responses: {
						"201": {
							description: "Refund created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, the payment intent has not succeeded, or a partial M-PESA amount is not in whole shillings",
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
											"REFUND_AMOUNT_OFF_STEP",
											"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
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
								"A refund is already in flight, M-PESA has not yet confirmed that an earlier refund's reversal failed, the amount exceeds the refundable balance, an M-PESA payment is refunded with no initiator and security credential configured, the last M-PESA account balance that Senly read is lower than the refund amount, the customer balance does not cover a balance-funded refund, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"CUSTOMER_BALANCE_INSUFFICIENT",
											"IDEMPOTENCY_IN_PROGRESS",
											"IDEMPOTENCY_OWNERSHIP_LOST",
											"IDEMPOTENCY_RECORD_EXPIRED",
											"REFUND_ALREADY_IN_FLIGHT",
											"REFUND_AMOUNT_EXCEEDS_PAYMENT",
											"PAYMENT_CAPABILITY_UNSUPPORTED",
											"REFUND_PROVIDER_BALANCE_INSUFFICIENT",
										],
										{
											context: {
												type: "object",
												properties: {
													balance: {
														type: "integer",
														description:
															"The credit the customer holds, in minor units",
													},
													refundable_amount: {
														type: "integer",
														description:
															"The amount left to refund on the payment intent, in minor units",
													},
													account: {
														type: "string",
														description:
															"The M-PESA account that the refund debits",
													},
													available_amount: {
														type: "integer",
														description:
															"The available balance of that account at the last read, in minor units",
													},
													balance_read_at: {
														type: "string",
														description:
															"The time of the last Account Balance read, as an ISO 8601 timestamp",
													},
												},
											},
										},
									),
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
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { payment_intent_id, amount, reason, description, metadata } =
				ctx.body;
			let acquiredIdempotencyRecordId: string | null = null;
			let acquiredIdempotencyLockToken: number | null = null;
			let idempotencyKey = "";

			try {
				idempotencyKey = readIdempotencyKey(ctx) ?? "";
				const idempotencyScope = `refund.create:${payment_intent_id}`;
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const requestHashes = idempotencyRequestHashes({
					payment_intent_id,
					amount: amount ?? null,
					reason: reason ?? null,
					description: description ?? null,
					metadata: metadata ?? null,
				});

				const replay = await findIdempotencyReplay(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});
				if (replay) {
					return ctx.json(replayedBody<RefundResponse>(replay.response), {
						status: replay.responseStatus ?? 201,
					});
				}

				const intent =
					await ctx.context.internalAdapter.findPaymentIntentById(
						payment_intent_id,
					);
				if (!intent) {
					throw new ApiError(
						`Payment intent ${payment_intent_id} not found`,
						"PAYMENT_INTENT_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						intent.test_clock_id,
					),
					async () => {
						if (intent.status !== PaymentIntentStatus.SUCCEEDED) {
							throw new ApiError(
								`Payment intent ${payment_intent_id} is not SUCCEEDED and cannot be refunded`,
								"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
								400,
							);
						}
						const intentProvider =
							(
								await ctx.context.internalAdapter.findPaymentIntentPayer(
									intent.id,
								)
							)?.provider ?? "DARAJA";
						if (
							intentProvider === "DARAJA" &&
							!intent.test_clock_id &&
							!isDarajaTransactionStatusConfigured()
						) {
							throw new ApiError(
								"Refunds of M-PESA payments need DARAJA_INITIATOR_NAME and a security credential (DARAJA_SECURITY_CREDENTIAL or DARAJA_INITIATOR_PASSWORD); neither is configured",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								409,
							);
						}
						await refuseRefundOfVoidPaidReturned(
							ctx.context.adapter,
							intent,
							intent.invoice_id
								? (
										await ctx.context.internalAdapter.findInvoiceById(
											intent.invoice_id,
										)
									)?.status
								: undefined,
						);
						const unconfirmed = (
							await ctx.context.internalAdapter.findRefundsByPaymentIntent(
								payment_intent_id,
							)
						).find(isReversalFailureUnconfirmed);
						if (unconfirmed) {
							await refuseUnconfirmedReversal(ctx.context, unconfirmed);
						}

						const idempotency = await claimIdempotencyRecord(ctx.context, {
							scope: idempotencyScope,
							key: idempotencyKey,
							...requestHashes,
						});

						if (idempotency.kind === "replay") {
							return ctx.json(
								replayedBody<RefundResponse>(idempotency.response),
								{
									status: idempotency.responseStatus ?? 201,
								},
							);
						}
						acquiredIdempotencyRecordId = idempotency.recordId;
						acquiredIdempotencyLockToken = idempotency.lockToken;

						const fromBalance = isBalanceFundingIntent(intent);
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction: true,
								execute: async () => {
									if (intent.invoice_id) {
										await ctx.context.internalAdapter.lockInvoiceWithOwners(
											intent.invoice_id,
										);
										await refuseRefundOfVoidPaidReturned(
											ctx.context.adapter,
											intent,
											(
												await ctx.context.internalAdapter.findInvoiceById(
													intent.invoice_id,
												)
											)?.status,
										);
									}
									await lockCustomer(ctx.context.adapter, intent.customer_id);
									await ctx.context.internalAdapter.lockPaymentIntent(
										payment_intent_id,
									);
									const unconfirmedUnderLock = (
										await ctx.context.internalAdapter.findRefundsByPaymentIntent(
											payment_intent_id,
										)
									).find(isReversalFailureUnconfirmed);
									if (unconfirmedUnderLock) {
										throw unconfirmedReversalError(unconfirmedUnderLock.id);
									}
									const refundable = await creditableOnPayment(
										ctx.context.internalAdapter,
										ctx.context.adapter,
										intent,
									);
									const requestedAmount = amount ?? refundable;
									if (requestedAmount <= 0 || requestedAmount > refundable) {
										throw new ApiError(
											`Refund amount ${requestedAmount} exceeds the refundable balance ${refundable} for payment intent ${payment_intent_id}`,
											"REFUND_AMOUNT_EXCEEDS_PAYMENT",
											409,
											{ refundable_amount: refundable },
										);
									}
									const step = providerAmountStep(
										ctx.context.paymentRegistry.router(),
										intentProvider,
										intent.currency,
									);
									if (
										intentProvider === "DARAJA" &&
										requestedAmount !== refundable &&
										!isOnAmountStep(requestedAmount, step)
									) {
										throw new ApiError(
											`M-PESA reverses whole shillings only: refund amount ${requestedAmount} must be a multiple of ${step}, or the full refundable balance ${refundable}`,
											"REFUND_AMOUNT_OFF_STEP",
											400,
										);
									}
									if (intentProvider === "DARAJA" && !intent.test_clock_id) {
										const shortfall = await findRefundBalanceShortfall(
											ctx.context.options.redis,
											{
												amount: requestedAmount,
												options: darajaOptions(),
											},
										);
										if (shortfall) {
											throw new ApiError(
												`The M-PESA ${shortfall.account} held ${formatMoney(money(shortfall.available, intent.currency))} when it was last read at ${new Date(shortfall.recorded_at).toISOString()}, which is less than the refund of ${formatMoney(money(requestedAmount, intent.currency))}`,
												"REFUND_PROVIDER_BALANCE_INSUFFICIENT",
												409,
												{
													account: shortfall.account,
													available_amount: shortfall.available,
													balance_read_at: new Date(
														shortfall.recorded_at,
													).toISOString(),
												},
											);
										}
									}
									const refund = await ctx.context.internalAdapter.createRefund(
										{
											payment_intent_id,
											customer_id: intent.customer_id,
											amount: requestedAmount,
											currency: intent.currency,
											reason: reason as RefundReason | undefined,
											provider: intentProvider,
											description,
											idempotency_key: idempotencyKey,
											metadata,
											from_balance: fromBalance,
										},
									);
									const debit = fromBalance
										? await debitBalance(
												ctx.context.internalAdapter,
												ctx.context.adapter,
												{
													customerId: intent.customer_id,
													type: "REFUND",
													amount: requestedAmount,
													currency: refund.currency,
													refundId: refund.id,
													paymentIntentId: intent.id,
												},
												{
													apiVersion: ctx.context.version,
													requestId: ctx.context.requestId,
												},
											)
										: null;
									return { refund, balanceEvent: debit?.event ?? null };
								},
								event: ({ refund }) => ({
									type: EventsEnum.REFUND_CREATED,
									data: { refund },
									object_type: "refund",
									object_id: refund.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.REFUND_CREATED,
										refund.id,
									),
								}),
								afterEvent: async ({ result: { refund }, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "refund",
										object_id: refund.id,
										changes: { after: refund },
										...getRefundAuditContext(ctx, event.api_version),
									});
									await completeIdempotencyRecord(ctx.context, {
										recordId: acquiredIdempotencyRecordId!,
										lockToken: acquiredIdempotencyLockToken!,
										responseBody: refund,
										responseStatus: 201,
									});
								},
							},
						);
						acquiredIdempotencyRecordId = null;
						acquiredIdempotencyLockToken = null;

						await runPostCommitEffects(ctx, {
							event,
							scope: "refund.create",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									event: result.balanceEvent,
								});
								emitEvent(ctx.context, {
									type: "refund.created",
									data: buildEventData({
										domain: "refund",
										action: "created",
										resource: result.refund,
										request: getRefundRequestMeta(
											ctx,
											"/refunds",
											startedAt,
											201,
										),
										related: { paymentIntentId: payment_intent_id },
									}),
								});
							},
						});

						return ctx.json(result.refund, { status: 201 });
					},
				);
			} catch (error) {
				let refusal = error;
				if (violatesConstraint(error, "refunds_in_flight_idx")) {
					refusal = new ApiError(
						`A refund is already in flight for payment intent ${payment_intent_id}`,
						"REFUND_ALREADY_IN_FLIGHT",
						409,
					);
				} else if (violatesConstraint(error, "refunds_idempotency_key_idx")) {
					const existing =
						await ctx.context.internalAdapter.findRefundByIdempotencyKey(
							idempotencyKey,
						);
					const samePaymentIntent =
						existing != null &&
						stripPrefix(existing.payment_intent_id) ===
							stripPrefix(payment_intent_id);
					const sameAmount =
						samePaymentIntent &&
						(amount === undefined || existing.amount === amount);
					const sameRequest =
						sameAmount && existing.reason === (reason ?? RefundReason.OTHER);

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
						return ctx.json(
							withServedPaymentError(ctx.context.paymentRegistry, existing),
							{ status: 201 },
						);
					}
					refusal = new IdempotencyKeyReuseError(
						`refund.create:${payment_intent_id}`,
					);
				}

				if (acquiredIdempotencyRecordId) {
					throw await settleIdempotencyFailure(ctx.context, {
						recordId: acquiredIdempotencyRecordId,
						lockToken: acquiredIdempotencyLockToken!,
						error: refusal,
						requestId: ctx.context.requestId,
					});
				}
				throw refusal;
			}
		},
	);

export const processRefund = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/refunds/:id/process",
		{
			method: "POST",
			operationId: "processRefund",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: refundRetrieveRequestSchema,
			body: refundProcessRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Process a refund",
					tags: ["Refunds"],
					description:
						"Process a PENDING refund (or retry a FAILED one). Transitions the " +
						"refund to PROCESSING and enqueues the provider reversal. A FAILED " +
						"refund whose reversal request reached M-PESA is refused with 409 " +
						"REFUND_REVERSAL_UNCONFIRMED until M-PESA Transaction Status confirms " +
						"the reversal failed; the refusal queues that status check. A FAILED " +
						"refund with from_balance is retried with its balance debit still held.",
					responses: {
						"200": {
							description: "Refund processing started",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": {
							description:
								"Invalid request, the refund status does not allow processing, or its provider is inactive on this server",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"REFUND_ALREADY_CANCELED",
											"REFUND_ALREADY_FAILED",
											"REFUND_ALREADY_SUCCEEDED",
											"REFUND_NOT_FAILED",
											"PAYMENT_METHOD_INACTIVE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Refund not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"REFUND_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The refund changed status, another refund on the payment intent is in flight, or the amount exceeds the refundable balance",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"REFUND_ALREADY_IN_FLIGHT",
										"REFUND_ALREADY_PROCESSING",
										"REFUND_AMOUNT_EXCEEDS_PAYMENT",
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

			const existing = await ctx.context.internalAdapter.findRefundById(id);
			if (!existing) {
				throw new ApiError(`Refund ${id} not found`, "REFUND_NOT_FOUND", 404);
			}

			const previousStatus = existing.status;
			const processingAttempt = nextProcessingAttempt(existing);
			const event =
				existing.status === RefundStatus.FAILED
					? ({ type: "RETRY" } as const)
					: ({ type: "PROCESS" } as const);
			transitionRefund(existing.status as RefundStatus, event);
			ctx.context.paymentRegistry.assertActive(
				existing.provider,
				"operator",
				existing.test_clock_id,
			);
			if (isReversalFailureUnconfirmed(existing)) {
				await refuseUnconfirmedReversal(ctx.context, existing);
			}
			const retiring = currentReversalRequest(existing);
			if (retiring) {
				try {
					await recordRetiredReversalRequest(
						ctx.context.options.redis,
						existing.id,
						retiring,
					);
				} catch (cause) {
					throw new ApiError(
						`Refund ${id} cannot be retried while its earlier reversal request cannot be recorded`,
						"SERVICE_UNAVAILABLE",
						503,
						{ cause: cause instanceof Error ? cause.message : String(cause) },
					);
				}
			}

			const { result, event: stateEvent } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					requireTransaction: true,
					execute: async () => {
						const refundedIntent =
							await ctx.context.internalAdapter.findPaymentIntentById(
								existing.payment_intent_id,
							);
						if (refundedIntent?.invoice_id) {
							await ctx.context.internalAdapter.lockInvoiceWithOwners(
								refundedIntent.invoice_id,
							);
							await refuseRefundOfVoidPaidReturned(
								ctx.context.adapter,
								refundedIntent,
								(
									await ctx.context.internalAdapter.findInvoiceById(
										refundedIntent.invoice_id,
									)
								)?.status,
							);
						}
						await ctx.context.internalAdapter.lockPaymentIntent(
							existing.payment_intent_id,
						);
						const locked = await ctx.context.internalAdapter.lockRefund(id);
						if (locked && isReversalFailureUnconfirmed(locked)) {
							throw unconfirmedReversalError(id);
						}
						const transitioned =
							await ctx.context.internalAdapter.updateRefundStatusIfCurrent(
								id,
								[previousStatus as RefundStatus],
								{
									status: RefundStatus.PROCESSING,
									send_status: ProviderRequestStatus.NOT_SENT,
									sent_at: null,
									last_error: null,
									provider_reference: null,
									provider_metadata: newAttemptMetadata(
										existing,
										processingAttempt,
									),
								},
							);
						if (!transitioned) {
							const current =
								await ctx.context.internalAdapter.findRefundById(id);
							if (current) {
								transitionRefund(current.status as RefundStatus, event);
							}
							throw new ApiError(
								`Refund ${id} can no longer be processed`,
								"REFUND_ALREADY_PROCESSING",
								409,
							);
						}
						const intent =
							await ctx.context.internalAdapter.findPaymentIntentById(
								transitioned.payment_intent_id,
							);
						const refundable = intent
							? await creditableOnPayment(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									intent,
									transitioned.id,
								)
							: 0;
						if (transitioned.amount > refundable) {
							throw new ApiError(
								`Refund ${id} amount ${transitioned.amount} exceeds the refundable balance ${refundable} for payment intent ${transitioned.payment_intent_id}`,
								"REFUND_AMOUNT_EXCEEDS_PAYMENT",
								409,
								{ refundable_amount: refundable },
							);
						}
						return transitioned;
					},
					event: (refund) => ({
						type: EventsEnum.REFUND_PROCESSING,
						data: {
							refund,
							previous_attributes: { status: previousStatus },
						},
						object_type: "refund",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_PROCESSING,
							`${id}:${previousStatus}`,
						),
					}),
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "refund",
							object_id: id,
							changes: {
								before: { status: previousStatus },
								after: { status: RefundStatus.PROCESSING },
							},
							...getRefundAuditContext(ctx, event.api_version),
						});
					},
				},
			).catch((error: unknown) => {
				if (violatesConstraint(error, "refunds_in_flight_idx")) {
					throw new ApiError(
						`A refund is already in flight for payment intent ${existing.payment_intent_id}`,
						"REFUND_ALREADY_IN_FLIGHT",
						409,
					);
				}
				throw error;
			});

			try {
				await enqueueRefundSendJob(requireRefundQueues(ctx), {
					refund_id: result.id,
				});
			} catch (error) {
				const failed = await failUnsentRefund(
					ctx.context.paymentRegistry,
					ctx.context.adapter,
					ctx.context.internalAdapter,
					result.id,
					{
						provider_reference: existing.provider_reference ?? null,
						provider_metadata: previousAttemptMetadata(
							existing,
							processingAttempt,
						),
						apiVersion: ctx.context.version,
						requestId: ctx.context.requestId,
					},
				);
				await runPostCommitEffects(ctx, {
					event: failed.event,
					scope: "refund.failed",
				});
				throw error;
			}

			await runPostCommitEffects(ctx, {
				event: stateEvent,
				scope: "refund.processing",
				task: async () => {
					emitEvent(ctx.context, {
						type: "refund.processing",
						data: buildEventData({
							domain: "refund",
							action: "processing",
							resource: result,
							request: getRefundRequestMeta(
								ctx,
								"/refunds/:id/process",
								startedAt,
								200,
							),
							details: { previousStatus },
						}),
					});
				},
			});

			return ctx.json(
				withServedPaymentError(ctx.context.paymentRegistry, result),
				{ status: 200 },
			);
		},
	);

export const cancelRefund = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/refunds/:id/cancel",
		{
			method: "POST",
			operationId: "cancelRefund",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: refundRetrieveRequestSchema,
			body: refundCancelRequestSchema,
			metadata: {
				$Infer: { body: {} as RefundCancelRequest },
				openapi: openapi({
					summary: "Cancel a refund",
					tags: ["Refunds"],
					description:
						"Cancel a refund. Only PENDING or FAILED refunds, and PROCESSING refunds whose reversal another refund claims (provider_metadata.conflicting_refund_id set), can be canceled. A FAILED refund whose reversal request reached M-PESA is refused with 409 REFUND_REVERSAL_UNCONFIRMED until M-PESA Transaction Status confirms the reversal failed; the refusal queues that status check.",
					responses: {
						"200": {
							description: "Refund canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": {
							description:
								"Invalid request, or the refund already succeeded or was canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"REFUND_ALREADY_CANCELED",
											"REFUND_ALREADY_SUCCEEDED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Refund not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"REFUND_NOT_FOUND",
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
										"REFUND_ALREADY_PROCESSING",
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
			const { cancellation_reason } = ctx.body;

			const existing = await ctx.context.internalAdapter.findRefundById(id);
			if (!existing) {
				throw new ApiError(`Refund ${id} not found`, "REFUND_NOT_FOUND", 404);
			}
			const creditNote = await findCreditNoteByRefund(
				ctx.context.adapter,
				existing.id,
			);
			if (creditNote?.status === CreditNoteStatus.ISSUED) {
				throw new ApiError(
					`Refund ${id} pays out credit note ${creditNote.number} and cannot be canceled; process it again instead.`,
					"REFUND_LINKED_TO_CREDIT_NOTE",
					409,
					{ credit_note_id: creditNote.id },
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					existing.test_clock_id,
				),
				async () => {
					const previousStatus = existing.status;
					transitionRefund(existing.status as RefundStatus, {
						type: "CANCEL",
						reversalClaimedByAnotherRefund:
							isReversalClaimedByAnotherRefund(existing),
					});
					if (isReversalFailureUnconfirmed(existing)) {
						await refuseUnconfirmedReversal(ctx.context, existing);
					}

					let returnedBalanceEvent: EventResponse | null = null;
					const { result, event } = await atomicStateChange(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							requireTransaction: true,
							execute: async () => {
								await lockCustomer(ctx.context.adapter, existing.customer_id);
								await ctx.context.internalAdapter.lockPaymentIntent(
									existing.payment_intent_id,
								);
								const current =
									await ctx.context.internalAdapter.lockRefund(id);
								if (current && isReversalFailureUnconfirmed(current)) {
									throw unconfirmedReversalError(id);
								}
								const reversalClaimedByAnotherRefund =
									current !== null && isReversalClaimedByAnotherRefund(current);
								const canceled =
									await ctx.context.internalAdapter.updateRefundStatusIfCurrent(
										id,
										reversalClaimedByAnotherRefund
											? CANCELABLE_CLAIMED_REFUND_STATUSES
											: CANCELABLE_REFUND_STATUSES,
										{ status: RefundStatus.CANCELED, canceled_at: now() },
									);
								if (!canceled) {
									if (current) {
										transitionRefund(current.status as RefundStatus, {
											type: "CANCEL",
											reversalClaimedByAnotherRefund,
										});
									}
									throw new ApiError(
										`Refund ${id} can no longer be canceled`,
										"REFUND_ALREADY_PROCESSING",
										409,
									);
								}
								returnedBalanceEvent = await returnRefundBalance(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									canceled,
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
									},
								);
								return {
									refund: canceled,
									flaggedRefunds: await findRefundsFlaggedAgainst(
										ctx.context.internalAdapter,
										canceled,
									),
								};
							},
							event: ({ refund }) => ({
								type: EventsEnum.REFUND_CANCELED,
								data: { refund },
								object_type: "refund",
								object_id: id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.REFUND_CANCELED,
									id,
								),
							}),
							afterEvent: async ({ event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CANCEL,
									actor_type: AuditActor.API,
									object_type: "refund",
									object_id: id,
									changes: {
										before: { status: previousStatus },
										after: {
											status: RefundStatus.CANCELED,
											...(cancellation_reason ? { cancellation_reason } : {}),
										},
									},
									...getRefundAuditContext(ctx, event.api_version),
								});
							},
						},
					);

					await runPostCommitEffects(ctx, {
						event,
						scope: "refund.cancel",
						task: async () => {
							await runCustomerBalanceEffects(ctx.context, {
								event: returnedBalanceEvent,
							});
							emitEvent(ctx.context, {
								type: "refund.canceled",
								data: buildEventData({
									domain: "refund",
									action: "canceled",
									resource: result.refund,
									request: getRefundRequestMeta(
										ctx,
										"/refunds/:id/cancel",
										startedAt,
										200,
									),
									details: {
										previousStatus,
										cancellation_reason: cancellation_reason ?? null,
									},
								}),
							});
						},
					});

					for (const flagged of result.flaggedRefunds) {
						await runPostCommitEffects(ctx, {
							scope: "refund.recheck",
							task: () =>
								requeueStoredReversalResult(
									ctx.context.internalQueues,
									flagged,
									result.refund,
								),
						});
					}

					return ctx.json(
						withServedPaymentError(ctx.context.paymentRegistry, result.refund),
						{ status: 200 },
					);
				},
			);
		},
	);

export const retrieveRefund = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/refunds/:id",
		{
			method: "GET",
			operationId: "retrieveRefund",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: refundRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a refund",
					tags: ["Refunds"],
					description: "Retrieve a refund by its ID.",
					responses: {
						"200": {
							description: "Refund retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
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
							description: "Refund not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"REFUND_NOT_FOUND",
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

			const refund = await ctx.context.internalAdapter.findRefundById(id);
			if (!refund) {
				throw new ApiError(`Refund ${id} not found`, "REFUND_NOT_FOUND", 404);
			}

			emitEvent(ctx.context, {
				type: "refund.retrieved",
				data: buildEventData({
					domain: "refund",
					action: "retrieved",
					resource: refund,
					request: getRefundRequestMeta(ctx, "/refunds/:id", startedAt, 200),
				}),
			});

			return ctx.json(
				withServedPaymentError(ctx.context.paymentRegistry, refund),
				{ status: 200 },
			);
		},
	);

export const listRefunds = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/refunds",
		{
			method: "GET",
			operationId: "listRefunds",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: refundListRequestSchema,
			metadata: {
				$Infer: { query: {} as RefundListRequest },
				openapi: openapi({
					summary: "List refunds",
					tags: ["Refunds"],
					description:
						"List refunds, optionally filtered by payment intent, customer, status, or " +
						"creation time with created[gt], created[gte], created[lt] and created[lte] " +
						"in unix seconds. Cursor-paginated, newest first.",
					responses: {
						"200": {
							description: "Refunds retrieved",
							headers: { ...commonHeaders },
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
			const {
				payment_intent_id,
				customer_id,
				status,
				"created[gt]": createdGt,
				"created[gte]": createdGte,
				"created[lt]": createdLt,
				"created[lte]": createdLte,
				limit,
				starting_after,
				ending_before,
			} = ctx.query;
			const toDate = (seconds: number | undefined) =>
				seconds === undefined ? undefined : new Date(seconds * 1000);

			const result = await ctx.context.internalAdapter.listRefunds(
				limit,
				starting_after,
				ending_before,
				{
					payment_intent_id,
					customer_id,
					status: status as RefundStatus | undefined,
					created_gt: toDate(createdGt),
					created_gte: toDate(createdGte),
					created_lt: toDate(createdLt),
					created_lte: toDate(createdLte),
				},
			);

			emitEvent(ctx.context, {
				type: "refund.listed",
				data: buildEventData({
					domain: "refund",
					action: "listed",
					request: getRefundRequestMeta(ctx, "/refunds", startedAt, 200),
					details: {
						filters: {
							payment_intent_id: payment_intent_id ?? null,
							customer_id: customer_id ?? null,
							status: status ?? null,
							created_gt: createdGt ?? null,
							created_gte: createdGte ?? null,
							created_lt: createdLt ?? null,
							created_lte: createdLte ?? null,
							limit,
						},
						count: result.data.length,
						has_more: result.has_more,
					},
				}),
			});

			return ctx.json(
				{
					...result,
					data: result.data.map((refund) =>
						withServedPaymentError(ctx.context.paymentRegistry, refund),
					),
				},
				{ status: 200 },
			);
		},
	);
