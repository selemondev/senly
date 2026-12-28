import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
} from "@senly/errors";
import {
	ProviderRequestStatus,
	transitionRefundTransfer,
} from "@senly/machines";
import {
	refundLifecycle,
	transitionRefund,
} from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	CreditNoteStatus,
	EventsEnum,
	InvoiceStatus,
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
	errorResponseOpenApi,
	lastErrorOpenApi,
	transactionalInternalErrorResponse,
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
import { ClockPrompt } from "@/core/payments/clock-prompt";
import {
	configuredRefundSource,
	processConfiguredRefund,
} from "@/core/payments/configured-refund";
import { providerAmountStep } from "@/core/payments/money-scale";
import {
	operatorApprovalReasons,
	operatorWriterOf,
	requestOperatorApproval,
	reversalAssetAmount,
	withdrawRefundTransferApprovals,
} from "@/core/payments/operator-controls";
import { withServedPaymentError } from "@/core/payments/provider-errors";
import {
	maskRefundAddress,
	recordedRefundRequest,
	refundModeOf,
} from "@/core/payments/recorded-refund";
import { returnRefundBalance } from "@/core/payments/refund-balance";
import {
	checkRefundDestination,
	screenRefundDestination,
} from "@/core/payments/refund-destination";
import {
	failUnsentRefund,
	findRefundsFlaggedAgainst,
	isReversalClaimedByAnotherRefund,
	isReversalFailureUnconfirmed,
	newAttemptMetadata,
	nextProcessingAttempt,
	refundProcessingAttempt,
	previousAttemptMetadata,
	requeueStoredReversalResult,
} from "@/core/payments/refund-reversal-claim";
import {
	checkRecordedRefundTransfer,
	recordedRefundRecheckMs,
} from "@/core/payments/refund-transfer-check";
import {
	currentReversalRequest,
	recordRetiredReversalRequest,
} from "@/core/payments/reversal-requests";
import { refuseRefundOfKeptX402Payment } from "@/core/payments/x402/keep";
import {
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
	scheduleRefundCheckJob,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	RefundCancelRequest,
	RefundCreateRequest,
	RefundListRequest,
	RefundProcessRequest,
	RefundResponse,
} from "@/core/schemas";
import {
	refundCancelRequestSchema,
	publishedCurrencySchema,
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

type RefundAuditContext = {
	api_version: string;
	ip_address: string | undefined;
	user_agent: string | undefined;
	metadata?: { request_id: string };
};

const getRefundAuditContext = (
	ctx: RefundRouteContext,
	apiVersion: string,
): RefundAuditContext => {
	const context: RefundAuditContext = {
		api_version: apiVersion,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	};
	if (ctx.context.requestId) {
		context.metadata = { request_id: ctx.context.requestId };
	}
	return context;
};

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
		`Refund ${refundId} failed after the provider received the reversal request. The provider has not confirmed that the reversal failed.`,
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
		currency: { type: "string", enum: publishedCurrencySchema.options },
		provider: { type: "string", minLength: 1 },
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
				"TRANSFER_MISSING",
			],
			description:
				"EXTERNAL_REVERSAL marks a provider reversal recorded through POST /payment_intents/:id/external_reversals. TRANSFER_MISSING marks a chain payment whose settled transfer the recheck found missing, recorded through the same route",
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
				"Provider references and reversal details vary by provider. The metadata can include processing_attempt, conflicting_refund_id, reconciliation and provider_callback_id. If the provider confirms a refund after other refunds used the balance, review includes reason, refund_amount, refundable_amount and flagged_at_ms. GET /provider_callbacks/{id} returns the redacted callback body.",
		},
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		transfer_status: {
			type: "string",
			nullable: true,
			enum: [
				"awaiting_approval",
				"awaiting_transfer",
				"checking",
				"verified",
				"rejected",
				"missing",
			],
			description:
				"Where a recorded refund's merchant transfer stands; null for refunds the provider sends",
		},
		network: {
			type: "string",
			nullable: true,
			description: "The network of the attached transfer",
		},
		provider_receipt: {
			type: "string",
			nullable: true,
			description: "The transaction reference of the attached transfer",
		},
		destination: {
			type: "string",
			nullable: true,
			description: "The masked address the merchant sends the refund to",
		},
		destination_override: { type: "boolean" },
		source_override: { type: "boolean" },
		sent_from: {
			type: "string",
			nullable: true,
			description: "The masked address the verified transfer came from",
		},
		review_required_at: { type: "integer", nullable: true },
		review_reason: { type: "string", nullable: true },
		screening_result: {
			type: "string",
			nullable: true,
			enum: ["clear", "review", "unavailable"],
			description:
				"The screenTransfer verdict on the destination: clear, review, or unavailable when the hook threw or did not answer within 5 seconds; null when no screenTransfer hook is configured or the provider sends the refund",
		},
		screened_at: {
			type: "integer",
			nullable: true,
			description: "When the destination was screened, as a Unix timestamp",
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as RefundCreateRequest },
				openapi: openapi({
					summary: "Create a refund",
					tags: ["Refunds"],
					description:
						"Create a refund for a succeeded payment intent. Requires an " +
						"Idempotency-Key header. The refund starts in PENDING status and " +
						"must be processed via POST /refunds/:id/process to trigger the " +
						"refund through the original provider. A partial refund must follow " +
						"the provider's rules for payment increments. A refund of a credited " +
						"receipt's payment intent sets from_balance and debits the " +
						"customer balance when created; a balance below the amount " +
						"returns 409 CUSTOMER_BALANCE_INSUFFICIENT. A failed refund with " +
						"from_balance keeps the debit until it is retried or canceled; a " +
						"canceled one returns its amount to the balance. The " +
						"EXTERNAL_REVERSAL reason is reserved for external reversals. " +
						"On a network whose refunds are recorded, such as a stablecoin " +
						"network, the merchant sends the refund: actor, reason and " +
						"destination are required, and the refund starts with " +
						"transfer_status awaiting_transfer. A destination other than " +
						"the address that paid needs destination_override. A malformed " +
						"address, an address without a valid checksum, the zero address, " +
						"a token contract, the server's receiving account, or an address " +
						"that differs from the payer's but shares the first 4 and last 4 " +
						"characters after the network's prefix is refused. When " +
						"screenTransfer is configured it screens the destination; a review " +
						"verdict, a throw or no answer within 5 seconds holds the refund. " +
						"A refund at or above the asset's high_value_from, with " +
						"destination_override, or held by screening answers 202 with " +
						"transfer_status awaiting_approval and a pending refund.transfer " +
						"operator approval; it holds the refundable amount and the " +
						"in-flight slot while it waits.",
					parameters: [idempotencyKeyParameter(true)],
					responses: {
						"201": {
							description: "Refund created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"202": {
							description:
								"Recorded refund created and waiting for operator approval",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request or Idempotency-Key, the payment intent has not succeeded, the refund amount falls outside the provider's allowed increments, a recorded refund has no valid actor, reason or destination, the destination is refused, or a destination other than the paying address has no destination_override",
							[
								"IDEMPOTENCY_KEY_REQUIRED",
								"IDEMPOTENCY_KEY_TOO_LONG",
								"OPERATOR_ACTOR_INVALID",
								"REFUND_AMOUNT_OFF_STEP",
								"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
								"REFUND_DESTINATION_REFUSED",
								"REFUND_DESTINATION_OVERRIDE_REQUIRED",
							],
							{
								context: {
									type: "object",
									properties: {
										reason: {
											type: "string",
											enum: [
												"invalid",
												"checksum",
												"zero_address",
												"token_contract",
												"receiving_account",
												"look_alike",
											],
											description:
												"Why REFUND_DESTINATION_REFUSED refused the destination",
										},
									},
								},
							},
						),
						"404": errorResponseOpenApi(404, "Payment intent not found", [
							"PAYMENT_INTENT_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"A refund is already in flight, the provider has not yet confirmed that an earlier refund's reversal failed, the amount exceeds the refundable balance, the original provider account cannot issue the refund, the last known provider account balance is lower than the refund amount, the customer balance does not cover a balance-funded refund, the payment intent pays for a kept x402 payment, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							[
								"CUSTOMER_BALANCE_INSUFFICIENT",
								"IDEMPOTENCY_IN_PROGRESS",
								"IDEMPOTENCY_OWNERSHIP_LOST",
								"IDEMPOTENCY_RECORD_EXPIRED",
								"REFUND_ALREADY_IN_FLIGHT",
								"REFUND_AMOUNT_EXCEEDS_PAYMENT",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								"REFUND_PROVIDER_BALANCE_INSUFFICIENT",
								"REFUND_X402_PAYMENT_KEPT",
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
												"The provider account that the refund debits",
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
						"422": errorResponseOpenApi(
							422,
							"Idempotency key reused with a different request",
							["IDEMPOTENCY_KEY_REUSE"],
						),
						"500": transactionalInternalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const {
				payment_intent_id,
				amount,
				reason,
				description,
				metadata,
				actor,
				destination,
				destination_override,
			} = ctx.body;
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
					actor: actor ?? null,
					destination: destination ?? null,
					destination_override: destination_override ?? false,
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
						const registry = ctx.context.paymentRegistry;
						const intentProvider = (
							await ctx.context.internalAdapter.findPaymentIntentPayer(
								intent.id,
							)
						)?.provider;
						if (!intentProvider)
							throw new ApiError(
								"The original payment provider is unknown.",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								409,
							);
						const clock = intent.test_clock_id ?? null;
						const simulated =
							clock &&
							registry.has(intentProvider, clock) &&
							registry.adapter(intentProvider, clock) instanceof ClockPrompt;
						const configured =
							simulated ||
							registry.configured?.sources.some(
								(s) => s.registration === intentProvider,
							)
								? await configuredRefundSource(ctx.context, intent)
								: null;
						const recorded =
							!configured &&
							refundModeOf(registry, intentProvider, clock) === "recorded"
								? recordedRefundRequest(ctx.body)
								: null;
						const policy = configured
							? undefined
							: registry.refundPolicy(intentProvider, clock);
						if (
							!configured &&
							!recorded &&
							!policy &&
							registry.has(intentProvider, clock) &&
							!registry.adapter(intentProvider, clock).refund
						) {
							throw new ApiError(
								"The payment provider does not support refunds.",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								409,
							);
						}
						if (
							configured &&
							(ctx.body.destination !== undefined ||
								ctx.body.destination_override ||
								isBalanceFundingIntent(intent))
						)
							throw new ApiError(
								"Refund this payment to its original payment method.",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								409,
							);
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
						const target =
							recorded === null
								? null
								: await checkRefundDestination(ctx.context, {
										intent,
										destination: recorded.destination,
										destinationOverride: recorded.destinationOverride,
									});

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

						const screening =
							target === null
								? null
								: await screenRefundDestination(
										ctx.context.options.screenTransfer,
										{
											network: target.network,
											assetId: target.assetId,
											address: target.address,
											paymentIntentId: intent.id,
										},
									);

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
									await refuseRefundOfKeptX402Payment(
										ctx.context.internalAdapter,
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
									if (configured) {
										const current =
											await ctx.context.internalAdapter.findPaymentIntentById(
												intent.id,
											);
										if (
											!current ||
											current.latest_attempt?.id !==
												intent.latest_attempt?.id ||
											current.status !== PaymentIntentStatus.SUCCEEDED ||
											current.customer_id !== intent.customer_id ||
											current.currency !== intent.currency ||
											current.amount_received !== intent.amount_received
										)
											throw new ApiError(
												"The payment changed before the refund.",
												"PAYMENT_CAPABILITY_UNSUPPORTED",
												409,
											);
									}
									await policy?.({
										redis: ctx.context.options.redis,
										requestedAmount,
										currency: intent.currency,
										refundable,
										step: providerAmountStep(
											registry.router(),
											intentProvider,
											intent.currency,
										),
										testClock: !!clock,
									});
									const prepared = await configured?.prepare(requestedAmount);
									const approvalReasons =
										recorded === null
											? []
											: operatorApprovalReasons({
													destinationOverride: recorded.destinationOverride,
													screening: screening?.result ?? null,
													...(await reversalAssetAmount(
														ctx.context.internalAdapter,
														ctx.context.paymentRegistry,
														intent,
														requestedAmount,
													)),
												});
									const refund = await ctx.context.internalAdapter.createRefund(
										{
											payment_intent_id,
											customer_id: intent.customer_id,
											amount: requestedAmount,
											currency: intent.currency,
											// SAFETY: refundCreateRequestSchema validates reason against RefundReason values.
											reason: reason as RefundReason | undefined,
											provider: intentProvider,
											...prepared,
											description,
											idempotency_key: idempotencyKey,
											metadata,
											from_balance: fromBalance,
											recorded:
												recorded === null
													? undefined
													: {
															destination: maskRefundAddress(
																recorded.destination,
															),
															payer_identifier: recorded.destination,
															destination_override:
																recorded.destinationOverride,
															transfer_status:
																approvalReasons.length > 0
																	? "awaiting_approval"
																	: "awaiting_transfer",
															screening_result: screening?.result ?? null,
															screened_at: screening?.screenedAt ?? null,
														},
										},
									);
									const approval =
										recorded !== null && approvalReasons.length > 0
											? await requestOperatorApproval(
													ctx.context.internalAdapter,
													ctx.context.adapter,
													{
														request: {
															action: "refund.transfer",
															payload: {
																amount: refund.amount,
																destination: refund.destination ?? "",
																destination_override:
																	refund.destination_override,
															},
														},
														reasons: approvalReasons,
														objectType: "refund",
														objectId: refund.id,
														amount: refund.amount,
														currency: refund.currency,
														actor: recorded.actor,
													},
													operatorWriterOf(ctx),
												)
											: null;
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
									return {
										refund,
										balanceEvent: debit?.event ?? null,
										approvalEvent: approval?.event ?? null,
									};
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
								afterEvent: async ({
									result: { refund, approvalEvent },
									event,
								}) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: recorded ? AuditActor.OPERATOR : AuditActor.API,
										actor_id: recorded?.actor,
										object_type: "refund",
										object_id: refund.id,
										changes: { after: refund },
										...getRefundAuditContext(ctx, event.api_version),
									});
									await completeIdempotencyRecord(ctx.context, {
										recordId: acquiredIdempotencyRecordId!,
										lockToken: acquiredIdempotencyLockToken!,
										responseBody: refund,
										responseStatus: approvalEvent === null ? 201 : 202,
									});
								},
							},
						);
						acquiredIdempotencyRecordId = null;
						acquiredIdempotencyLockToken = null;

						await runPostCommitEffects(ctx, {
							event: result.approvalEvent,
							scope: "refund.transfer.approval_requested",
						});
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

						return ctx.json(result.refund, {
							status: result.approvalEvent === null ? 201 : 202,
						});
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

const attachRecordedRefundTransfer = async (
	ctx: RefundRouteContext,
	existing: RefundResponse,
	body: NonNullable<RefundProcessRequest>,
) => {
	const { internalAdapter, adapter, paymentRegistry } = ctx.context;
	const previousStatus = existing.status;
	const refundEvent =
		previousStatus === RefundStatus.FAILED
			? ({ type: "RETRY" } as const)
			: ({ type: "PROCESS" } as const);
	transitionRefund(previousStatus, refundEvent);
	const transferStatus = transitionRefundTransfer(
		existing.transfer_status ?? "awaiting_transfer",
		{ type: "ATTACH" },
	);
	const transfer = body.external_transfer;
	if (transfer === undefined) {
		throw new ApiError(
			`Refund ${existing.id} is sent by the merchant; attach the transfer that sent it as external_transfer`,
			"REFUND_TRANSFER_REQUIRED",
			400,
			{ param: "external_transfer", location: "body" },
		);
	}
	const owner = paymentRegistry
		.router()
		.byNetwork(transfer.network, { testClock: existing.test_clock_id != null });
	if (!owner || owner.adapter.id !== existing.provider) {
		throw new ApiError(
			`Network ${transfer.network} is not served for ${existing.provider} refunds on this server`,
			"VALIDATION_ERROR",
			400,
			{ param: "external_transfer.network", location: "body" },
		);
	}
	const reference =
		owner.adapter.collect?.normalizeTransaction?.(
			transfer.network,
			transfer.reference,
		) ?? null;
	if (reference === null) {
		throw new ApiError(
			`${transfer.reference} is not a transaction reference on ${transfer.network}`,
			"VALIDATION_ERROR",
			400,
			{ param: "external_transfer.reference", location: "body" },
		);
	}
	return atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const refundedIntent = await internalAdapter.findPaymentIntentById(
				existing.payment_intent_id,
			);
			if (refundedIntent?.invoice_id) {
				await internalAdapter.lockInvoiceWithOwners(refundedIntent.invoice_id);
				await refuseRefundOfVoidPaidReturned(
					adapter,
					refundedIntent,
					(await internalAdapter.findInvoiceById(refundedIntent.invoice_id))
						?.status,
				);
			}
			await internalAdapter.lockPaymentIntent(existing.payment_intent_id);
			await refuseRefundOfKeptX402Payment(
				internalAdapter,
				existing.payment_intent_id,
			);
			const locked = await internalAdapter.lockRefund(existing.id);
			if (!locked) {
				throw new ApiError(
					`Refund ${existing.id} not found`,
					"REFUND_NOT_FOUND",
					404,
				);
			}
			transitionRefund(locked.status, refundEvent);
			transitionRefundTransfer(locked.transfer_status ?? "awaiting_transfer", {
				type: "ATTACH",
			});
			const transitioned = await internalAdapter.updateRefundStatusIfCurrent(
				existing.id,
				[previousStatus],
				{
					status: RefundStatus.PROCESSING,
					transfer_status: transferStatus,
					network: transfer.network,
					provider_receipt: reference,
					source_override: body.source_override === true,
					sent_from: null,
					last_error: null,
					transfer_not_found_since: null,
					transfer_checked_at: null,
					provider_metadata:
						body.transfer_predates_refund === true
							? { transfer_predates_refund: true }
							: {},
				},
			);
			if (!transitioned) {
				throw new ApiError(
					`Refund ${existing.id} can no longer be processed`,
					"REFUND_ALREADY_PROCESSING",
					409,
				);
			}
			const intent = await internalAdapter.findPaymentIntentById(
				transitioned.payment_intent_id,
			);
			const refundable = intent
				? await creditableOnPayment(
						internalAdapter,
						adapter,
						intent,
						transitioned.id,
					)
				: 0;
			if (transitioned.amount > refundable) {
				throw new ApiError(
					`Refund ${existing.id} amount ${transitioned.amount} exceeds the refundable balance ${refundable} for payment intent ${transitioned.payment_intent_id}`,
					"REFUND_AMOUNT_EXCEEDS_PAYMENT",
					409,
					{ refundable_amount: refundable },
				);
			}
			return transitioned;
		},
		event: (refund) => ({
			type: EventsEnum.REFUND_PROCESSING,
			data: { refund, previous_attributes: { status: previousStatus } },
			object_type: "refund",
			object_id: refund.id,
			api_version: ctx.context.version,
			request_id: ctx.context.requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.REFUND_PROCESSING,
				`${refund.id}:${transfer.network}:${reference}`,
			),
		}),
		afterEvent: async ({ result, event }) => {
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.API,
				object_type: "refund",
				object_id: result.id,
				changes: {
					before: {
						status: previousStatus,
						transfer_status: existing.transfer_status,
					},
					after: {
						status: result.status,
						transfer_status: result.transfer_status,
						network: result.network,
						provider_receipt: result.provider_receipt,
					},
				},
				...getRefundAuditContext(ctx, event.api_version),
			});
		},
	}).catch((error) => {
		if (violatesConstraint(error, "refunds_provider_receipt_idx")) {
			throw new ApiError(
				`Transfer ${reference} on ${transfer.network} is already attached to another refund`,
				"PAYMENT_RECEIPT_ALREADY_USED",
				409,
				{ param: "external_transfer.reference", location: "body" },
			);
		}
		if (violatesConstraint(error, "refunds_in_flight_idx")) {
			throw new ApiError(
				`A refund is already in flight for payment intent ${existing.payment_intent_id}`,
				"REFUND_ALREADY_IN_FLIGHT",
				409,
			);
		}
		throw error;
	});
};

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
						"refund to PROCESSING and starts the provider reversal. A FAILED " +
						"refund whose reversal request reached the provider is refused with 409 " +
						"REFUND_REVERSAL_UNCONFIRMED until the provider confirms " +
						"the reversal failed. The refusal starts that status check. A FAILED " +
						"refund with from_balance is retried with its balance debit still held. " +
						"A recorded refund takes external_transfer (network and reference) " +
						"of the transfer the merchant sent, and optional source_override; " +
						"it moves to PROCESSING with transfer_status checking. A recorded " +
						"refund in awaiting_approval is refused with 409 " +
						"REFUND_AWAITING_APPROVAL and nothing is written.",
					responses: {
						"200": {
							description: "Refund processing started",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, the refund status does not allow processing, or its provider is inactive on this server",
							[
								"REFUND_ALREADY_CANCELED",
								"REFUND_ALREADY_FAILED",
								"REFUND_ALREADY_SUCCEEDED",
								"REFUND_NOT_FAILED",
								"PAYMENT_METHOD_INACTIVE",
								"REFUND_TRANSFER_REQUIRED",
							],
						),
						"404": errorResponseOpenApi(404, "Refund not found", [
							"REFUND_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"The original provider account cannot refund the payment, the refund changed status, another refund on the payment intent is in flight, the amount exceeds the refundable balance, the recorded refund waits for approval, the transfer is attached to another refund, or the payment intent pays for a kept x402 payment",
							[
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								"REFUND_ALREADY_IN_FLIGHT",
								"REFUND_ALREADY_PROCESSING",
								"REFUND_AMOUNT_EXCEEDS_PAYMENT",
								"REFUND_AWAITING_APPROVAL",
								"PAYMENT_RECEIPT_ALREADY_USED",
								"REFUND_X402_PAYMENT_KEPT",
							],
						),
						"500": transactionalInternalErrorResponse,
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
			if (existing.transfer_status !== null) {
				const queues = requireRefundQueues(ctx);
				const attached = await attachRecordedRefundTransfer(
					ctx,
					existing,
					ctx.body ?? {},
				);
				await runPostCommitEffects(ctx, {
					event: attached.event,
					scope: "refund.processing",
					task: async () => {
						emitEvent(ctx.context, {
							type: "refund.processing",
							data: buildEventData({
								domain: "refund",
								action: "processing",
								resource: attached.result,
								request: getRefundRequestMeta(
									ctx,
									"/refunds/:id/process",
									startedAt,
									200,
								),
								details: { previousStatus: existing.status },
							}),
						});
					},
				});
				const refund = await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						attached.result.test_clock_id,
					),
					async () => {
						try {
							await scheduleRefundCheckJob(
								queues,
								{
									refund_id: attached.result.id,
									attempt: 0,
									network: attached.result.network ?? undefined,
								},
								recordedRefundRecheckMs(ctx.context, attached.result, null, 0),
							);
						} catch (error) {
							ctx.context.logger.warn(
								"The refund check could not be queued; the refund status sweep queues it again",
								{
									refundId: attached.result.id,
									error: {
										message:
											error instanceof Error ? error.message : String(error),
									},
								},
							);
						}
						try {
							const checked = await checkRecordedRefundTransfer(
								ctx.context,
								{
									refundId: attached.result.id,
									apiVersion: ctx.context.version,
									requestId: ctx.context.requestId,
								},
								ctx.request?.signal,
							);
							return checked.refund ?? attached.result;
						} catch (error) {
							ctx.context.logger.warn(
								"The transfer check in the process request failed; the queued refund check retries it",
								{
									refundId: attached.result.id,
									error: {
										message:
											error instanceof Error ? error.message : String(error),
									},
								},
							);
							return (
								(await ctx.context.internalAdapter.findRefundById(
									attached.result.id,
								)) ?? attached.result
							);
						}
					},
				);
				return ctx.json(
					withServedPaymentError(ctx.context.paymentRegistry, refund),
					{ status: 200 },
				);
			}

			const previousStatus = existing.status;
			const processingAttempt = nextProcessingAttempt(existing);
			const event =
				existing.status === RefundStatus.FAILED
					? ({ type: "RETRY" } as const)
					: ({ type: "PROCESS" } as const);
			// SAFETY: refunds.status is stored as a RefundStatus enum value.
			transitionRefund(existing.status as RefundStatus, event);
			const queues = requireRefundQueues(ctx);
			const prepared = await processConfiguredRefund(ctx.context, existing);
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
						await refuseRefundOfKeptX402Payment(
							ctx.context.internalAdapter,
							existing.payment_intent_id,
						);
						const locked = await ctx.context.internalAdapter.lockRefund(id);
						if (
							prepared &&
							(!locked ||
								locked.amount !== existing.amount ||
								locked.currency !== existing.currency ||
								locked.provider !== existing.provider ||
								locked.customer_id !== existing.customer_id ||
								locked.payment_intent_id !== existing.payment_intent_id ||
								refundProcessingAttempt(locked) !==
									refundProcessingAttempt(existing))
						)
							throw new ApiError(
								"The approved refund changed.",
								"REFUND_ALREADY_PROCESSING",
								409,
							);
						if (locked && isReversalFailureUnconfirmed(locked)) {
							throw unconfirmedReversalError(id);
						}
						const transitioned =
							await ctx.context.internalAdapter.updateRefundStatusIfCurrent(
								id,
								// SAFETY: previousStatus comes from refunds.status, a RefundStatus enum value.
								[previousStatus as RefundStatus],
								{
									status: RefundStatus.PROCESSING,
									send_status: ProviderRequestStatus.NOT_SENT,
									sent_at: null,
									last_error: null,
									provider_reference: null,
									...(prepared
										? {
												reference: prepared.reference,
												provider_metadata: {
													configured_refund: prepared.configured_refund,
													processing_attempt: processingAttempt,
												},
											}
										: {
												provider_metadata: newAttemptMetadata(
													existing,
													processingAttempt,
												),
											}),
								},
							);
						if (!transitioned) {
							const current =
								await ctx.context.internalAdapter.findRefundById(id);
							if (current) {
								// SAFETY: refunds.status is stored as a RefundStatus enum value.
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
			).catch(
				// STRUCTURAL: Promise rejection reason from catch handler has no domain type.
				(error: unknown) => {
					if (violatesConstraint(error, "refunds_in_flight_idx")) {
						throw new ApiError(
							`A refund is already in flight for payment intent ${existing.payment_intent_id}`,
							"REFUND_ALREADY_IN_FLIGHT",
							409,
						);
					}
					throw error;
				},
			);

			try {
				await enqueueRefundSendJob(queues, {
					refund_id: result.id,
				});
			} catch (error) {
				if (prepared) {
					ctx.context.logger.warn(
						"The refund sweep will queue the pending request.",
					);
				} else {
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as RefundCancelRequest },
				openapi: openapi({
					summary: "Cancel a refund",
					tags: ["Refunds"],
					description:
						"Cancel a refund. Only PENDING or FAILED refunds, and PROCESSING refunds whose reversal another refund claims (provider_metadata.conflicting_refund_id set), can be canceled. A FAILED refund whose reversal request reached the provider is refused with 409 REFUND_REVERSAL_UNCONFIRMED until the provider confirms the reversal failed. The refusal queues that status check.",
					responses: {
						"200": {
							description: "Refund canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: refundResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, or the refund already succeeded or was canceled",
							["REFUND_ALREADY_CANCELED", "REFUND_ALREADY_SUCCEEDED"],
						),
						"404": errorResponseOpenApi(404, "Refund not found", [
							"REFUND_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"Conflicts with the current state",
							["REFUND_ALREADY_PROCESSING"],
						),
						"500": transactionalInternalErrorResponse,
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
					// SAFETY: refunds.status is stored as a RefundStatus enum value.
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
										// SAFETY: refunds.status is stored as a RefundStatus enum value.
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
								const withdrawnApprovals =
									canceled.transfer_status === "awaiting_approval"
										? await withdrawRefundTransferApprovals(
												ctx.context.internalAdapter,
												canceled.id,
												operatorWriterOf(ctx),
											)
										: [];
								return {
									refund: canceled,
									withdrawnApprovals,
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
								type RefundCancelAuditAfter = {
									status: RefundStatus;
									cancellation_reason?: string;
								};
								const afterState: RefundCancelAuditAfter = {
									status: RefundStatus.CANCELED,
								};
								if (cancellation_reason) {
									afterState.cancellation_reason = cancellation_reason;
								}
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CANCEL,
									actor_type: AuditActor.API,
									object_type: "refund",
									object_id: id,
									changes: {
										before: { status: previousStatus },
										after: afterState,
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

					for (const withdrawn of result.withdrawnApprovals) {
						await runPostCommitEffects(ctx, {
							event: withdrawn,
							scope: "refund.transfer.approval_withdrawn",
						});
					}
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
						"404": errorResponseOpenApi(404, "Refund not found", [
							"REFUND_NOT_FOUND",
						]),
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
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
					// SAFETY: refundListRequestSchema validates status against RefundStatus values.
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
