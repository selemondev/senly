import { isDeepStrictEqual } from "node:util";

import { ApiError, CodedError } from "@senly/errors";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	InvoiceStatus,
	PauseBehavior,
	PaymentIntentStatus,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type {
	SenlyApiEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import {
	generateEventIdempotencyKey,
	subscriptionEndedEventIdempotencyKey,
} from "@/core/api/utils/generate-event-idempotency-key";
import {
	dunningOverrideOpenApi,
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import type { RouteIdempotency } from "@/core/api/utils/route-idempotency";
import {
	claimRouteIdempotencyKey,
	findIdempotencyReplayForRoute,
} from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { syncSubscriptionBenefits } from "@/core/benefits/plan-change";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { now, nowUnix, realClock, runWithClock } from "@/core/context/clock";
import {
	type CustomerBalanceEffectsInput,
	type InvoiceFinalizationBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import {
	assertDiscountAttachable,
	lockAttachableDiscount,
} from "@/core/discounts/attachable";
import { discountResponseAvailability } from "@/core/discounts/availability";
import { requireDiscountAmountsIn } from "@/core/discounts/currency-options";
import {
	refuseDiscountsPastLimit,
	resolveDiscountStacking,
} from "@/core/discounts/stack";
import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { requestedDiscountIds } from "@/core/discounts/stored-stack";
import type { FinalizedInvoice } from "@/core/invoices/finalize-invoice";
import {
	finalizeSubscriptionDraftsInTransaction,
	runFinalizedInvoiceEffects,
} from "@/core/invoices/finalize-invoice";
import { enqueueInvoiceFinalizedEmail } from "@/core/invoices/finalized-email";
import type { VoidedInvoice } from "@/core/invoices/void-invoice";
import {
	runVoidedInvoiceEffects,
	voidSubscriptionInvoicesInTransaction,
} from "@/core/invoices/void-invoice";
import {
	closeLiveAttempts,
	hasPromptSendClaim,
	latestPromptAt,
} from "@/core/payments/attempts/attempt-rounds";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import type { PaymentRoute } from "@/core/payments/payment-method-router";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import {
	priceAvailability,
	refuseUnsellablePrice,
} from "@/core/prices/availability";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import {
	enqueueInvoiceAutoCharge,
	enqueueRefundSendJob,
	scheduleSubscriptionRenewal,
} from "@/core/queue/queues/jobs";
import { handleSubscriptionTrialEnd } from "@/core/queue/workers/worker";
import type {
	DiscountResponse,
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	RefundResponse,
	SubscriptionCancelRequest,
	SubscriptionCreateRequest,
	SubscriptionPauseRequest,
	SubscriptionProrationCredit,
	SubscriptionProrationRefund,
	SubscriptionResponse,
	SubscriptionResumeRequest,
	SubscriptionUpdateRequest,
} from "@/core/schemas";
import {
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
	subscriptionCancelRequestSchema,
	subscriptionCreateRequestSchema,
	subscriptionListRequestSchema,
	subscriptionPauseRequestSchema,
	subscriptionResumeRequestSchema,
	subscriptionRetrieveRequestSchema,
	subscriptionUpdateRequestSchema,
} from "@/core/schemas";
import { assertCollectionMethodAvailable } from "@/core/subscriptions/collection-method";
import { promptOverdueInvoiceOnNewPaymentMethod } from "@/core/subscriptions/dunning";
import { SCHEDULED_CANCEL_SOURCES } from "@/core/subscriptions/lifecycle";
import {
	SUBSCRIPTION_PRORATION_PURPOSE_KEY,
	SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
	SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
} from "@/core/subscriptions/proration";
import {
	requeueHeldCollection,
	resumeSubscriptionInTransaction,
	startRestartedPeriod,
} from "@/core/subscriptions/resume";
import { validateDunningOverride } from "@/core/subscriptions/retry-policy";
import type { RecordedScheduleChange } from "@/core/subscriptions/schedule-events";
import { cancelPendingSubscriptionSchedule } from "@/core/subscriptions/schedule-events";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";
import { subscriptionTrialDays } from "@/core/utils/trial";

import { createPaymentEndpoint } from "../..";
import { scheduleSubscriptionPhases } from "../subscription-schedules";
import {
	markSubscriptionInvoicesUncollectibleInTransaction,
	runUncollectibleInvoiceEffects,
} from "./pause-invoices";

type SubscriptionRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

type SubscriptionApiEventMeta = SenlyApiEventMeta & {
	apiVersion: string;
};

const getSubscriptionRequestMeta = (
	ctx: SubscriptionRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): SenlyRequestEventMeta => {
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

const getSubscriptionApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string;
	} | null,
): SubscriptionApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type,
				objectId: event.object_id,
				apiVersion: event.api_version,
			}
		: null;

const trialSettingsOpenApi = {
	type: "object",
	properties: {
		end_behavior: {
			type: "object",
			properties: {
				missing_payment_method: {
					type: "string",
					enum: ["CANCEL", "CREATE_INVOICE"],
					default: "CREATE_INVOICE",
					description:
						"What happens at trial end when the subscription has no payment method and collection_method is CHARGE_AUTOMATICALLY. CANCEL cancels the subscription; CREATE_INVOICE invoices the first period.",
				},
			},
			required: ["missing_payment_method"],
		},
	},
	required: ["end_behavior"],
} as const;

const MAX_TRIAL_DAYS = 730;

const refuseTrialEndBeyondLimit = (trialEnd: number): void => {
	if (trialEnd <= nowUnix() + MAX_TRIAL_DAYS * 86_400) return;
	const message = `trial_end: must be at most ${MAX_TRIAL_DAYS} days from now, as a Unix timestamp in seconds.`;
	throw new ApiError(message, "VALIDATION_ERROR", 400, {
		param: "trial_end",
		location: "body",
		errors: [{ param: "trial_end", location: "body", message }],
	});
};

// STRUCTURAL: a caught throwable has no type; unrecognised ones are returned for the caller to rethrow.
const mapSubscriptionRouteError = (cause: unknown): unknown => {
	if (cause instanceof CodedError) {
		switch (cause.code) {
			case "PRORATION_CREDIT_NOT_SUPPORTED":
			case "TRIAL_END_IN_PAST":
				return new ApiError(cause.message, cause.code, 400);
			case "SUBSCRIPTION_NOT_TRIALING":
			case "PRORATION_REFUND_NOT_AVAILABLE":
			case "SUBSCRIPTION_CANCELLATION_SCHEDULED":
				return new ApiError(cause.message, cause.code, 409);
			case "SUBSCRIPTION_ALREADY_CANCELED":
				return new ApiError(cause.message, cause.code, 409, {
					status: SubscriptionStatus.CANCELED,
				});
		}
	}

	return cause;
};

const requireSubscriptionApiEvent = (
	event: SubscriptionApiEventMeta | null,
): SubscriptionApiEventMeta => {
	if (!event) {
		throw new Error("Expected subscription API event to exist");
	}

	return event;
};

const getSubscriptionAuditContext = (
	ctx: SubscriptionRouteContext,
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

export const finalizeSubscriptionDrafts = (
	ctx: SubscriptionRouteContext,
	subscriptionId: string,
	prorationPurpose: string | null,
) =>
	finalizeSubscriptionDraftsInTransaction(
		ctx.context.internalAdapter,
		subscriptionId,
		prorationPurpose,
		{
			apiVersion: ctx.context.version,
			requestId: ctx.context.requestId,
			audit: {
				actor_type: AuditActor.API,
				...getSubscriptionAuditContext(ctx, ctx.context.version),
			},
		},
	);

const emitSubscriptionStateChanged = (
	ctx: SubscriptionRouteContext,
	customerId: string,
) =>
	emitCustomerStateChanged(
		{
			internalAdapter: ctx.context.internalAdapter,
			version: ctx.context.version,
			requestId: ctx.context.requestId,
		},
		customerId,
	);

const emitSubscriptionFailure = (
	ctx: SubscriptionRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		subscriptionId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const normalizedError = mapSubscriptionRouteError(options.error);
	const errorMeta = getErrorMeta(normalizedError);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "subscription",
			action: options.type.replace(/^subscription\./, ""),
			outcome: "failed",
			resource: options.subscriptionId ? { id: options.subscriptionId } : null,
			request: getSubscriptionRequestMeta(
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

export const ensureSubscriptionModifiable = (
	subscription: SubscriptionResponse,
) => {
	if (subscription.status === SubscriptionStatus.CANCELED) {
		throw new ApiError(
			"Cannot update a canceled subscription",
			"SUBSCRIPTION_ALREADY_CANCELED",
			409,
			{ status: subscription.status },
		);
	}
	if (
		subscription.status !== SubscriptionStatus.ACTIVE &&
		subscription.status !== SubscriptionStatus.TRIALING &&
		subscription.status !== SubscriptionStatus.PAST_DUE
	) {
		throw new ApiError(
			`Subscription '${subscription.id}' is '${subscription.status}' and cannot be modified`,
			"SUBSCRIPTION_NOT_ACTIVE",
			409,
			{ status: subscription.status },
		);
	}
};

const requireSubscriptionQueues = (
	ctx: SubscriptionRouteContext,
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

const INITIATION_UNSENT_SOURCES = paymentIntentLifecycle.sources({
	type: "INITIATION_UNSENT",
});

const recoverSubscriptionPaymentIntentInitiationFailure = (
	ctx: SubscriptionRouteContext,
	paymentIntentId: string,
) =>
	runWithTransaction(
		ctx.context.adapter,
		async () => {
			await ctx.context.internalAdapter.lockPaymentIntent(paymentIntentId);
			const live =
				await ctx.context.internalAdapter.findPaymentIntentById(
					paymentIntentId,
				);
			if (
				!live ||
				(await hasPromptSendClaim(ctx.context.internalAdapter, live.id))
			) {
				return;
			}
			const livePayer =
				await ctx.context.internalAdapter.findPaymentIntentPayer(live.id);
			const paymentError = paymentErrorForOwner(
				ctx.context.paymentRegistry,
				{
					provider: livePayer?.provider ?? "DARAJA",
					network: live.latest_attempt?.network,
				},
				"payment_initiation_failed",
				realClock.now(),
			);
			const requeued =
				await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntentId,
					INITIATION_UNSENT_SOURCES,
					{
						status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					},
				);
			if (requeued) {
				await closeLiveAttempts(ctx.context, paymentIntentId, "FAIL", {
					last_error: paymentError,
				});
			}
		},
		{ requireTransaction: true },
	);

const recordProrationChargeRefusal = (
	ctx: SubscriptionRouteContext,
	paymentIntent: PaymentIntentResponse,
	cause: unknown,
) =>
	runWithTransaction(
		ctx.context.adapter,
		async () => {
			await ctx.context.internalAdapter.lockPaymentIntent(paymentIntent.id);
			const payer = await ctx.context.internalAdapter.findPaymentIntentPayer(
				paymentIntent.id,
			);
			await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
				paymentIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					last_error: paymentErrorFromCause(
						ctx.context,
						{
							provider: payer?.provider ?? "DARAJA",
							network: paymentIntent.latest_attempt?.network,
						},
						cause,
						realClock.now(),
						"payment_method_inactive",
					),
				},
			);
		},
		{ requireTransaction: true },
	);

const pendingProrationInvoices = async (
	ctx: SubscriptionRouteContext,
	subscriptionId: string,
	purposes: Set<string>,
) => {
	const openInvoices = await ctx.context.internalAdapter.listInvoices(
		20,
		undefined,
		undefined,
		{ subscription_id: subscriptionId, status: InvoiceStatus.OPEN },
	);
	return openInvoices.data
		.flatMap((invoice) => {
			const purpose = invoice?.metadata?.[SUBSCRIPTION_PRORATION_PURPOSE_KEY];
			return invoice?.payment_intent_id &&
				(purposes.size === 0 ||
					(typeof purpose === "string" && purposes.has(purpose)))
				? [{ ...invoice, payment_intent_id: invoice.payment_intent_id }]
				: [];
		})
		.sort(
			(left, right) =>
				left.created_at - right.created_at || left.id.localeCompare(right.id),
		);
};

const PRORATION_PROMPT_SPACING_MS = 60_000;

const promptDelayAfterPromptsInFlight = async (
	ctx: SubscriptionRouteContext,
	paymentIntent: { customer_id: string; phone_number: string },
) => {
	const inFlight =
		await ctx.context.internalAdapter.findLivePaymentIntentsInFlight(
			paymentIntent.customer_id,
			paymentIntent.phone_number,
		);
	const attempts = await ctx.context.internalAdapter.findLatestPaymentAttempts(
		inFlight.map((intent) => intent.id),
	);
	const latest = inFlight.reduce(
		(latest, intent) =>
			Math.max(latest, latestPromptAt(intent, attempts.get(intent.id))),
		0,
	);
	return Math.max(
		0,
		latest + PRORATION_PROMPT_SPACING_MS - realClock.now().getTime(),
	);
};

export const startSubscriptionProrationAutoCharge = async (
	ctx: SubscriptionRouteContext,
	subscriptionId: string,
	purposes: Set<string>,
) => {
	const invoices = await pendingProrationInvoices(
		ctx,
		subscriptionId,
		purposes,
	);
	let firstFailure: unknown = null;
	for (const invoice of invoices) {
		try {
			await chargeProrationInvoice(ctx, subscriptionId, invoice);
		} catch (error) {
			firstFailure ??= error;
		}
	}
	if (firstFailure) throw firstFailure;
};

const chargeProrationInvoice = async (
	ctx: SubscriptionRouteContext,
	subscriptionId: string,
	invoice: { id: string; payment_intent_id: string },
) => {
	const startedAt = realClock.now().getTime();
	const route = ctx.request?.url
		? new URL(ctx.request.url).pathname
		: "/subscriptions/internal";
	const paymentIntent = await ctx.context.internalAdapter.findPaymentIntentById(
		invoice.payment_intent_id,
	);

	if (
		!paymentIntent ||
		paymentIntent.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION
	) {
		return;
	}
	const intentPayer = await ctx.context.internalAdapter.findPaymentIntentPayer(
		paymentIntent.id,
	);
	const intentProvider = intentPayer?.provider ?? "DARAJA";
	const intentPhone = intentPayer?.phone_number ?? "";
	let paymentRoute: PaymentRoute;
	try {
		paymentRoute = await resolveConfirm(ctx.context, {
			intent: paymentIntent,
			paymentMethod: {
				provider: intentProvider,
				phone: intentPhone,
			},
			audience: "operator",
		});
	} catch (error) {
		await recordProrationChargeRefusal(ctx, paymentIntent, error);
		throw error;
	}

	const delayMs = paymentIntent.test_clock_id
		? 0
		: await promptDelayAfterPromptsInFlight(ctx, {
				customer_id: paymentIntent.customer_id,
				phone_number: paymentRoute.payer ?? intentPhone,
			});
	const { result, event } = await atomicStateChange(
		ctx.context.adapter,
		ctx.context.internalAdapter,
		{
			execute: () =>
				ctx.context.internalAdapter.confirmPaymentIntent(
					paymentIntent.id,
					undefined,
					delayMs === 0
						? undefined
						: { not_before: new Date(realClock.now().getTime() + delayMs) },
				),
			event: (updatedPaymentIntent) =>
				updatedPaymentIntent
					? {
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: updatedPaymentIntent,
								previous_attributes: { status: paymentIntent.status },
							},
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								paymentIntent.id,
							),
						}
					: null,
			afterEvent: async ({ result: updatedPaymentIntent, event }) => {
				if (!updatedPaymentIntent) return;
				await ctx.context.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.API,
					object_type: "payment_intent",
					object_id: updatedPaymentIntent.id,
					changes: {
						before: { status: paymentIntent.status },
						after: { status: updatedPaymentIntent.status },
					},
					api_version: event.api_version,
					ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
					user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
					metadata: {
						source: "subscription_proration_auto_charge",
						...(ctx.context.requestId
							? { request_id: ctx.context.requestId }
							: {}),
						subscription_id: subscriptionId,
						invoice_id: invoice.id,
					},
				});
			},
		},
	);

	if (!result) return;

	try {
		await enqueueAttemptSend(
			ctx.context,
			requireSubscriptionQueues(ctx),
			paymentRoute,
			result,
			{ delayMs },
		);
	} catch (error) {
		await recoverSubscriptionPaymentIntentInitiationFailure(
			ctx,
			paymentIntent.id,
		);

		ctx.context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: {
					operation: "subscription_proration_auto_charge",
					paymentIntentId: paymentIntent.id,
				},
			},
		);
		throw new ApiError(
			"The payment prompt could not be queued.",
			"PAYMENT_INITIATION_FAILED",
			503,
		);
	}

	emitEvent(ctx.context, {
		type: "payment_intent.confirmed",
		data: buildEventData({
			domain: "payment_intent",
			action: "confirmed",
			resource: result,
			request: getSubscriptionRequestMeta(ctx, route, startedAt, 200),
			apiEvent: getSubscriptionApiEventMeta(event),
			details: {
				previousStatus: paymentIntent.status,
				source: "subscription_proration_auto_charge",
				subscriptionId,
				invoiceId: invoice.id,
			},
		}),
	});
};

