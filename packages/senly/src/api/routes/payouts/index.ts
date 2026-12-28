import { ApiError, IdempotencyKeyReuseError } from "@senly/errors";
import {
	payoutLifecycle,
	transitionPayout,
} from "@senly/machines/payout/payout.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	formatMoney,
	money,
	PayoutStatus,
} from "@senly/shared";
import * as z from "zod";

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
import {
	claimRouteIdempotencyKey,
	findIdempotencyReplayForRoute,
} from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	debitBalance,
	lockCustomer,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import { moneyOptionForCurrency } from "@/core/init/money-options";
import {
	requestProviderBalance,
	latestProviderBalance,
} from "@/core/payments/account-balance";
import { isOnAmountStep } from "@/core/payments/money-scale";
import { withServedPaymentError } from "@/core/payments/provider-errors";
import { authorizePayoutAction } from "@/core/payouts/actor";
import { returnPayoutBalance } from "@/core/payouts/payout-balance";
import {
	payoutRecipient,
	payoutStep,
	preparePayout,
	preflightPayout,
} from "@/core/payouts/provider";
import { enqueuePayoutSendJob } from "@/core/queue/queues/jobs";
import type {
	AccountBalanceRequestBody,
	EventResponse,
	LatestAccountBalanceRequest,
	PayoutCancelRequest,
	PayoutCreateRequest,
	PayoutListRequest,
	PayoutResponse,
} from "@/core/schemas";
import {
	accountBalanceRequestBodySchema,
	latestAccountBalanceRequestSchema,
	payoutCancelRequestSchema,
	payoutCreateRequestSchema,
	payoutListRequestSchema,
	payoutProcessRequestSchema,
	payoutRetrieveRequestSchema,
	publishedCurrencySchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext, ProviderMetadata } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { type JsonValue, jsonValueSchema } from "@/core/utils/metadata";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const CANCELABLE_PAYOUT_STATUSES = payoutLifecycle.sources({ type: "CANCEL" });

const COMMITTED_PAYOUT_STATUSES = [
	PayoutStatus.PENDING,
	PayoutStatus.PROCESSING,
	PayoutStatus.SUCCEEDED,
];

const DAY_MS = 24 * 60 * 60_000;

type PayoutRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