const subscriptionExample = {
	id: "sub_01923f3a-7c2e-7000-8000-000000000030",
	object: "subscription",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	payment_method_id: "pm_01923f3a-7c2e-7000-8000-000000000010",
	discount_id: null,
	discounts: [],
	status: "ACTIVE",
	items: [
		{
			id: "si_01923f3a-7c2e-7000-8000-000000000031",
			object: "subscription_item",
			subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000030",
			price: {
				id: "price_01923f3a-7c2e-7000-8000-000000000020",
				object: "price",
				product_id: "prod_01923f3a-7c2e-7000-8000-000000000021",
				meter_id: null,
				unit_amount: 250000,
				currency: PUBLISHED_CURRENCY,
				type: "RECURRING",
				pricing_model: "FLAT",
				billing_interval: "MONTH",
				billing_interval_count: 1,
				trial_period_days: null,
				usage_aggregation: null,
				transform_quantity: {
					divide_by: null,
					round: null,
				},
				tax_behavior: "exclusive",
				active: true,
				archived_at: null,
				metadata: {},
				created_at: 1756290000,
				updated_at: null,
			},
			meter_id: null,
			quantity: 1,
			metadata: {},
			created_at: 1756290000,
			updated_at: null,
		},
	],
	current_period_start: 1756290000,
	current_period_end: 1758968400,
	billing_cycle_anchor: 1756290000,
	billing_time_zone: "Africa/Nairobi",
	trial_start: null,
	trial_end: null,
	trial_settings: {
		end_behavior: { missing_payment_method: "CREATE_INVOICE" },
	},
	cancel_at_period_end: false,
	canceled_at: null,
	cancel_at: null,
	ended_at: null,
	collection_method: "CHARGE_AUTOMATICALLY",
	days_until_due: null,
	billing_thresholds: { amount_gte: 50_000 },
	test_clock_id: null,
	metadata: {
		plan_tier: "growth",
	},
	dunning: { retryDelaysDays: [2, 5, 10, 20] },
	created_at: 1756290000,
	updated_at: null,
	paused_at: null,
	resumes_at: null,
};