const getPayoutRequestMeta = (
	ctx: PayoutRouteContext,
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

type PayoutAuditContext = {
	api_version: string;
	ip_address: string | undefined;
	user_agent: string | undefined;
	metadata?: { request_id: string };
};

const getPayoutAuditContext = (
	ctx: PayoutRouteContext,
	apiVersion: string,
): PayoutAuditContext => {
	const context: PayoutAuditContext = {
		api_version: apiVersion,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	};
	if (ctx.context.requestId) {
		context.metadata = { request_id: ctx.context.requestId };
	}
	return context;
};

const requirePayoutQueues = (ctx: PayoutRouteContext): InternalQueues => {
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

const toDate = (seconds: number | undefined) =>
	seconds === undefined ? undefined : new Date(seconds * 1000);

const storedMetadataSchema = z.record(z.string(), jsonValueSchema.optional());

const storedMetadata = (
	value: ProviderMetadata,
): Record<string, JsonValue | undefined> => {
	const parsed = storedMetadataSchema.safeParse(value);
	return parsed.success ? { ...parsed.data } : {};
};

const payoutNotFound = (id: string) =>
	new ApiError(`Payout ${id} not found`, "PAYOUT_NOT_FOUND", 404);

const payoutNotFoundResponse = errorResponseOpenApi(404, "Payout not found", [
	"PAYOUT_NOT_FOUND",
]);

const lifecycleRefusalCodes = [
	"PAYOUT_ALREADY_CANCELED",
	"PAYOUT_ALREADY_FAILED",
	"PAYOUT_ALREADY_SUCCEEDED",
];

export const payoutResponseOpenApiSchema = {
	type: "object" as const,
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["payout"] },
		customer_id: { type: "string" },
		amount: {
			type: "integer",
			description: "Amount paid out, in minor units of the payout currency",
		},
		from_balance: {
			type: "boolean",
			description:
				"Whether the payout pays out money the customer holds as balance",
		},
		currency: { type: "string", enum: publishedCurrencySchema.options },
		status: {
			type: "string",
			enum: ["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "CANCELED"],
		},
		provider: { type: "string", minLength: 1 },
		phone_number: {
			type: "string",
			description: "The phone number that receives the money",
		},
		receiver_party_public_name: {
			type: "string",
			nullable: true,
			description: "The recipient name that the provider reports once it pays",
		},
		originator_conversation_id: { type: "string" },
		conversation_id: { type: "string", nullable: true },
		provider_reference: { type: "string", nullable: true },
		fee: {
			type: "integer",
			nullable: true,
			description: "The provider fee booked for the payout, in minor units",
		},
		provider_metadata: {
			type: "object",
			nullable: true,
			description:
				"Provider references and send state. A payout that needs attention holds reconciliation (pending, reason).",
		},
		idempotency_key: { type: "string", nullable: true },
		last_error: lastErrorOpenApi("payout"),
		description: { type: "string", nullable: true },
		reporting: { $ref: "#/components/schemas/ReportingValue", nullable: true },
		metadata: { type: "object" },
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		succeeded_at: { type: "integer", nullable: true },
		failed_at: { type: "integer", nullable: true },
		canceled_at: { type: "integer", nullable: true },
		created_at: { type: "integer" },
		updated_at: { type: "integer", nullable: true },
	},
};

const accountBalanceAppSchema = { type: "string", minLength: 1 };

export const createPayout = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payouts",
		{
			method: "POST",
			operationId: "createPayout",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: payoutCreateRequestSchema,
			metadata: {
				hideFromReference: true,
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as PayoutCreateRequest },
				openapi: openapi({
					summary: "Create a payout",
					tags: ["Payouts"],
					description:
						"Create a pending payout to the customer's phone number. Send an Idempotency-Key header. The currency must identify one payout provider. Set from_balance to reserve funds until the payout succeeds, fails or is canceled. Call POST /payouts/:id/process to send it.",
					parameters: [idempotencyKeyParameter(true)],
					responses: {
						"201": {
							description: "Payout created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: payoutResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, idempotency key, amount or payout recipient",
							[
								"IDEMPOTENCY_KEY_REQUIRED",
								"IDEMPOTENCY_KEY_TOO_LONG",
								"PAYOUT_AMOUNT_ABOVE_LIMIT",
								"PAYOUT_AMOUNT_OFF_STEP",
								"PAYOUT_RECIPIENT_MISSING",
							],
						),
						"404": errorResponseOpenApi(404, "Customer not found", [
							"CUSTOMER_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"The payout would take the payouts of the last 24 hours above the daily limit, the customer balance is below the amount of a from_balance payout, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							[
								"IDEMPOTENCY_IN_PROGRESS",
								"IDEMPOTENCY_OWNERSHIP_LOST",
								"IDEMPOTENCY_RECORD_EXPIRED",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								"PAYOUT_RECIPIENT_CHANGED",
								"PAYOUT_DAILY_LIMIT_EXCEEDED",
								"CUSTOMER_BALANCE_INSUFFICIENT",
							],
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
			const { customer_id, amount, currency, description, metadata } = ctx.body;
			const fromBalance = ctx.body.from_balance ?? false;
			const idempotencyScope = `payout.create:${customer_id}`;
			const customer =
				await ctx.context.internalAdapter.findCustomerById(customer_id);
			if (!customer) {
				throw new ApiError(
					`Customer ${customer_id} not found`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const expectedPhone =
				ctx.body.expected_phone_number === undefined
					? undefined
					: payoutRecipient(
							ctx.context,
							currency,
							ctx.body.expected_phone_number,
							customer.test_clock_id,
						);
			const idempotencyRequest = {
				expected_phone_number: expectedPhone,
				customer_id,
				amount,
				currency,
				from_balance: fromBalance,
				description: description ?? null,
				metadata: metadata ?? null,
			};

			const replay = await findIdempotencyReplayForRoute<PayoutResponse>(ctx, {
				scope: idempotencyScope,
				request: idempotencyRequest,
			});
			if (replay) {
				return ctx.json(replay.body, { status: replay.status ?? 201 });
			}

			const step = payoutStep(ctx.context, currency, customer.test_clock_id);
			if (!isOnAmountStep(amount, step)) {
				throw new ApiError(
					`Payout amount ${amount} must be a multiple of ${step}`,
					"PAYOUT_AMOUNT_OFF_STEP",
					400,
				);
			}
			const maxAmount = moneyOptionForCurrency(
				ctx.context.options.payouts?.maxAmount,
				currency,
			);
			if (maxAmount !== undefined && amount > maxAmount) {
				throw new ApiError(
					`Payout amount ${formatMoney(money(amount, currency))} is above the largest single payout of ${formatMoney(money(maxAmount, currency))}`,
					"PAYOUT_AMOUNT_ABOVE_LIMIT",
					400,
				);
			}

			if (!customer.phone_number) {
				throw new ApiError(
					`Customer ${customer_id} has no phone number to receive the payout`,
					"PAYOUT_RECIPIENT_MISSING",
					400,
				);
			}
			const phoneNumber = payoutRecipient(
				ctx.context,
				currency,
				customer.phone_number,
				customer.test_clock_id,
			);
			if (expectedPhone !== undefined && phoneNumber !== expectedPhone)
				throw new ApiError(
					"The customer phone number changed. Review the payout recipient again.",
					"PAYOUT_RECIPIENT_CHANGED",
					409,
				);

			const target = await preparePayout(
				ctx.context,
				amount,
				currency,
				phoneNumber,
				customer.id,
				fromBalance,
				customer.test_clock_id ?? false,
			);
			await authorizePayoutAction(ctx.context.options, {
				action: "create",
				customerId: customer_id,
				amount: money(amount, currency),
			});

			const idempotency = await claimRouteIdempotencyKey<PayoutResponse>(ctx, {
				scope: idempotencyScope,
				request: idempotencyRequest,
			});
			if (idempotency.replay) {
				return ctx.json(idempotency.replay.body, {
					status: idempotency.replay.status ?? 201,
				});
			}
			const idempotencyKey = ctx.getHeader("idempotency-key")?.trim() ?? "";

			try {
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						customer.test_clock_id ?? null,
					),
					async () => {
						let balanceEvent: EventResponse | null = null;
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction: true,
								execute: async () => {
									const dailyLimit = moneyOptionForCurrency(
										ctx.context.options.payouts?.dailyLimit,
										currency,
									);
									if (dailyLimit !== undefined) {
										await ctx.context.internalAdapter.lockPayoutLimit(currency);
									}
									await lockCustomer(ctx.context.adapter, customer.id);
									if (dailyLimit !== undefined) {
										const committed =
											await ctx.context.internalAdapter.sumPayoutAmountSince(
												new Date(now().getTime() - DAY_MS),
												COMMITTED_PAYOUT_STATUSES,
												currency,
											);
										if (committed + amount > dailyLimit) {
											throw new ApiError(
												`Payouts of the last 24 hours total ${formatMoney(money(committed, currency))}; a payout of ${formatMoney(money(amount, currency))} would exceed the daily limit of ${formatMoney(money(dailyLimit, currency))}`,
												"PAYOUT_DAILY_LIMIT_EXCEEDED",
												409,
												{
													daily_limit: dailyLimit,
													committed_amount: committed,
												},
											);
										}
									}
									const payout = await ctx.context.internalAdapter.createPayout(
										{
											customer_id: customer.id,
											amount,
											currency,
											recipient_identifier: phoneNumber,
											...target,
											description,
											idempotency_key: idempotencyKey,
											metadata,
											from_balance: fromBalance,
										},
									);
									if (fromBalance) {
										const debit = await debitBalance(
											ctx.context.internalAdapter,
											ctx.context.adapter,
											{
												customerId: customer.id,
												type: "PAYOUT",
												amount,
												currency: payout.currency,
												payoutId: payout.id,
											},
											{
												apiVersion: ctx.context.version,
												requestId: ctx.context.requestId,
											},
										);
										balanceEvent = debit.event;
									}
									return payout;
								},
								event: (payout) => ({
									type: EventsEnum.PAYOUT_CREATED,
									data: { payout },
									object_type: "payout",
									object_id: payout.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYOUT_CREATED,
										payout.id,
									),
								}),
								afterEvent: async ({ result: payout, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "payout",
										object_id: payout.id,
										changes: { after: payout },
										...getPayoutAuditContext(ctx, event.api_version),
									});
									await idempotency.complete(payout, 201);
								},
							},
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "payout.create",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									event: balanceEvent,
								});
								emitEvent(ctx.context, {
									type: "payout.created",
									data: buildEventData({
										domain: "payout",
										action: "created",
										resource: result,
										request: getPayoutRequestMeta(
											ctx,
											"/payouts",
											startedAt,
											201,
										),
										related: { customerId: customer_id },
									}),
								});
							},
						});

						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				let refusal = error;
				if (violatesConstraint(error, "payouts_idempotency_key_idx")) {
					const existing =
						await ctx.context.internalAdapter.findPayoutByIdempotencyKey(
							idempotencyKey,
						);
					const sameRequest =
						existing !== null &&
						stripPrefix(existing.customer_id) === stripPrefix(customer_id) &&
						existing.amount === amount &&
						existing.currency === currency &&
						(expectedPhone === undefined ||
							existing.phone_number === expectedPhone) &&
						existing.from_balance === fromBalance &&
						existing.description === (description ?? null);
					if (sameRequest) {
						await idempotency.complete(existing, 201);
						return ctx.json(
							withServedPaymentError(ctx.context.paymentRegistry, existing),
							{ status: 201 },
						);
					}
					refusal = new IdempotencyKeyReuseError(idempotencyScope);
				}
				throw await idempotency.fail(refusal);
			}
		},
	);

export const processPayout = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payouts/:id/process",
		{
			method: "POST",
			operationId: "processPayout",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: payoutRetrieveRequestSchema,
			body: payoutProcessRequestSchema,
			metadata: {
				hideFromReference: true,
				openapi: openapi({
					summary: "Process a payout",
					tags: ["Payouts"],
					description:
						"Queue a pending payout with its original provider and recipient. Create a new payout after a confirmed failure.",
					responses: {
						"200": {
							description: "Payout processing started",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: payoutResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, the payout status does not allow processing, or its provider is inactive on this server",
							[...lifecycleRefusalCodes, "PAYMENT_METHOD_INACTIVE"],
						),
						"404": payoutNotFoundResponse,
						"409": errorResponseOpenApi(
							409,
							"The payout is already processing, the provider is unavailable or its balance is too low",
							[
								"PAYOUT_ALREADY_PROCESSING",
								"PAYMENT_CAPABILITY_UNSUPPORTED",
								"PAYOUT_PROVIDER_BALANCE_INSUFFICIENT",
							],
							{
								context: {
									type: "object",
									properties: {
										account: {
											type: "string",
											description:
												"The provider account that the payout debits",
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
						"500": transactionalInternalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			const existing = await ctx.context.internalAdapter.findPayoutById(id);
			if (!existing) throw payoutNotFound(id);

			// SAFETY: payouts.status is stored as a PayoutStatus enum value.
			transitionPayout(existing.status as PayoutStatus, { type: "PROCESS" });
			await preflightPayout(ctx.context, existing);
			const queues = requirePayoutQueues(ctx);
			await authorizePayoutAction(ctx.context.options, {
				action: "process",
				customerId: existing.customer_id,
				amount: money(existing.amount, existing.currency),
				payoutId: id,
			});

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					requireTransaction: true,
					execute: async () => {
						const locked = await ctx.context.internalAdapter.lockPayout(id);
						if (!locked) throw payoutNotFound(id);
						// SAFETY: payouts.status is stored as a PayoutStatus enum value.
						transitionPayout(locked.status as PayoutStatus, {
							type: "PROCESS",
						});
						const transitioned =
							await ctx.context.internalAdapter.updatePayoutStatusIfCurrent(
								id,
								[PayoutStatus.PENDING],
								{ status: PayoutStatus.PROCESSING, last_error: null },
							);
						if (!transitioned) {
							throw new ApiError(
								`Payout ${id} can no longer be processed`,
								"PAYOUT_ALREADY_PROCESSING",
								409,
							);
						}
						return transitioned;
					},
					event: (payout) => ({
						type: EventsEnum.PAYOUT_PROCESSING,
						data: {
							payout,
							previous_attributes: { status: PayoutStatus.PENDING },
						},
						object_type: "payout",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYOUT_PROCESSING,
							id,
						),
					}),
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "payout",
							object_id: id,
							changes: {
								before: { status: PayoutStatus.PENDING },
								after: { status: PayoutStatus.PROCESSING },
							},
							...getPayoutAuditContext(ctx, event.api_version),
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "payout.processing",
				task: async () => {
					emitEvent(ctx.context, {
						type: "payout.processing",
						data: buildEventData({
							domain: "payout",
							action: "processing",
							resource: result,
							request: getPayoutRequestMeta(
								ctx,
								"/payouts/:id/process",
								startedAt,
								200,
							),
							details: { previousStatus: PayoutStatus.PENDING },
						}),
					});
				},
			});

			await enqueuePayoutSendJob(queues, {
				payout_id: result.id,
			});

			return ctx.json(
				withServedPaymentError(ctx.context.paymentRegistry, result),
				{ status: 200 },
			);
		},
	);

export const cancelPayout = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payouts/:id/cancel",
		{
			method: "POST",
			operationId: "cancelPayout",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: payoutRetrieveRequestSchema,
			body: payoutCancelRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as PayoutCancelRequest },
				openapi: openapi({
					summary: "Cancel a payout",
					tags: ["Payouts"],
					description:
						"Cancel a PENDING or FAILED payout. A PROCESSING payout cannot be canceled. The optional cancellation_reason is stored in provider_metadata. Canceling a PENDING payout with from_balance returns its amount to the customer balance.",
					responses: {
						"200": {
							description: "Payout canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: payoutResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, or the payout already succeeded or was canceled",
							["PAYOUT_ALREADY_CANCELED", "PAYOUT_ALREADY_SUCCEEDED"],
						),
						"404": payoutNotFoundResponse,
						"409": errorResponseOpenApi(409, "The payout is being processed", [
							"PAYOUT_ALREADY_PROCESSING",
						]),
						"500": transactionalInternalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { cancellation_reason } = ctx.body;

			const existing = await ctx.context.internalAdapter.findPayoutById(id);
			if (!existing) throw payoutNotFound(id);
			// SAFETY: payouts.status is stored as a PayoutStatus enum value.
			transitionPayout(existing.status as PayoutStatus, { type: "CANCEL" });

			await authorizePayoutAction(ctx.context.options, {
				action: "cancel",
				customerId: existing.customer_id,
				amount: money(existing.amount, existing.currency),
				payoutId: id,
			});

			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					existing.test_clock_id,
				),
				async () => {
					let returnedBalanceEvent: EventResponse | null = null;
					const { result, event } = await atomicStateChange(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							requireTransaction: true,
							execute: async () => {
								if (existing.from_balance) {
									await lockCustomer(ctx.context.adapter, existing.customer_id);
								}
								const locked = await ctx.context.internalAdapter.lockPayout(id);
								if (!locked) throw payoutNotFound(id);
								// SAFETY: payouts.status is stored as a PayoutStatus enum value.
								transitionPayout(locked.status as PayoutStatus, {
									type: "CANCEL",
								});
								const cancelUpdate: Parameters<
									typeof ctx.context.internalAdapter.updatePayoutStatusIfCurrent
								>[2] = {
									status: PayoutStatus.CANCELED,
									canceled_at: now(),
								};
								if (cancellation_reason) {
									cancelUpdate.provider_metadata = {
										...storedMetadata(locked.provider_metadata),
										cancellation_reason,
									};
								}
								const canceled =
									await ctx.context.internalAdapter.updatePayoutStatusIfCurrent(
										id,
										CANCELABLE_PAYOUT_STATUSES,
										cancelUpdate,
									);
								if (!canceled) {
									throw new ApiError(
										`Payout ${id} can no longer be canceled`,
										"PAYOUT_ALREADY_PROCESSING",
										409,
									);
								}
								returnedBalanceEvent = await returnPayoutBalance(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									canceled,
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
									},
								);
								return { payout: canceled, previousStatus: locked.status };
							},
							event: ({ payout }) => ({
								type: EventsEnum.PAYOUT_CANCELED,
								data: { payout },
								object_type: "payout",
								object_id: id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PAYOUT_CANCELED,
									id,
								),
							}),
							afterEvent: async ({ result: { previousStatus }, event }) => {
								type PayoutCancelAuditAfter = {
									status: PayoutStatus;
									cancellation_reason?: string;
								};
								const afterState: PayoutCancelAuditAfter = {
									status: PayoutStatus.CANCELED,
								};
								if (cancellation_reason) {
									afterState.cancellation_reason = cancellation_reason;
								}
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CANCEL,
									actor_type: AuditActor.API,
									object_type: "payout",
									object_id: id,
									changes: {
										before: { status: previousStatus },
										after: afterState,
									},
									...getPayoutAuditContext(ctx, event.api_version),
								});
							},
						},
					);

					await runPostCommitEffects(ctx, {
						event,
						scope: "payout.cancel",
						task: async () => {
							await runCustomerBalanceEffects(ctx.context, {
								event: returnedBalanceEvent,
							});
							emitEvent(ctx.context, {
								type: "payout.canceled",
								data: buildEventData({
									domain: "payout",
									action: "canceled",
									resource: result.payout,
									request: getPayoutRequestMeta(
										ctx,
										"/payouts/:id/cancel",
										startedAt,
										200,
									),
									details: {
										previousStatus: result.previousStatus,
										cancellation_reason: cancellation_reason ?? null,
									},
								}),
							});
						},
					});

					return ctx.json(
						withServedPaymentError(ctx.context.paymentRegistry, result.payout),
						{ status: 200 },
					);
				},
			);
		},
	);