export const createSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions",
		{
			method: "POST",
			operationId: "createSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: subscriptionCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionCreateRequest,
				},
				openapi: openapi({
					summary: "Create a subscription",
					tags: ["Subscriptions"],
					description:
						"Create a new subscription for a customer. Each subscription must have at least one item with a recurring price. " +
						"A retry with the same Idempotency-Key and body returns the first response; the same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										customer_id: publicIdOpenApi("cus", {
											description: "The customer to subscribe.",
										}),
										items: {
											type: "array",
											minItems: 1,
											items: {
												type: "object",
												properties: {
													price_id: publicIdOpenApi("price", {
														description: "A recurring price ID.",
													}),
													quantity: {
														type: "integer",
														minimum: 1,
														default: 1,
													},
													metadata: {
														type: "object",
														additionalProperties: {
															oneOf: [{ type: "string" }, { type: "number" }],
														},
													},
												},
												required: ["price_id"],
											},
											description: "The subscription items (price + quantity).",
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description:
												"Optional currency for the subscription. Defaults to the first item's price currency.",
										},
										payment_method_id: publicIdOpenApi("pm", {
											description:
												"The payment method to charge. Falls back to the customer's default.",
										}),
										discount_id: publicIdOpenApi("di", {
											description: "A discount to apply to this subscription.",
										}),
										discounts: {
											type: "array",
											maxItems: MAX_STACKED_DISCOUNTS_LIMIT,
											items: {
												type: "object",
												properties: {
													discount_id: publicIdOpenApi("di", {
														description: "A discount to apply.",
													}),
												},
												required: ["discount_id"],
											},
											description:
												"Discounts to apply, in the order they apply. Replaces discount_id and cannot be sent with it. The instance option discounts.maxStacked sets how many are accepted (default 1) and discounts.stacking sets whether they add together or only the largest applies.",
										},
										trial_period_days: {
											type: "integer",
											minimum: 0,
											description:
												"Number of trial days before the first charge. Without it, the longest trial_period_days among the items' prices applies. Cannot be sent with trial_end.",
										},
										trial_end: {
											type: "integer",
											description:
												"Unix timestamp in seconds when the trial ends. Must be in the future. Cannot be sent with trial_period_days.",
										},
										trial_settings: trialSettingsOpenApi,
										cancel_at_period_end: {
											type: "boolean",
											default: false,
											description:
												"If true, the subscription will cancel at the end of the current period.",
										},
										collection_method: {
											type: "string",
											enum: ["CHARGE_AUTOMATICALLY", "SEND_INVOICE"],
											default: "CHARGE_AUTOMATICALLY",
											description:
												"How to collect payment. SEND_INVOICE requires days_until_due and finalizes and emails the first invoice when the subscription starts.",
										},
										days_until_due: {
											type: "integer",
											minimum: 1,
											description:
												"Number of days to pay an invoice. Required when collection_method is SEND_INVOICE.",
										},
										billing_thresholds: {
											type: "object",
											required: ["amount_gte"],
											properties: {
												amount_gte: {
													type: "integer",
													minimum: 1,
													maximum: 2_147_483_647,
												},
											},
											description:
												"Finalizes an interim invoice for metered usage when the unbilled usage amount in the current period reaches amount_gte.",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
										dunning: dunningOverrideOpenApi(),
									},
									required: ["customer_id", "items"],
								},
								example: {
									customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
									items: [
										{
											price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
											quantity: 1,
										},
									],
									payment_method_id: "pm_01923f3a-7c2e-7000-8000-000000000010",
									collection_method: "CHARGE_AUTOMATICALLY",
									metadata: {
										plan_tier: "growth",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Subscription created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Subscription",
									},
									example: subscriptionExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, a price that is inactive, not recurring or on a different interval, a missing or mismatched payment method, a discount that cannot apply, or an amount above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
											"COLLECTION_METHOD_NOT_AVAILABLE",
											"CURRENCY_MISMATCH",
											"INVALID_DUNNING_OVERRIDE",
											"DISCOUNT_CUSTOMER_LIMIT_REACHED",
											"DISCOUNT_EXPIRED",
											"DISCOUNT_FIRST_TIME_CUSTOMER_ONLY",
											"DISCOUNT_MAX_USES_REACHED",
											"DISCOUNT_NOT_ACTIVE",
											"DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER",
											"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
											"DISCOUNT_NOT_STARTED",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_METHOD_MISMATCH",
											"PAYMENT_METHOD_REQUIRED",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_NOT_RECURRING",
											"TRIAL_END_IN_PAST",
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
										"DISCOUNT_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Another live subscription of the customer bills the meter of one of the prices, one of the prices bills an inactive meter, a tiered or volume price has no tier with up_to null, or a price appears on two items",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"METER_ALREADY_SUBSCRIBED",
										"METER_INACTIVE",
										"PRICE_TIERS_INCOMPLETE",
										"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
										"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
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
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/subscriptions";
			const {
				customer_id,
				items,
				currency,
				payment_method_id,
				discount_id,
				discounts,
				trial_period_days,
				trial_end,
				trial_settings,
				cancel_at_period_end,
				collection_method,
				days_until_due,
				billing_thresholds,
				metadata,
				dunning,
			} = ctx.body;
			let idempotency: RouteIdempotency<SubscriptionResponse> | undefined;

			try {
				const idempotencyRequest = {
					scope: `subscription.create:${customer_id}`,
					request: ctx.body,
				};
				const replay =
					await findIdempotencyReplayForRoute<SubscriptionResponse>(
						ctx,
						idempotencyRequest,
					);
				if (replay) {
					return ctx.json(replay.body, { status: replay.status ?? 201 });
				}

				if (dunning) validateDunningOverride(ctx.context.dunning, dunning);

				const customer =
					await ctx.context.internalAdapter.findCustomerById(customer_id);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${customer_id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						customer.test_clock_id,
					),
					async () => {
						const prices: SubscriptionResponse["items"][number]["price"][] = [];
						let billingInterval: string | null = null;
						let billingIntervalCount: number | null = null;
						let subscriptionCurrency = currency ?? null;

						for (const item of items) {
							const price = await ctx.context.internalAdapter.findPriceById(
								item.price_id,
								{ includeArchived: true },
							);

							if (!price) {
								throw new ApiError(
									`Price '${item.price_id}' not found`,
									"PRICE_NOT_FOUND",
									404,
								);
							}

							await refuseUnsellablePrice(
								ctx.context.internalAdapter,
								item.price_id,
								price,
							);

							if (!["RECURRING", "METERED"].includes(price.type)) {
								throw new ApiError(
									`Price '${item.price_id}' has no recurring billing cadence. Subscriptions require recurring or metered prices.`,
									"PRICE_NOT_RECURRING",
									400,
								);
							}

							if (!price.billing_interval) {
								throw new ApiError(
									`Recurring price '${item.price_id}' is missing billing interval`,
									"PRICE_NOT_RECURRING",
									400,
								);
							}

							if (billingInterval === null) {
								billingInterval = price.billing_interval;
								billingIntervalCount = price.billing_interval_count ?? 1;
							} else if (
								price.billing_interval !== billingInterval ||
								(price.billing_interval_count ?? 1) !== billingIntervalCount
							) {
								throw new ApiError(
									`All subscription items must have the same billing interval`,
									"PRICE_BILLING_INTERVAL_MISMATCH",
									400,
								);
							}

							const targetCurrency = subscriptionCurrency ?? price.currency;
							subscriptionCurrency = targetCurrency;
							const resolved = await findPriceAmountIn(
								ctx.context.adapter,
								price.id,
								targetCurrency,
							);
							if (!resolved) {
								throw new ApiError(
									`Price '${item.price_id}' has no amount configured for currency ${targetCurrency}`,
									"CURRENCY_MISMATCH",
									400,
									{ param: "items", currency: targetCurrency },
								);
							}

							prices.push(price);
						}

						if (subscriptionCurrency) {
							assertCollectionMethodAvailable(
								collection_method,
								subscriptionCurrency,
							);
						}

						const effectivePaymentMethodId =
							payment_method_id ?? customer.default_payment_method ?? undefined;

						if (trial_end !== undefined) refuseTrialEndBeyondLimit(trial_end);
						if (trial_end !== undefined && trial_end <= nowUnix()) {
							throw new ApiError(
								`trial_end ${trial_end} is not in the future`,
								"TRIAL_END_IN_PAST",
								400,
							);
						}
						const startsTrial =
							trial_end !== undefined ||
							subscriptionTrialDays(trial_period_days, prices) > 0;

						if (
							collection_method === "CHARGE_AUTOMATICALLY" &&
							!effectivePaymentMethodId &&
							!startsTrial
						) {
							throw new ApiError(
								"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY, the customer has no default payment method and the subscription starts without a trial",
								"PAYMENT_METHOD_REQUIRED",
								400,
							);
						}

						let paymentMethod = null;
						if (effectivePaymentMethodId) {
							paymentMethod =
								await ctx.context.internalAdapter.findPaymentMethodById(
									effectivePaymentMethodId,
								);

							if (!paymentMethod) {
								throw new ApiError(
									`Payment method '${effectivePaymentMethodId}' not found`,
									"PAYMENT_METHOD_NOT_FOUND",
									404,
								);
							}

							if (paymentMethod.customer_id !== customer_id) {
								throw new ApiError(
									`Payment method '${effectivePaymentMethodId}' does not belong to customer '${customer_id}'`,
									"PAYMENT_METHOD_MISMATCH",
									400,
								);
							}
						}

						const requestedIds =
							requestedDiscountIds({ discount_id, discounts }) ?? [];
						refuseDiscountsPastLimit(
							requestedIds,
							resolveDiscountStacking(ctx.context.options),
							discounts === undefined ? "discount_id" : "discounts",
						);
						const stackedDiscounts: DiscountResponse[] = [];
						for (const requestedId of requestedIds) {
							const discount =
								await ctx.context.internalAdapter.findDiscountById(requestedId);
							if (!discount) {
								throw new ApiError(
									`Discount '${requestedId}' not found`,
									"DISCOUNT_NOT_FOUND",
									404,
								);
							}
							if (
								discountResponseAvailability(discount, now()) === "inactive"
							) {
								throw new ApiError(
									`Discount '${requestedId}' is not active`,
									"DISCOUNT_NOT_ACTIVE",
									400,
								);
							}
							if (subscriptionCurrency) {
								const storedDiscount = await getAdapterOperations(
									ctx.context.adapter,
								).findOne("discounts", [
									{ field: "id", value: stripPrefix(discount.id) },
									{ field: "deleted", value: false },
								]);
								if (storedDiscount) {
									await requireDiscountAmountsIn(
										ctx.context.adapter,
										storedDiscount,
										subscriptionCurrency,
									);
								}
							}
							stackedDiscounts.push(discount);
						}

						idempotency = await claimRouteIdempotencyKey<SubscriptionResponse>(
							ctx,
							idempotencyRequest,
						);
						if (idempotency.replay) {
							return ctx.json(idempotency.replay.body, {
								status: idempotency.replay.status ?? 201,
							});
						}
						const claimed = idempotency;

						for (const discount of stackedDiscounts) {
							const applicability = await resolveDiscountApplicability(
								ctx.context.adapter,
								{
									discount_id: discount.id,
									customer_id,
									items: prices.map((price) => ({
										price_id: price.id,
										product_id: price.product_id,
									})),
								},
							);

							if (!applicability.applicable) {
								throw new ApiError(
									applicability.message,
									applicability.code,
									applicability.code === "DISCOUNT_NOT_FOUND" ? 404 : 400,
								);
							}

							await assertDiscountAttachable(
								ctx.context.internalAdapter,
								discount,
								customer_id,
							);
						}

						let finalizedInvoices: FinalizedInvoice[] = [];
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction: true,
								execute: async () => {
									if (stackedDiscounts.length > 0) {
										await ctx.context.internalAdapter.lockCustomer(
											stripPrefix(customer_id),
										);
										for (const discount of [...stackedDiscounts].sort((a, b) =>
											stripPrefix(a.id).localeCompare(stripPrefix(b.id)),
										)) {
											await lockAttachableDiscount(
												ctx.context.adapter,
												ctx.context.internalAdapter,
												discount.id,
												customer_id,
											);
										}
									}
									const subscription =
										await ctx.context.internalAdapter.createSubscription({
											customer_id,
											items,
											currency: subscriptionCurrency ?? undefined,
											payment_method_id: effectivePaymentMethodId,
											discount_id,
											discounts,
											trial_period_days,
											trial_end,
											trial_settings,
											cancel_at_period_end,
											collection_method,
											days_until_due,
											billing_thresholds,
											metadata,
											dunning,
										});
									await emitSubscriptionStateChanged(
										ctx,
										subscription.customer_id,
									);
									return subscription;
								},
								event: (subscription) => ({
									type: EventsEnum.SUBSCRIPTION_CREATED,
									data: { subscription },
									object_type: "subscription",
									object_id: subscription.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.SUBSCRIPTION_CREATED,
										subscription.id,
									),
								}),
								afterEvent: async ({ result: subscription, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: subscription.id,
										changes: { after: subscription },
										...getSubscriptionAuditContext(ctx, event.api_version),
									});
									finalizedInvoices = await finalizeSubscriptionDrafts(
										ctx,
										subscription.id,
										null,
									);
									await claimed.complete(subscription, 201);
								},
							},
						);

						const apiEvent = requireSubscriptionApiEvent(
							getSubscriptionApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription.create",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription.created",
									data: buildEventData({
										domain: "subscription",
										action: "created",
										resource: result,
										request: getSubscriptionRequestMeta(
											ctx,
											route,
											startedAt,
											201,
										),
										apiEvent,
										related: {
											customer: { id: customer.id },
											paymentMethod: paymentMethod
												? { id: paymentMethod.id }
												: null,
											prices: prices.map((price) => ({
												id: price.id,
												billing_interval: price.billing_interval,
												billing_interval_count: price.billing_interval_count,
											})),
										},
									}),
								});
							},
						});
						await runFinalizedInvoiceEffects(ctx.context, finalizedInvoices);

						if (result.status === "ACTIVE" || result.status === "TRIALING") {
							await grantBenefitsForPurchase(ctx.context, {
								customerId: result.customer_id,
								productIds: [
									...new Set(prices.map((price) => price.product_id)),
								],
								subscriptionId: result.id,
							});
						}

						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				const refusal = idempotency ? await idempotency.fail(error) : error;
				emitSubscriptionFailure(ctx, {
					type: "subscription.create_failed",
					route,
					startedAt,
					error,
					input: ctx.body,
				});
				throw refusal;
			}
		},
	);