export const retrievePayout = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payouts/:id",
		{
			method: "GET",
			operationId: "retrievePayout",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: payoutRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a payout",
					tags: ["Payouts"],
					description: "Retrieve a payout by its ID.",
					responses: {
						"200": {
							description: "Payout retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: payoutResponseOpenApiSchema },
							},
						},
						"404": payoutNotFoundResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			const payout = await ctx.context.internalAdapter.findPayoutById(id);
			if (!payout) throw payoutNotFound(id);

			emitEvent(ctx.context, {
				type: "payout.retrieved",
				data: buildEventData({
					domain: "payout",
					action: "retrieved",
					resource: payout,
					request: getPayoutRequestMeta(ctx, "/payouts/:id", startedAt, 200),
				}),
			});

			return ctx.json(
				withServedPaymentError(ctx.context.paymentRegistry, payout),
				{ status: 200 },
			);
		},
	);

export const listPayouts = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payouts",
		{
			method: "GET",
			operationId: "listPayouts",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: payoutListRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as PayoutListRequest },
				openapi: openapi({
					summary: "List payouts",
					tags: ["Payouts"],
					description:
						"List payouts, optionally filtered by customer, status, or creation time with " +
						"created[gt], created[gte], created[lt] and created[lte] in unix seconds. " +
						"Cursor-paginated, newest first.",
					responses: {
						"200": {
							description: "Payouts retrieved",
							headers: { ...commonHeaders },
						},
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const {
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

			const result = await ctx.context.internalAdapter.listPayouts(
				limit,
				starting_after,
				ending_before,
				{
					customer_id,
					// SAFETY: payoutListRequestSchema validates status against PayoutStatus values.
					status: status as PayoutStatus | undefined,
					created_gt: toDate(createdGt),
					created_gte: toDate(createdGte),
					created_lt: toDate(createdLt),
					created_lte: toDate(createdLte),
				},
			);

			emitEvent(ctx.context, {
				type: "payout.listed",
				data: buildEventData({
					domain: "payout",
					action: "listed",
					request: getPayoutRequestMeta(ctx, "/payouts", startedAt, 200),
					details: {
						filters: {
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
					data: result.data.map((payout) =>
						withServedPaymentError(ctx.context.paymentRegistry, payout),
					),
				},
				{ status: 200 },
			);
		},
	);

const accountBalanceAccountsOpenApi = {
	type: "array" as const,
	items: {
		type: "object" as const,
		properties: {
			name: { type: "string", description: "For example Utility Account" },
			currency: { type: "string" },
			available: {
				type: "integer",
				description: "Available balance in minor units",
			},
		},
	},
};

export const requestAccountBalance = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/account_balance",
		{
			method: "POST",
			operationId: "requestAccountBalance",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: accountBalanceRequestBodySchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as AccountBalanceRequestBody },
				openapi: openapi({
					summary: "Request an account balance",
					tags: ["Payouts"],
					description:
						"Set app to the provider registration key. Omit it for a single payout account. Read the reply later with GET /account_balance.",
					responses: {
						"200": {
							description: "Account Balance query sent",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["account_balance_request"],
											},
											app: accountBalanceAppSchema,
											originator_conversation_id: { type: "string" },
											conversation_id: { type: "string" },
											requested_at: { type: "integer" },
										},
									},
								},
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Unknown account or inactive provider",
							["VALIDATION_ERROR", "PAYMENT_METHOD_INACTIVE"],
						),
						"503": errorResponseOpenApi(
							503,
							"The provider did not confirm the request",
							["PAYMENT_NETWORK_UNAVAILABLE"],
						),
						"409": errorResponseOpenApi(
							409,
							"The account is ambiguous or cannot receive balance requests",
							["PAYMENT_CAPABILITY_UNSUPPORTED"],
						),
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(
				await requestProviderBalance(
					ctx.context,
					ctx.body?.app,
					ctx.request?.signal,
				),
				{ status: 200 },
			),
	);

export const retrieveLatestAccountBalance = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/account_balance",
		{
			method: "GET",
			operationId: "retrieveLatestAccountBalance",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: latestAccountBalanceRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as LatestAccountBalanceRequest },
				openapi: openapi({
					summary: "Retrieve the latest account balance",
					tags: ["Payouts"],
					description:
						"Return the latest reported balance for each account and currency. read_at and completed_at are null and accounts is empty when no answer was recorded.",
					responses: {
						"400": errorResponseOpenApi(400, "Unknown balance account", [
							"VALIDATION_ERROR",
						]),
						"409": errorResponseOpenApi(
							409,
							"The account is ambiguous, unavailable or has conflicting reports",
							["PAYMENT_CAPABILITY_UNSUPPORTED", "ACCOUNT_BALANCE_CONFLICT"],
						),
						"200": {
							description: "Last account balance",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["account_balance"] },
											app: accountBalanceAppSchema,
											read_at: {
												type: "integer",
												nullable: true,
												description:
													"When Senly recorded the latest answer, in Unix seconds",
											},
											completed_at: {
												type: "integer",
												nullable: true,
												description:
													"When the provider reported the latest balance, in Unix seconds",
											},
											accounts: accountBalanceAccountsOpenApi,
										},
									},
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await latestProviderBalance(ctx.context, ctx.query.app), {
				status: 200,
			}),
	);