export const retrieveSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions/:id",
		{
			method: "GET",
			operationId: "retrieveSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: subscriptionRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a subscription",
					tags: ["Subscriptions"],
					description: "Retrieve a subscription by its ID.",
					responses: {
						"200": {
							description: "Subscription retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Subscription",
									},
									example: subscriptionExample,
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
							description: "Subscription not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_NOT_FOUND",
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
			const route = "/subscriptions/:id";
			const { id } = ctx.params;

			try {
				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(id);

				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "subscription.retrieved",
					data: buildEventData({
						domain: "subscription",
						action: "retrieved",
						resource: subscription,
						request: getSubscriptionRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(subscription, { status: 200 });
			} catch (error) {
				emitSubscriptionFailure(ctx, {
					type: "subscription.retrieve_failed",
					route,
					startedAt,
					error,
					subscriptionId: id,
				});
				throw error;
			}
		},
	);
class UnchangedSubscription extends Error {
	constructor(readonly subscription: SubscriptionResponse) {
		super();
	}
}

const idKey = (id: string | null) =>
	id === null ? null : stripPrefix(id).toLowerCase();

const changesSubscription = (
	current: SubscriptionResponse,
	data: SubscriptionUpdateRequest,
) => {
	if (data.items !== undefined) {
		const unmatched = [...current.items];
		for (const item of data.items) {
			const index = unmatched.findIndex(
				(existing) => idKey(existing.price.id) === idKey(item.price_id),
			);
			const existing = unmatched[index];
			if (
				!existing ||
				existing.quantity !== item.quantity ||
				(item.metadata !== undefined &&
					!isDeepStrictEqual(item.metadata, existing.metadata))
			) {
				return true;
			}
			unmatched.splice(index, 1);
		}
		if (unmatched.length > 0) return true;
	}
	return (
		(data.payment_method_id !== undefined &&
			idKey(data.payment_method_id) !== idKey(current.payment_method_id)) ||
		(requestedDiscountIds(data) !== undefined &&
			requestedDiscountIds(data)?.map(idKey).join(",") !==
				current.discounts.map((entry) => idKey(entry.discount_id)).join(",")) ||
		(data.cancel_at_period_end === true &&
			(!current.cancel_at_period_end || current.canceled_at === null)) ||
		(data.cancel_at_period_end === false &&
			(current.cancel_at_period_end ||
				current.canceled_at !== null ||
				current.cancel_at !== null)) ||
		(data.collection_method !== undefined &&
			data.collection_method !== current.collection_method) ||
		(data.days_until_due !== undefined &&
			data.days_until_due !== current.days_until_due) ||
		(data.billing_thresholds !== undefined &&
			data.billing_thresholds?.amount_gte !==
				current.billing_thresholds?.amount_gte) ||
		(data.metadata !== undefined &&
			!isDeepStrictEqual(data.metadata, current.metadata)) ||
		(data.dunning !== undefined &&
			!isDeepStrictEqual(data.dunning, current.dunning)) ||
		data.trial_end === "now" ||
		(typeof data.trial_end === "number" &&
			data.trial_end !== current.trial_end) ||
		(data.trial_settings !== undefined &&
			data.trial_settings.end_behavior.missing_payment_method !==
				current.trial_settings.end_behavior.missing_payment_method)
	);
};

export const updateSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions/:id",
		{
			method: "PUT",
			operationId: "updateSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionRetrieveRequestSchema,
			body: subscriptionUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a subscription",
					tags: ["Subscriptions"],
					description:
						"Update an existing subscription. Can modify items, payment method, discount, collection method, and metadata. Proration behavior controls whether mid-cycle price changes are deferred to the next renewal or invoiced immediately.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										items: {
											type: "array",
											minItems: 1,
											items: {
												type: "object",
												properties: {
													price_id: publicIdOpenApi("price"),
													quantity: {
														type: "integer",
														minimum: 1,
														default: 1,
													},
													metadata: {
														type: "object",
														additionalProperties: {
															oneOf: [{ type: "string" }, { type: "number" }],
														},
													},
												},
												required: ["price_id"],
											},
											description: "Replace the subscription's items entirely.",
										},
										payment_method_id: publicIdOpenApi("pm"),
										discount_id: publicIdOpenApi("di", {
											nullable: true,
											description: "Pass null to remove the discount.",
										}),
										discounts: {
											type: "array",
											maxItems: MAX_STACKED_DISCOUNTS_LIMIT,
											items: {
												type: "object",
												properties: {
													discount_id: publicIdOpenApi("di", {
														description: "A discount to apply.",
													}),
												},
												required: ["discount_id"],
											},
											description:
												"Replaces the subscription's discounts, in the order they apply. Pass an empty array to remove every discount. Cannot be sent with discount_id.",
										},
										cancel_at_period_end: {
											type: "boolean",
										},
										collection_method: {
											type: "string",
											enum: ["CHARGE_AUTOMATICALLY", "SEND_INVOICE"],
										},
										days_until_due: {
											type: "integer",
											minimum: 1,
										},
										billing_thresholds: {
											type: ["object", "null"],
											required: ["amount_gte"],
											properties: {
												amount_gte: {
													type: "integer",
													minimum: 1,
													maximum: 2_147_483_647,
												},
											},
											description: "Pass null to stop threshold invoicing.",
										},
										proration_behavior: {
											type: "string",
											enum: ["CREATE_PRORATIONS", "NONE", "ALWAYS_INVOICE"],
											description:
												"How to handle prorations when items change mid-cycle. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS when the items add or remove a price, and no proration when only quantities or metadata change. Items on a different billing interval start a new period now on an ACTIVE or PAST_DUE subscription and invoice it at once; CREATE_PRORATIONS and ALWAYS_INVOICE credit the unused time of the old period on that invoice, up to the amount paid for it net of refunds plus any proration credit applied to it, and NONE gives no credit. On a TRIALING subscription the new interval starts when the trial ends.",
										},
										trial_end: {
											oneOf: [
												{ type: "integer" },
												{ type: "string", enum: ["now"] },
											],
											description:
												'Moves the trial end of a TRIALING subscription to this Unix timestamp in seconds. "now" ends the trial before the response, which shows the subscription in its post-trial status with the first invoice already created.',
										},
										trial_settings: trialSettingsOpenApi,
										apply_at: {
											type: "string",
											enum: ["now", "period_end"],
											default: "now",
											description:
												"period_end keeps the current items until the period ends and creates a subscription schedule that swaps in the new items at renewal. The response then carries the schedule. Only items go with period_end.",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
										dunning: dunningOverrideOpenApi({ nullable: true }),
									},
								},
								example: {
									items: [
										{
											price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
											quantity: 3,
										},
									],
									proration_behavior: "CREATE_PRORATIONS",
								},
							},
						},
					},
					responses: {
						"200": {
							description:
								"Subscription updated. With apply_at period_end the items stay unchanged and schedule holds the pending change.",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/SubscriptionScheduledUpdate",
									},
									example: {
										...subscriptionExample,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request body, a price that is inactive or not recurring, items on more than one interval, a missing or mismatched payment method, a discount that cannot apply, or a proration charge that is invalid or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
											"COLLECTION_METHOD_NOT_AVAILABLE",
											"CURRENCY_MISMATCH",
											"INVALID_DUNNING_OVERRIDE",
											"DAYS_UNTIL_DUE_REQUIRED",
											"DISCOUNT_CUSTOMER_LIMIT_REACHED",
											"DISCOUNT_EXPIRED",
											"DISCOUNT_FIRST_TIME_CUSTOMER_ONLY",
											"DISCOUNT_MAX_USES_REACHED",
											"DISCOUNT_NOT_ACTIVE",
											"DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER",
											"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
											"DISCOUNT_NOT_STARTED",
											"INVOICE_TOTAL_NEGATIVE",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_METHOD_MISMATCH",
											"PAYMENT_METHOD_REQUIRED",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_NOT_RECURRING",
											"TRIAL_END_IN_PAST",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"DISCOUNT_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
										"PRICE_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"A billing interval switch was sent while a cancellation is scheduled, an invoice of the current period is unpaid, or the usage of the period before an earlier switch is not billed yet, another live subscription of the customer bills the meter of one of the new items' prices, one of the new items' prices bills an inactive meter, a new tiered or volume price has no tier with up_to null, the subscription is canceled, an item's quantity is below its assigned seats, a new metered item is added after the current period ended and before its renewal, or a price appears on two items",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_ALREADY_SUBSCRIBED",
										"METER_INACTIVE",
										"PRICE_TIERS_INCOMPLETE",
										"SEAT_QUANTITY_BELOW_ASSIGNED",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_CANCELLATION_SCHEDULED",
										"SUBSCRIPTION_PERIOD_NOT_PAID",
										"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
										"SUBSCRIPTION_NOT_ACTIVE",
										"SUBSCRIPTION_NOT_TRIALING",
										"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
										"SUBSCRIPTION_USAGE_INVOICE_PENDING",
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
			const route = "/subscriptions/:id";
			const { id } = ctx.params;
			const {
				items,
				payment_method_id,
				discount_id,
				discounts,
				cancel_at_period_end,
				collection_method,
				days_until_due,
				billing_thresholds,
				proration_behavior,
				trial_end,
				trial_settings,
				apply_at,
				metadata,
				dunning,
			} = ctx.body;

			try {
				if (dunning) validateDunningOverride(ctx.context.dunning, dunning);

				const existing =
					await ctx.context.internalAdapter.findSubscriptionById(id);

				if (!existing) {
					throw new ApiError(
						`No subscription found with id: '${id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}

				ensureSubscriptionModifiable(existing);

				if (collection_method !== undefined) {
					assertCollectionMethodAvailable(collection_method, existing.currency);
				}

				if (
					trial_end !== undefined &&
					existing.status !== SubscriptionStatus.TRIALING
				) {
					throw new ApiError(
						`Subscription '${id}' is '${existing.status}'; trial_end changes only while it is TRIALING`,
						"SUBSCRIPTION_NOT_TRIALING",
						409,
						{ status: existing.status },
					);
				}

				if (apply_at === "period_end" && items !== undefined) {
					const scheduledPrices = new Set<string>();
					for (const item of items) {
						if (scheduledPrices.has(item.price_id)) {
							throw new ApiError(
								`Price ${item.price_id} appears more than once in items; send it once with the total quantity`,
								"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
								409,
								{ price_id: item.price_id },
							);
						}
						scheduledPrices.add(item.price_id);
					}
					const schedule = await scheduleSubscriptionPhases(ctx, existing, {
						phases: [{ items }],
						route,
						startedAt,
					});
					return ctx.json({ ...existing, schedule }, { status: 200 });
				}

				const previousAttributes: Record<string, unknown> = {};
				if (trial_end !== undefined) {
					previousAttributes.trial_end = existing.trial_end;
					previousAttributes.current_period_end = existing.current_period_end;
				}
				if (trial_settings !== undefined) {
					previousAttributes.trial_settings = existing.trial_settings;
				}
				const nextPrices: SubscriptionResponse["items"][number]["price"][] = [];
				let switchesInterval = false;
				let prorationBehavior = proration_behavior;

				if (items !== undefined) {
					previousAttributes.items = existing.items;
					const existingReferencePrice = existing.items[0]?.price ?? null;

					let billingInterval: string | null = null;
					let billingIntervalCount: number | null = null;
					const billedPriceIds = new Set(
						existing.items.map((current) => current.price.id),
					);

					for (const item of items) {
						const price = await ctx.context.internalAdapter.findPriceById(
							item.price_id,
							{ includeArchived: true },
						);

						if (!price) {
							throw new ApiError(
								`Price '${item.price_id}' not found`,
								"PRICE_NOT_FOUND",
								404,
							);
						}

						if (!billedPriceIds.has(price.id)) {
							await refuseUnsellablePrice(
								ctx.context.internalAdapter,
								item.price_id,
								price,
							);
						} else if (priceAvailability(price) === "inactive") {
							throw new ApiError(
								`Price '${item.price_id}' is not active`,
								"PRICE_NOT_ACTIVE",
								400,
							);
						}

						if (!["RECURRING", "METERED"].includes(price.type)) {
							throw new ApiError(
								`Price '${item.price_id}' has no recurring billing cadence`,
								"PRICE_NOT_RECURRING",
								400,
							);
						}

						if (!price.billing_interval) {
							throw new ApiError(
								`Recurring price '${item.price_id}' is missing billing interval`,
								"PRICE_NOT_RECURRING",
								400,
							);
						}

						if (billingInterval === null) {
							billingInterval = price.billing_interval;
							billingIntervalCount = price.billing_interval_count ?? 1;
						} else if (
							price.billing_interval !== billingInterval ||
							(price.billing_interval_count ?? 1) !== billingIntervalCount
						) {
							throw new ApiError(
								"All subscription items must have the same billing interval",
								"PRICE_BILLING_INTERVAL_MISMATCH",
								400,
							);
						}

						const resolved = await findPriceAmountIn(
							ctx.context.adapter,
							price.id,
							existing.currency,
						);
						if (!resolved) {
							throw new ApiError(
								`Price '${item.price_id}' has no amount configured for currency ${existing.currency}`,
								"CURRENCY_MISMATCH",
								400,
								{ param: "items", currency: existing.currency },
							);
						}

						nextPrices.push(price);
					}

					switchesInterval =
						existingReferencePrice !== null &&
						(billingInterval !== existingReferencePrice.billing_interval ||
							billingIntervalCount !==
								(existingReferencePrice.billing_interval_count ?? 1));
					const nextPriceIds = new Set(nextPrices.map((price) => price.id));
					if (
						prorationBehavior === undefined &&
						(nextPriceIds.size !== billedPriceIds.size ||
							[...nextPriceIds].some((priceId) => !billedPriceIds.has(priceId)))
					) {
						prorationBehavior = "CREATE_PRORATIONS";
					}
				}

				if (payment_method_id !== undefined) {
					previousAttributes.payment_method_id = existing.payment_method_id;
				}

				if (payment_method_id) {
					const paymentMethod =
						await ctx.context.internalAdapter.findPaymentMethodById(
							payment_method_id,
						);

					if (!paymentMethod) {
						throw new ApiError(
							`Payment method '${payment_method_id}' not found`,
							"PAYMENT_METHOD_NOT_FOUND",
							404,
						);
					}

					if (paymentMethod.customer_id !== existing.customer_id) {
						throw new ApiError(
							`Payment method '${payment_method_id}' does not belong to this customer`,
							"PAYMENT_METHOD_MISMATCH",
							400,
						);
					}
				}

				const requestedIds = requestedDiscountIds({ discount_id, discounts });
				if (requestedIds !== undefined) {
					previousAttributes.discount_id = existing.discount_id;
					previousAttributes.discounts = existing.discounts;
				}

				const customer = await ctx.context.internalAdapter.findCustomerById(
					existing.customer_id,
				);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${existing.customer_id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						customer.test_clock_id,
					),
					async () => {
						if (requestedIds !== undefined) {
							refuseDiscountsPastLimit(
								requestedIds,
								resolveDiscountStacking(ctx.context.options),
								discounts === undefined ? "discount_id" : "discounts",
							);
						}
						for (const requestedId of requestedIds ?? []) {
							const discount =
								await ctx.context.internalAdapter.findDiscountById(requestedId);

							if (!discount) {
								throw new ApiError(
									`Discount '${requestedId}' not found`,
									"DISCOUNT_NOT_FOUND",
									404,
								);
							}

							if (
								discountResponseAvailability(discount, now()) === "inactive"
							) {
								throw new ApiError(
									`Discount '${requestedId}' is not active`,
									"DISCOUNT_NOT_ACTIVE",
									400,
								);
							}

							const targetCurrency = existing.currency;
							if (targetCurrency) {
								const storedDiscount = await getAdapterOperations(
									ctx.context.adapter,
								).findOne("discounts", [
									{ field: "id", value: stripPrefix(discount.id) },
									{ field: "deleted", value: false },
								]);
								if (storedDiscount) {
									await requireDiscountAmountsIn(
										ctx.context.adapter,
										storedDiscount,
										targetCurrency,
									);
								}
							}

							const applicability = await resolveDiscountApplicability(
								ctx.context.adapter,
								{
									discount_id: requestedId,
									customer_id: existing.customer_id,
									items:
										items !== undefined
											? nextPrices.map((price) => ({
													price_id: price.id,
													product_id: price.product_id,
												}))
											: existing.items.map((item) => ({
													price_id: item.price.id,
													product_id: item.price.product_id,
												})),
								},
							);

							if (!applicability.applicable) {
								throw new ApiError(
									applicability.message,
									applicability.code,
									applicability.code === "DISCOUNT_NOT_FOUND" ? 404 : 400,
								);
							}

							if (
								!existing.discounts.some(
									(entry) =>
										stripPrefix(entry.discount_id) === stripPrefix(requestedId),
								)
							) {
								await assertDiscountAttachable(
									ctx.context.internalAdapter,
									discount,
									existing.customer_id,
									{ subscriptionId: existing.id },
								);
							}
						}

						const effectiveCollectionMethod =
							collection_method ?? existing.collection_method;
						const changesPaymentTerms =
							payment_method_id !== undefined ||
							collection_method !== undefined ||
							items !== undefined;
						const effectivePaymentMethodId = changesPaymentTerms
							? (payment_method_id ??
								existing.payment_method_id ??
								customer.default_payment_method ??
								undefined)
							: undefined;
						const effectiveDaysUntilDue =
							days_until_due ?? existing.days_until_due ?? undefined;

						if (
							effectiveCollectionMethod === "SEND_INVOICE" &&
							!effectiveDaysUntilDue
						) {
							throw new ApiError(
								"days_until_due is required when collection_method is SEND_INVOICE",
								"DAYS_UNTIL_DUE_REQUIRED",
								400,
							);
						}

						if (
							changesPaymentTerms &&
							effectiveCollectionMethod === "CHARGE_AUTOMATICALLY" &&
							!effectivePaymentMethodId &&
							existing.status !== SubscriptionStatus.TRIALING
						) {
							throw new ApiError(
								"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY",
								"PAYMENT_METHOD_REQUIRED",
								400,
							);
						}

						if (typeof trial_end === "number") {
							refuseTrialEndBeyondLimit(trial_end);
						}
						if (typeof trial_end === "number" && trial_end <= nowUnix()) {
							throw new ApiError(
								`trial_end ${trial_end} is not in the future; send "now" to end the trial at once`,
								"TRIAL_END_IN_PAST",
								400,
							);
						}

						if (cancel_at_period_end !== undefined) {
							previousAttributes.cancel_at_period_end =
								existing.cancel_at_period_end;
							previousAttributes.canceled_at = existing.canceled_at;
						}
						if (cancel_at_period_end === false) {
							previousAttributes.cancel_at = existing.cancel_at;
						}
						if (
							changesPaymentTerms &&
							payment_method_id === undefined &&
							existing.payment_method_id !== effectivePaymentMethodId &&
							effectiveCollectionMethod === "CHARGE_AUTOMATICALLY"
						) {
							previousAttributes.payment_method_id = existing.payment_method_id;
						}
						if (collection_method !== undefined) {
							previousAttributes.collection_method = existing.collection_method;
						}
						if (days_until_due !== undefined) {
							previousAttributes.days_until_due = existing.days_until_due;
						}
						if (billing_thresholds !== undefined) {
							previousAttributes.billing_thresholds =
								existing.billing_thresholds;
						}
						if (metadata !== undefined) {
							previousAttributes.metadata = existing.metadata;
						}
						if (dunning !== undefined) {
							previousAttributes.dunning = existing.dunning;
						}

						let finalizedInvoices: FinalizedInvoice[] = [];
						let periodInvoice: InvoiceResponse | null = null;
						let periodInvoiceEvent: EventResponse | null = null;
						const periodQueues = switchesInterval
							? requireSubscriptionQueues(ctx)
							: null;
						const trialEndQueues =
							trial_end === "now" ? requireSubscriptionQueues(ctx) : null;
						const { result: subscription, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: async () => {
									const update = {
										items,
										payment_method_id: effectivePaymentMethodId,
										discount_id,
										discounts,
										cancel_at_period_end,
										collection_method,
										days_until_due,
										billing_thresholds,
										proration_behavior: prorationBehavior,
										trial_end,
										trial_settings,
										metadata,
										dunning,
									};
									await ctx.context.internalAdapter.lockSubscription(id);
									const current =
										await ctx.context.internalAdapter.findSubscriptionById(id);
									if (current && !changesSubscription(current, update)) {
										ensureSubscriptionModifiable(current);
										throw new UnchangedSubscription(current);
									}
									const subscription =
										await ctx.context.internalAdapter.updateSubscription(
											id,
											update,
										);
									if (
										current &&
										subscription.current_period_start !==
											current.current_period_start
									) {
										previousAttributes.current_period_start =
											current.current_period_start;
										previousAttributes.current_period_end =
											current.current_period_end;
										periodInvoice =
											(
												await ctx.context.internalAdapter.findPendingSubscriptionInvoices(
													id,
												)
											).find(
												(invoice) =>
													invoice.period.start ===
													subscription.current_period_start,
											) ?? null;
									}
									await emitSubscriptionStateChanged(
										ctx,
										subscription.customer_id,
									);
									return subscription;
								},
								event: (subscription) => ({
									type: EventsEnum.SUBSCRIPTION_UPDATED,
									data: {
										subscription,
										previous_attributes: previousAttributes,
									},
									object_type: "subscription",
									object_id: subscription.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.SUBSCRIPTION_UPDATED,
										subscription.id,
									),
								}),
								afterEvent: async ({ result: subscription, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: subscription.id,
										changes: {
											before: previousAttributes,
											after: subscription,
										},
										...getSubscriptionAuditContext(ctx, event.api_version),
									});
									if (periodInvoice) {
										periodInvoiceEvent =
											await ctx.context.internalAdapter.createEvent({
												type: EventsEnum.INVOICE_CREATED,
												data: { invoice: periodInvoice },
												object_type: "invoice",
												object_id: stripPrefix(periodInvoice.id),
												api_version: event.api_version,
												request_id: ctx.context.requestId,
												idempotency_key: generateEventIdempotencyKey(
													EventsEnum.INVOICE_CREATED,
													periodInvoice.id,
												),
											});
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.CREATE,
											actor_type: AuditActor.API,
											object_type: "invoice",
											object_id: stripPrefix(periodInvoice.id),
											changes: { after: periodInvoice },
											...getSubscriptionAuditContext(ctx, event.api_version),
										});
									}
									if (proration_behavior === "ALWAYS_INVOICE") {
										finalizedInvoices = await finalizeSubscriptionDrafts(
											ctx,
											subscription.id,
											SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
										);
									}
								},
							},
						);

						const apiEvent = requireSubscriptionApiEvent(
							getSubscriptionApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription.update",
							task: async () => {
								if (
									proration_behavior === "ALWAYS_INVOICE" &&
									effectiveCollectionMethod === "CHARGE_AUTOMATICALLY"
								) {
									await startSubscriptionProrationAutoCharge(
										ctx,
										subscription.id,
										new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
									);
								}

								emitEvent(ctx.context, {
									type: "subscription.updated",
									data: buildEventData({
										domain: "subscription",
										action: "updated",
										resource: subscription,
										request: getSubscriptionRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousAttributes,
											prorationBehavior: prorationBehavior ?? null,
										},
										related: {
											prices:
												items !== undefined
													? nextPrices.map((price) => ({
															id: price.id,
															billing_interval: price.billing_interval,
															billing_interval_count:
																price.billing_interval_count,
														}))
													: null,
										},
									}),
								});
							},
						});
						await runFinalizedInvoiceEffects(ctx.context, finalizedInvoices);

						if (
							subscription.current_period_start !==
							existing.current_period_start
						) {
							await startRestartedPeriod(
								ctx.context,
								periodQueues ?? requireSubscriptionQueues(ctx),
								{
									subscription,
									periodRestarted: true,
									renewalInvoice: periodInvoice,
									renewalInvoiceEvent: periodInvoiceEvent,
									scheduleChange: null,
									itemSwap: null,
								},
							);
							const usageDue =
								await ctx.context.internalAdapter.findSubscriptionUsageInvoiceDue(
									subscription.id,
								);
							if (usageDue) {
								await scheduleSubscriptionRenewal(
									periodQueues ?? requireSubscriptionQueues(ctx),
									{
										subscription_id: subscription.id,
										period_end: usageDue.period_end.toISOString(),
									},
									usageDue.due_at,
								);
							}
						}

						if (items !== undefined) {
							try {
								await syncSubscriptionBenefits(ctx.context, {
									customerId: subscription.customer_id,
									subscriptionId: subscription.id,
								});
							} catch (error) {
								ctx.context.logger.error(
									error instanceof Error ? error : new Error(String(error)),
									{
										details: {
											operation: "benefit_sync_after_plan_change_failed",
											subscriptionId: subscription.id,
										},
									},
								);
							}
						}

						if (
							idKey(subscription.payment_method_id) !==
							idKey(existing.payment_method_id)
						) {
							try {
								await promptOverdueInvoiceOnNewPaymentMethod(
									ctx.context,
									subscription,
								);
							} catch (error) {
								ctx.context.logger.error(
									error instanceof Error ? error : new Error(String(error)),
									{
										details: {
											operation:
												"overdue_prompt_after_payment_method_change_failed",
											subscriptionId: subscription.id,
										},
									},
								);
							}
						}

						if (trialEndQueues) {
							await handleSubscriptionTrialEnd(
								ctx.context,
								// SAFETY: the handler reads only `id` and `data` from the job.
								{
									id: ctx.context.requestId,
									data: {
										type: "trial_end",
										data: { subscription_id: subscription.id },
									},
								} as Job<SubscriptionJobData>,
								ctx.context.internalAdapter,
								trialEndQueues,
								ctx.context.adapter,
								ctx.context.version,
							);
							const converted =
								await ctx.context.internalAdapter.findSubscriptionById(
									subscription.id,
								);
							return ctx.json(converted ?? subscription, { status: 200 });
						}

						return ctx.json(subscription, { status: 200 });
					},
				);
			} catch (error) {
				if (error instanceof UnchangedSubscription) {
					const unchanged =
						(await ctx.context.internalAdapter.findSubscriptionById(id)) ??
						error.subscription;
					if (
						proration_behavior === "ALWAYS_INVOICE" &&
						unchanged.collection_method === "CHARGE_AUTOMATICALLY"
					) {
						await runWithClock(
							await resolveRowClock(
								ctx.context.internalAdapter,
								unchanged.test_clock_id,
							),
							() =>
								runPostCommitEffects(ctx, {
									scope: "subscription.update",
									task: () =>
										startSubscriptionProrationAutoCharge(
											ctx,
											unchanged.id,
											new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
										),
								}),
						);
					}
					return ctx.json(unchanged, { status: 200 });
				}
				const normalizedError = mapSubscriptionRouteError(error);

				emitSubscriptionFailure(ctx, {
					type: "subscription.update_failed",
					route,
					startedAt,
					error: normalizedError,
					subscriptionId: id,
					input: ctx.body,
				});
				throw normalizedError;
			}
		},
	);
export const cancelSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions/:id/cancel",
		{
			method: "POST",
			operationId: "cancelSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionRetrieveRequestSchema,
			body: subscriptionCancelRequestSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionCancelRequest,
				},
				openapi: openapi({
					summary: "Cancel a subscription",
					tags: ["Subscriptions"],
					description:
						"Cancel a subscription. By default, cancels at the end of the current billing period. Set cancel_at_period_end to false to cancel immediately. " +
						"An immediate cancel after the period end and before the renewal runs ends the subscription at the period end.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										cancel_at_period_end: {
											type: "boolean",
											default: true,
											description:
												"If true, the subscription remains active until the end of the current period. If false, cancels immediately.",
										},
										prorate: {
											type: "boolean",
											default: true,
											description:
												"If canceling immediately, credit the unused portion of the current period. A period invoice still in draft is reduced to the used part and finalized in the same request. A paid period invoice credits the closing invoice, up to the amount paid net of refunds plus any proration credit applied to it, and the part the closing invoice cannot absorb goes to the customer's balance. The cancel is refused when the period invoice is open, uncollectible or void, or when a proration invoice for the period is unpaid.",
										},
										refund: {
											type: "boolean",
											default: false,
											description:
												"With cancel_at_period_end: false and prorate: true, refunds the unused part of the current period to the M-PESA payments that paid for it, up to the amount paid net of refunds, instead of crediting it to the closing invoice and the customer's balance. A partial M-PESA refund rounds down to whole shillings; the remainder goes to the customer's balance. The response lists each refund in proration_refund.",
										},
									},
								},
								example: {
									cancel_at_period_end: true,
									prorate: true,
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Subscription canceled successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/SubscriptionCancelResponse",
									},
									example: {
										...subscriptionExample,
										status: "CANCELED",
										canceled_at: 1757500000,
										ended_at: 1757500000,
										updated_at: 1757500000,
										proration_credit: {
											invoice_id: "in_01923f3a-7c2e-7000-8000-000000000040",
											invoice_number: "INV-000124",
											amount: 120000,
											currency: PUBLISHED_CURRENCY,
										},
										proration_refund: null,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, or its proration credit cannot be applied",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_TOTAL_NEGATIVE",
											"PRORATION_CREDIT_NOT_SUPPORTED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Subscription not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Subscription is already canceled, changed status while it was being canceled, its unpaid invoice has a payment in progress, or refund: true found no paid cash for the current period to refund",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_STATUS_TRANSITION",
										"PAYMENT_IN_PROGRESS",
										"PRORATION_REFUND_NOT_AVAILABLE",
										"SUBSCRIPTION_ALREADY_CANCELED",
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
			const route = "/subscriptions/:id/cancel";
			const { id } = ctx.params;
			const { cancel_at_period_end, prorate, refund } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findSubscriptionById(id);
				if (!existing) {
					throw new ApiError(
						`No subscription found with id: '${id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionSubscription(existing.status as SubscriptionStatus, {
							type: "CANCEL",
						});

						if (
							cancel_at_period_end &&
							!SCHEDULED_CANCEL_SOURCES.includes(
								existing.status as SubscriptionStatus,
							)
						) {
							throw new ApiError(
								`Subscription '${id}' is '${existing.status}' and can only be canceled immediately`,
								"INVALID_STATUS_TRANSITION",
								409,
								{ status: existing.status },
							);
						}

						let prorationCredit: SubscriptionProrationCredit | null = null;
						let voidedInvoices: VoidedInvoice[] = [];
						const finalizedInvoices: InvoiceResponse[] = [];
						const finalizedInvoiceEvents: EventResponse[] = [];
						const chargeQueues =
							!cancel_at_period_end &&
							prorate &&
							existing.collection_method === "CHARGE_AUTOMATICALLY" &&
							existing.status !== SubscriptionStatus.TRIALING &&
							existing.status !== SubscriptionStatus.INCOMPLETE
								? requireSubscriptionQueues(ctx)
								: null;
						let balanceEffects: CustomerBalanceEffectsInput[] = [];
						let canceledSchedule: RecordedScheduleChange | null = null;
						let prorationRefund: SubscriptionProrationRefund | null = null;
						const createdRefunds: Array<{
							refund: RefundResponse;
							event: EventResponse;
						}> = [];
						const refundQueues = refund ? requireSubscriptionQueues(ctx) : null;

						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction:
									existing.status === SubscriptionStatus.INCOMPLETE ||
									(!cancel_at_period_end &&
										existing.status !== SubscriptionStatus.TRIALING),
								execute: async () => {
									await ctx.context.internalAdapter.lockSubscription(id);
									await emitSubscriptionStateChanged(ctx, existing.customer_id);
									const canceled =
										await ctx.context.internalAdapter.cancelSubscription(
											id,
											{ cancel_at_period_end, prorate, refund },
											{
												apiVersion: ctx.context.version,
												requestId: ctx.context.requestId,
											},
										);

									if (!canceled) {
										throw new ApiError(
											`Subscription '${id}' changed status concurrently and can no longer be canceled`,
											"INVALID_STATUS_TRANSITION",
											409,
										);
									}

									const {
										proration_credit,
										proration_refund,
										balance_effects,
										...subscription
									} = canceled;
									prorationCredit = proration_credit;
									prorationRefund = proration_refund;
									balanceEffects = balance_effects ? [balance_effects] : [];

									const credited = proration_credit
										? await ctx.context.internalAdapter.findInvoiceById(
												stripPrefix(proration_credit.invoice_id),
											)
										: null;
									if (credited?.status === InvoiceStatus.DRAFT) {
										const invoiceId = stripPrefix(credited.id);
										const finalizeBalance: InvoiceFinalizationBalance = {
											apiVersion: ctx.context.version,
											requestId: ctx.context.requestId,
											events: [],
										};
										const finalized =
											await ctx.context.internalAdapter.finalizeInvoice(
												invoiceId,
												undefined,
												{ balance: finalizeBalance },
											);
										if (finalizeBalance.events.length > 0) {
											balanceEffects.push({ events: finalizeBalance.events });
										}
										if (!finalized) {
											throw new ApiError(
												`Invoice '${credited.id}' left DRAFT status concurrently and can no longer be finalized`,
												"INVALID_STATUS_TRANSITION",
												409,
											);
										}
										finalizedInvoices.push(finalized);
										for (const type of finalized.status === InvoiceStatus.PAID
											? [EventsEnum.INVOICE_FINALIZED, EventsEnum.INVOICE_PAID]
											: [EventsEnum.INVOICE_FINALIZED]) {
											finalizedInvoiceEvents.push(
												await ctx.context.internalAdapter.createEvent({
													type,
													data: { invoice: finalized },
													object_type: "invoice",
													object_id: invoiceId,
													api_version: ctx.context.version,
													request_id: ctx.context.requestId,
													idempotency_key: generateEventIdempotencyKey(
														type,
														invoiceId,
													),
												}),
											);
										}
									}

									if (subscription.status === SubscriptionStatus.CANCELED) {
										canceledSchedule = await cancelPendingSubscriptionSchedule(
											ctx.context.internalAdapter,
											id,
											{
												apiVersion: ctx.context.version,
												requestId: ctx.context.requestId,
											},
										);
									}

									if (existing.status === SubscriptionStatus.INCOMPLETE) {
										voidedInvoices =
											await voidSubscriptionInvoicesInTransaction(
												ctx.context.internalAdapter,
												id,
												{
													apiVersion: ctx.context.version,
													requestId: ctx.context.requestId,
													audit: {
														actor_type: AuditActor.API,
														...getSubscriptionAuditContext(
															ctx,
															ctx.context.version,
														),
													},
												},
											);
									}
									return subscription;
								},

								event: (subscription) =>
									subscription.status === SubscriptionStatus.CANCELED
										? {
												type: EventsEnum.SUBSCRIPTION_CANCELED,
												data: { subscription },
												object_type: "subscription",
												object_id: id,
												api_version: ctx.context.version,
												request_id: ctx.context.requestId,
												idempotency_key: subscriptionEndedEventIdempotencyKey(
													id,
													subscription.ended_at,
												),
											}
										: {
												type: EventsEnum.SUBSCRIPTION_UPDATED,
												data: {
													subscription,
													previous_attributes: {
														cancel_at_period_end: existing.cancel_at_period_end,
														canceled_at: existing.canceled_at,
														cancel_at: existing.cancel_at,
													},
												},
												object_type: "subscription",
												object_id: id,
												api_version: ctx.context.version,
												request_id: ctx.context.requestId,
												idempotency_key: generateEventIdempotencyKey(
													EventsEnum.SUBSCRIPTION_UPDATED,
													id,
												),
											},
								afterEvent: async ({ result: subscription, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: id,
										changes: {
											before: {
												status: existing.status,
											},
											after: {
												status: subscription.status,
												cancel_at_period_end: subscription.cancel_at_period_end,
												canceled_at: subscription.canceled_at,
											},
										},
										...getSubscriptionAuditContext(ctx, event.api_version),
									});
									for (const created of prorationRefund?.refunds ?? []) {
										const refundRow =
											await ctx.context.internalAdapter.findRefundById(
												stripPrefix(created.id),
											);
										if (!refundRow) {
											throw new Error(`Refund ${created.id} not found`);
										}
										const refundEvent =
											await ctx.context.internalAdapter.createEvent({
												type: EventsEnum.REFUND_CREATED,
												data: { refund: refundRow },
												object_type: "refund",
												object_id: refundRow.id,
												api_version: event.api_version,
												request_id: ctx.context.requestId,
												idempotency_key: generateEventIdempotencyKey(
													EventsEnum.REFUND_CREATED,
													refundRow.id,
												),
											});
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.CREATE,
											actor_type: AuditActor.API,
											object_type: "refund",
											object_id: refundRow.id,
											changes: { after: refundRow },
											...getSubscriptionAuditContext(ctx, event.api_version),
										});
										createdRefunds.push({
											refund: refundRow,
											event: refundEvent,
										});
									}
								},
							},
						);

						const apiEvent = requireSubscriptionApiEvent(
							getSubscriptionApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription.cancel",
							task: async () => {
								const ended = result.status === SubscriptionStatus.CANCELED;
								emitEvent(ctx.context, {
									type: ended
										? "subscription.canceled"
										: "subscription.updated",
									data: buildEventData({
										domain: "subscription",
										action: ended ? "canceled" : "updated",
										resource: result,
										request: getSubscriptionRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
											cancelAtPeriodEnd: cancel_at_period_end,
											prorate,
											refund,
										},
									}),
								});
							},
						});

						if (canceledSchedule) {
							const change: RecordedScheduleChange = canceledSchedule;
							await runPostCommitEffects(ctx, {
								event: change.event,
								scope: "subscription_schedule.canceled.subscription_ended",
								task: async () => {
									emitEvent(ctx.context, {
										type: "subscription_schedule.canceled",
										data: buildEventData({
											domain: "subscription_schedule",
											action: "canceled",
											resource: change.schedule,
											request: getSubscriptionRequestMeta(
												ctx,
												route,
												startedAt,
												200,
											),
											apiEvent: getSubscriptionApiEventMeta(change.event),
											related: { subscription: { id } },
										}),
									});
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription_schedule",
										object_id: change.schedule.id,
										changes: {
											before: change.previous,
											after: change.schedule,
										},
										...getSubscriptionAuditContext(
											ctx,
											change.event.api_version ?? ctx.context.version,
										),
									});
								},
							});
						}

						for (const voided of voidedInvoices) {
							await runVoidedInvoiceEffects(ctx.context, voided);
						}

						for (const invoiceEvent of finalizedInvoiceEvents) {
							await runPostCommitEffects(ctx, {
								event: invoiceEvent,
								scope: "subscription.cancel.invoice_finalized",
							});
						}
						const [finalizedInvoice] = finalizedInvoices;
						if (
							finalizedInvoice?.status === InvoiceStatus.OPEN &&
							finalizedInvoice.auto_advance &&
							finalizedInvoice.collection_method === "CHARGE_AUTOMATICALLY"
						) {
							await runPostCommitEffects(ctx, {
								scope: "subscription.cancel.invoice_auto_charge",
								task: () =>
									enqueueInvoiceAutoCharge(
										chargeQueues ?? requireSubscriptionQueues(ctx),
										{ invoice_id: finalizedInvoice.id },
									),
							});
						}
						if (finalizedInvoice) {
							await runPostCommitEffects(ctx, {
								scope: "subscription.cancel.invoice_finalized_email",
								task: () =>
									enqueueInvoiceFinalizedEmail(
										ctx.context,
										ctx.context.internalAdapter,
										requireSubscriptionQueues(ctx),
										finalizedInvoice,
									),
							});
						}
						for (const effects of balanceEffects) {
							await runCustomerBalanceEffects(ctx.context, effects);
						}

						if (result.status === "CANCELED") {
							await revokeBenefitsForScope(ctx.context, {
								customerId: existing.customer_id,
								subscriptionId: existing.id,
							});
						}

						for (const created of createdRefunds) {
							await runPostCommitEffects(ctx, {
								event: created.event,
								scope: "subscription.cancel.refund",
								task: async () => {
									await enqueueRefundSendJob(
										refundQueues ?? requireSubscriptionQueues(ctx),
										{
											refund_id: created.refund.id,
										},
									);
									emitEvent(ctx.context, {
										type: "refund.created",
										data: buildEventData({
											domain: "refund",
											action: "created",
											resource: created.refund,
											request: getSubscriptionRequestMeta(
												ctx,
												route,
												startedAt,
												200,
											),
											related: { subscriptionId: id },
										}),
									});
								},
							});
						}

						return ctx.json(
							{
								...result,
								proration_credit: prorationCredit,
								proration_refund: prorationRefund,
							},
							{ status: 200 },
						);
					},
				);
			} catch (error) {
				const normalizedError = mapSubscriptionRouteError(error);

				emitSubscriptionFailure(ctx, {
					type: "subscription.cancel_failed",
					route,
					startedAt,
					error: normalizedError,
					subscriptionId: id,
					input: ctx.body,
				});
				throw normalizedError;
			}
		},
	);
export const pauseSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions/:id/pause",
		{
			method: "POST",
			operationId: "pauseSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionRetrieveRequestSchema,
			body: subscriptionPauseRequestSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionPauseRequest,
				},
				openapi: openapi({
					summary: "Pause a subscription",
					tags: ["Subscriptions"],
					description:
						"Pause an active subscription. Optionally schedule automatic resumption and control how pending draft/open invoices are handled. " +
						"A pause after the period end and before the renewal runs starts at the period end.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										resumes_at: {
											type: "integer",
											description:
												"Unix timestamp, in the future, when the subscription resumes on its own, without proration. If omitted, the subscription stays paused until manually resumed.",
										},
										pause_behavior: {
											type: "string",
											enum: ["KEEP_AS_DRAFT", "VOID", "MARK_UNCOLLECTIBLE"],
											default: "KEEP_AS_DRAFT",
											description:
												"KEEP_AS_DRAFT leaves invoices as they are and holds their finalization and collection until the subscription resumes. VOID voids draft and open invoices and cancels their live payment intents. MARK_UNCOLLECTIBLE marks open invoices uncollectible.",
										},
									},
								},
								example: {
									resumes_at: 1758968400,
									pause_behavior: "KEEP_AS_DRAFT",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Subscription paused successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Subscription",
									},
									example: {
										...subscriptionExample,
										status: "PAUSED",
										paused_at: 1756293600,
										resumes_at: 1758968400,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Invalid request, or resumes_at in the past",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON", "RESUMES_AT_IN_PAST"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Subscription not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The subscription is already paused or canceled, changed concurrently, or a payment for one of its invoices is in progress",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_STATUS_TRANSITION",
										"PAYMENT_IN_PROGRESS",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_ALREADY_PAUSED",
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
			const route = "/subscriptions/:id/pause";
			const { id } = ctx.params;
			const { resumes_at, pause_behavior } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findSubscriptionById(id);

				if (!existing) {
					throw new ApiError(
						`No subscription found with id: '${id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						if (resumes_at !== undefined && resumes_at <= nowUnix()) {
							throw new ApiError(
								"resumes_at must be in the future",
								"RESUMES_AT_IN_PAST",
								400,
							);
						}

						transitionSubscription(existing.status as SubscriptionStatus, {
							type: "PAUSE",
						});

						const {
							result,
							event,
							afterEvent: invoiceChanges,
						} = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction:
									pause_behavior !== PauseBehavior.KEEP_AS_DRAFT,
								execute: async () => {
									const subscription =
										await ctx.context.internalAdapter.pauseSubscription(id, {
											resumes_at,
										});

									if (!subscription) {
										throw new ApiError(
											`Subscription '${id}' changed status concurrently and can no longer be paused`,
											"INVALID_STATUS_TRANSITION",
											409,
										);
									}

									await emitSubscriptionStateChanged(
										ctx,
										subscription.customer_id,
									);
									return subscription;
								},
								event: (subscription) => ({
									type: EventsEnum.SUBSCRIPTION_PAUSED,
									data: { subscription },
									object_type: "subscription",
									object_id: id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.SUBSCRIPTION_PAUSED,
										id,
									),
								}),
								afterEvent: async ({ result: subscription, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: id,
										changes: {
											before: {
												status: existing.status,
												paused_at: existing.paused_at,
												resumes_at: existing.resumes_at,
											},
											after: {
												status: subscription.status,
												paused_at: subscription.paused_at,
												resumes_at: subscription.resumes_at,
											},
										},
										...getSubscriptionAuditContext(ctx, event.api_version),
									});

									const writer = {
										apiVersion: event.api_version,
										requestId: ctx.context.requestId,
										audit: {
											actor_type: AuditActor.API,
											...getSubscriptionAuditContext(ctx, event.api_version),
										},
									};
									return {
										voided:
											pause_behavior === PauseBehavior.VOID
												? await voidSubscriptionInvoicesInTransaction(
														ctx.context.internalAdapter,
														id,
														writer,
													)
												: [],
										uncollectible:
											pause_behavior === PauseBehavior.MARK_UNCOLLECTIBLE
												? await markSubscriptionInvoicesUncollectibleInTransaction(
														ctx.context.internalAdapter,
														id,
														writer,
													)
												: [],
									};
								},
							},
						);

						const apiEvent = requireSubscriptionApiEvent(
							getSubscriptionApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription.pause",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription.paused",
									data: buildEventData({
										domain: "subscription",
										action: "paused",
										resource: result,
										request: getSubscriptionRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
											pauseBehavior: pause_behavior,
											resumesAt: resumes_at ?? null,
										},
									}),
								});
							},
						});

						for (const voided of invoiceChanges?.voided ?? []) {
							await runVoidedInvoiceEffects(ctx.context, voided);
						}
						for (const marked of invoiceChanges?.uncollectible ?? []) {
							await runUncollectibleInvoiceEffects(ctx.context, marked);
						}

						try {
							await revokeBenefitsForScope(ctx.context, {
								customerId: existing.customer_id,
								subscriptionId: existing.id,
								meterCredits: "keep",
							});
						} catch (error) {
							ctx.context.logger.error(
								error instanceof Error ? error : new Error(String(error)),
								{
									details: {
										operation: "benefit_revoke_after_pause_failed",
										subscriptionId: existing.id,
									},
								},
							);
						}

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitSubscriptionFailure(ctx, {
					type: "subscription.pause_failed",
					route,
					startedAt,
					error,
					subscriptionId: id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);
export const resumeSubscription = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions/:id/resume",
		{
			method: "POST",
			operationId: "resumeSubscription",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionRetrieveRequestSchema,
			body: subscriptionResumeRequestSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionResumeRequest,
				},
				openapi: openapi({
					summary: "Resume a subscription",
					tags: ["Subscriptions"],
					description:
						"Resume a paused subscription. Only paused subscriptions can be resumed. A subscription resumed before its trial_end returns to TRIALING; otherwise it returns to ACTIVE.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										proration_behavior: {
											type: "string",
											enum: ["CREATE_PRORATIONS", "NONE", "ALWAYS_INVOICE"],
											description:
												"How to handle the resumed portion of the current billing period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once.",
										},
									},
								},
								example: {
									proration_behavior: "CREATE_PRORATIONS",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Subscription resumed successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Subscription",
									},
									example: {
										...subscriptionExample,
										status: "ACTIVE",
										paused_at: null,
										resumes_at: null,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, or the proration charge is invalid or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_TOTAL_NEGATIVE",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Subscription not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The subscription is not paused, is canceled, or changed concurrently",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_STATUS_TRANSITION",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_NOT_PAUSED",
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
			const route = "/subscriptions/:id/resume";
			const { id } = ctx.params;
			const { proration_behavior } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findSubscriptionById(id);

				if (!existing) {
					throw new ApiError(
						`No subscription found with id: '${id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionSubscription(existing.status as SubscriptionStatus, {
							type: "RESUME",
						});

						let finalizedInvoices: FinalizedInvoice[] = [];
						const { result: resumed, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction:
									existing.current_period_end <= nowUnix() &&
									!existing.cancel_at_period_end,
								execute: async () => {
									await ctx.context.internalAdapter.lockSubscription(id);
									await emitSubscriptionStateChanged(ctx, existing.customer_id);
									const outcome = await resumeSubscriptionInTransaction(
										ctx.context.internalAdapter,
										id,
										proration_behavior,
										{
											apiVersion: ctx.context.version,
											requestId: ctx.context.requestId,
											audit: {
												actor_type: AuditActor.API,
												...getSubscriptionAuditContext(
													ctx,
													ctx.context.version,
												),
											},
										},
									);

									if (!outcome) {
										throw new ApiError(
											`Subscription '${id}' changed status concurrently and can no longer be resumed`,
											"INVALID_STATUS_TRANSITION",
											409,
										);
									}

									return outcome;
								},
								event: ({ subscription }) => ({
									type: EventsEnum.SUBSCRIPTION_RESUMED,
									data: { subscription },
									object_type: "subscription",
									object_id: id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.SUBSCRIPTION_RESUMED,
										id,
									),
								}),
								afterEvent: async ({ result: { subscription }, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: id,
										changes: {
											before: {
												status: existing.status,
												paused_at: existing.paused_at,
												resumes_at: existing.resumes_at,
											},
											after: {
												status: subscription.status,
												paused_at: subscription.paused_at,
												resumes_at: subscription.resumes_at,
											},
										},
										...getSubscriptionAuditContext(ctx, event.api_version),
									});
									if (proration_behavior === "ALWAYS_INVOICE") {
										finalizedInvoices = await finalizeSubscriptionDrafts(
											ctx,
											id,
											SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
										);
									}
								},
							},
						);
						const result = resumed.subscription;

						const apiEvent = requireSubscriptionApiEvent(
							getSubscriptionApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription.resume",
							task: async () => {
								if (
									proration_behavior === "ALWAYS_INVOICE" &&
									result.collection_method === "CHARGE_AUTOMATICALLY"
								) {
									await startSubscriptionProrationAutoCharge(
										ctx,
										result.id,
										new Set([SUBSCRIPTION_PRORATION_RESUME_PURPOSE]),
									);
								}

								emitEvent(ctx.context, {
									type: "subscription.resumed",
									data: buildEventData({
										domain: "subscription",
										action: "resumed",
										resource: result,
										request: getSubscriptionRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
											prorationBehavior: proration_behavior ?? null,
										},
									}),
								});
							},
						});
						await runFinalizedInvoiceEffects(ctx.context, finalizedInvoices);

						try {
							await syncSubscriptionBenefits(ctx.context, {
								customerId: existing.customer_id,
								subscriptionId: existing.id,
							});
						} catch (error) {
							ctx.context.logger.error(
								error instanceof Error ? error : new Error(String(error)),
								{
									details: {
										operation: "benefit_sync_after_resume_failed",
										subscriptionId: existing.id,
									},
								},
							);
						}

						const itemSwap = resumed.itemSwap;
						if (itemSwap) {
							await runPostCommitEffects(ctx, {
								event: itemSwap.event,
								scope: "subscription.updated.schedule.resume",
								task: async () => {
									emitEvent(ctx.context, {
										type: "subscription.updated",
										data: buildEventData({
											domain: "subscription",
											action: "updated",
											resource: itemSwap.result,
											request: getSubscriptionRequestMeta(
												ctx,
												route,
												startedAt,
												200,
											),
											apiEvent: getSubscriptionApiEventMeta(itemSwap.event),
											details: {
												previousAttributes: { items: existing.items },
											},
										}),
									});
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription",
										object_id: id,
										changes: {
											before: { items: existing.items },
											after: { items: itemSwap.result.items },
										},
										...getSubscriptionAuditContext(
											ctx,
											itemSwap.event.api_version ?? ctx.context.version,
										),
									});
								},
							});
						}

						const scheduleChange = resumed.scheduleChange;
						if (scheduleChange) {
							await runPostCommitEffects(ctx, {
								event: scheduleChange.event,
								scope: "subscription_schedule.resume",
								task: async () => {
									emitEvent(ctx.context, {
										type: scheduleChange.event.type,
										data: buildEventData({
											domain: "subscription_schedule",
											action: scheduleChange.event.type.replace(
												/^subscription_schedule\./,
												"",
											),
											resource: scheduleChange.schedule,
											request: getSubscriptionRequestMeta(
												ctx,
												route,
												startedAt,
												200,
											),
											apiEvent: getSubscriptionApiEventMeta(
												scheduleChange.event,
											),
											related: { subscription: { id } },
										}),
									});
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription_schedule",
										object_id: scheduleChange.schedule.id,
										changes: {
											before: scheduleChange.previous,
											after: scheduleChange.schedule,
										},
										...getSubscriptionAuditContext(
											ctx,
											scheduleChange.event.api_version ?? ctx.context.version,
										),
									});
								},
							});
							if (scheduleChange.outcome !== "failed") {
								try {
									await syncSubscriptionBenefits(ctx.context, {
										customerId: result.customer_id,
										subscriptionId: result.id,
									});
								} catch (error) {
									ctx.context.logger.error(
										error instanceof Error ? error : new Error(String(error)),
										{
											details: {
												operation: "benefit_sync_after_scheduled_change_failed",
												subscriptionId: result.id,
											},
										},
									);
								}
							}
						}

						await runPostCommitEffects(ctx, {
							scope: "subscription.resume.billing",
							task: async () => {
								const queues = requireSubscriptionQueues(ctx);
								await startRestartedPeriod(ctx.context, queues, resumed);
								await requeueHeldCollection(
									ctx.context.internalAdapter,
									queues,
									result.id,
									apiEvent.id,
								);
							},
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitSubscriptionFailure(ctx, {
					type: "subscription.resume_failed",
					route,
					startedAt,
					error,
					subscriptionId: id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);
export const listSubscriptions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscriptions",
		{
			method: "GET",
			operationId: "listSubscriptions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: subscriptionListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List subscriptions",
					tags: ["Subscriptions"],
					description:
						"List all subscriptions, with optional filtering by customer and status.",
					parameters: [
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
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("sub"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("sub"),
							description: endingBeforeDescription,
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus", {
								description: "Filter by customer.",
							}),
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: [
									"ACTIVE",
									"TRIALING",
									"PAST_DUE",
									"PAUSED",
									"CANCELED",
									"INCOMPLETE",
									"INCOMPLETE_EXPIRED",
									"UNPAID",
								],
								description: "Filter by subscription status.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of subscriptions",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: {
													$ref: "#/components/schemas/Subscription",
												},
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [subscriptionExample],
										has_more: false,
										url: "/api/billing/subscriptions",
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
			const route = "/subscriptions";
			const { limit, starting_after, ending_before, customer_id, status } =
				ctx.query;

			try {
				const subscriptions =
					await ctx.context.internalAdapter.listSubscriptions(
						limit,
						starting_after,
						ending_before,
						{ customer_id, status: status as SubscriptionStatus },
					);

				emitEvent(ctx.context, {
					type: "subscription.listed",
					data: buildEventData({
						domain: "subscription",
						action: "listed",
						request: getSubscriptionRequestMeta(ctx, route, startedAt, 200),
						details: {
							filters: {
								customer_id,
								status: status ?? null,
								limit,
								starting_after,
								ending_before,
							},
							summary: {
								count: subscriptions.data.length,
								hasMore: subscriptions.has_more,
							},
						},
					}),
				});

				return ctx.json(subscriptions, { status: 200 });
			} catch (error) {
				emitSubscriptionFailure(ctx, {
					type: "subscription.list_failed",
					route,
					startedAt,
					error,
					input: {
						customer_id,
						status: status ?? undefined,
						limit,
						starting_after,
						ending_before,
					},
				});
				throw error;
			}
		},
	);
