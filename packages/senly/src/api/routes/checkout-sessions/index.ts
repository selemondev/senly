import { createHash } from "node:crypto";

import {
	ApiError,
	CHECKOUT_PROMPT_PENDING_GUIDANCE,
	CHECKOUT_SESSION_NOT_PAYABLE_REASONS,
	customerPaymentMessage,
	IdempotencyKeyRequiredError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { GENERIC_CUSTOMER_PAYMENT_MESSAGE } from "@senly/errors/shared";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	type Currency,
	EventsEnum,
	parseCurrency,
	PaymentIntentStatus,
	Price,
	SubscriptionStatus,
	toKenyanPhoneNumber,
} from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	type BetterCallOpenAPISchema,
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
	type SenlyOpenAPIMediaType,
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
import { replayedBody } from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { readTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import {
	withCheckoutChargeSnapshot,
	withoutCheckoutChargeSnapshot,
} from "@/core/checkout/charge-snapshot";
import {
	checkoutRefusal,
	closedSessionRefusal,
	expireOpenCheckoutSession,
	isCheckoutSessionOpen,
} from "@/core/checkout/expire-session";
import { completeCheckoutWithoutPayment } from "@/core/checkout/free-checkout";
import {
	consumePromotionCodeAttempt,
	releasePromotionCodeAttempt,
} from "@/core/checkout/promotion-code-attempts";
import {
	type CheckoutDiscountInput,
	findSessionDiscounts,
	priceCheckoutLines,
	resolveCheckoutDiscounts,
} from "@/core/checkout/session-discount";
import {
	CheckoutSubscriptionSuperseded,
	findCheckoutSubscriptionInvoiceDue,
	grantCheckoutSubscriptionBenefits,
	runCheckoutSubscriptionEffects,
	startCheckoutSubscription,
} from "@/core/checkout/subscription-checkout";
import { withSupersededPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import { switchCheckoutSessionCurrency } from "@/core/checkout/switch-currency";
import { createCheckoutSessionRecord } from "@/core/checkout/visitor-session";
import { now, nowUnix, realClock, runWithClock } from "@/core/context/clock";
import { internalMetadataOf } from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { requireDiscountAmountsIn } from "@/core/discounts/currency-options";
import {
	refuseDiscountsPastLimit,
	resolveDiscountStacking,
} from "@/core/discounts/stack";
import { MAX_STACKED_DISCOUNTS_LIMIT } from "@/core/discounts/stack-limit";
import { additionalSessionDiscountsColumn } from "@/core/discounts/stored-stack";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import {
	type CanceledInvoicePaymentIntent,
	cancelUnsentPaymentIntentInTransaction,
	IN_FLIGHT_PAYMENT_INTENT_STATUSES,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import { lineTaxCalculator } from "@/core/ledger/tax-allocation";
import {
	isLivePaymentAttempt,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	confirmAccount,
	prepareConfirmRoute,
	resolveConfirm,
	type WirePaymentMethod,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import {
	isOnAmountStep,
	refuseAmountOffStep,
} from "@/core/payments/money-scale";
import { filterBuyerPaymentOptions } from "@/core/payments/observe/network-availability";
import type { PaymentRoute } from "@/core/payments/payment-method-router";
import {
	paymentErrorSource,
	type PaymentErrorRegistry,
} from "@/core/payments/provider-errors";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import { hasStkStatusCheckEnded } from "@/core/payments/stk-status-check";
import {
	priceAvailability,
	priceNotActiveError,
	refuseUnsellablePrice,
} from "@/core/prices/availability";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import { scheduleAttemptExpireJob } from "@/core/queue/queues/jobs";
import type {
	BuyerReportTransactionRequest,
	CheckoutSessionApplyDiscountRequest,
	CheckoutSessionCreateRequest,
	CheckoutSessionPublicResponse,
	CheckoutSessionResponse,
	DiscountResponse,
} from "@/core/schemas";
import {
	buyerReportTransactionRequestSchema,
	CheckoutSessionApplyDiscountRequestSchema,
	CheckoutSessionCreateRequestSchema,
	CheckoutSessionExpireRequestSchema,
	CheckoutSessionListRequestSchema,
	CheckoutSessionRetrieveRequestSchema,
	CheckoutSessionSwitchCurrencyRequestSchema,
	checkoutSessionLineItemListRequestSchema,
	MAX_CHECKOUT_SESSION_LINE_ITEMS,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	CheckoutSessionLineAmount,
	InternalAdapter,
	PaymentContext,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { subscriptionTrialDays } from "@/core/utils/trial";

import { createPaymentEndpoint } from "../..";
import {
	buildBuyerPaymentOptions,
	BUYER_ATTEMPT_POLL_LIMIT,
	buyerAttemptResponse,
	type BuyerPayRequestBody,
	enforceAttemptRateLimit,
	extractBuyerPayPhone,
	hashBuyerToken,
	latestBuyerAttemptForIntent,
	parseExplicitBuyerPaymentMethod,
	reportBuyerTransaction,
	runWithOptionalBuyerIdempotency,
} from "../pay/buyer-views";
import {
	checkoutPaymentDescription,
	isPaymentAttemptOpen,
	liveReferenceState,
	paymentPromptLimitResponse,
	refusePromptOnOtherPhone,
	requirePaymentPhoneNumber,
	requirePayQueues,
	RETRYABLE_PRIOR_INTENT_STATUSES,
	supersedeEndedPrompt,
} from "../pay/link-payment";

const checkoutSessionExample = {
	id: "cs_01923f3a-7c2e-7000-8000-000000000060",
	object: "checkout_session",
	mode: "PAYMENT",
	currency: PUBLISHED_CURRENCY,
	alternate_currencies: [],
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	customer_email: "amina.wanjiru@example.co.ke",
	public_token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	checkout_link: {
		token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		path: "/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	},
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	payment_intent_id: null,
	subscription_id: null,
	test_clock_id: null,
	line_items: [
		{
			id: 1,
			object: "checkout_session_line_item",
			session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			quantity: 1,
			created_at: 1756290000,
		},
	],
	expires_at: 1756376400,
	metadata: {},
	created_at: 1756290000,
	updated_at: null,
	completed_at: null,
};

const checkoutSessionPublicExample = {
	id: "cs_01923f3a-7c2e-7000-8000-000000000060",
	object: "checkout_session",
	mode: "PAYMENT",
	public_token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	checkout_link: {
		token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		path: "/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	},
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	subscription_id: null,
	line_items: [
		{
			id: 1,
			object: "checkout_session_line_item",
			session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			quantity: 2,
			created_at: 1756290000,
			description: "Field guide to Kenyan birds",
			unit_amount: 150_000,
			amount: 300_000,
			tax_amount: 48_000,
		},
	],
	currency: PUBLISHED_CURRENCY,
	alternate_currencies: [],
	amount_subtotal: 300_000,
	amount_tax: 48_000,
	amount_total: 348_000,
	expires_at: 1756376400,
	created_at: 1756290000,
	updated_at: null,
	completed_at: null,
	payment: null,
};

const checkoutRefusalContextOpenApi: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		reason: {
			type: "string",
			enum: [...CHECKOUT_SESSION_NOT_PAYABLE_REASONS],
		},
		expired_at: {
			type: "integer",
			description: "Unix time the session expired, for reason expired",
		},
		phone: {
			type: "string",
			description:
				"The phone holding the open prompt, masked as 07••••3813, for PAYMENT_IN_PROGRESS",
		},
	},
};

const checkoutSessionErrorResponse = (
	description: string,
	codes: string[],
	context?: BetterCallOpenAPISchema,
) => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: context
				? errorSchema("invalid_request_error", codes, { context })
				: errorSchema("invalid_request_error", codes),
		},
	},
});

class PaymentAttemptSuperseded extends Error {}

const changedPromotionCodeRefusal = () =>
	new ApiError(
		"The checkout session's promotion code changed while the payment was starting; read the session again and pay.",
		"CHECKOUT_SESSION_CHANGED",
		409,
	);

const changedCurrencyRefusal = () =>
	new ApiError(
		"The checkout session's currency changed while the payment was starting; read the session again and pay.",
		"CHECKOUT_SESSION_CHANGED",
		409,
	);

const discountStackKey = (
	session: Pick<CheckoutSessionResponse, "discounts">,
) => session.discounts.map((entry) => entry.discount_id).join(",");

const refuseChangedPromotionCode = (
	read: Pick<CheckoutSessionResponse, "discounts" | "payment_intent_id">,
	current: Pick<CheckoutSessionResponse, "discounts" | "payment_intent_id">,
) => {
	if (
		current.payment_intent_id === read.payment_intent_id &&
		discountStackKey(current) !== discountStackKey(read)
	) {
		throw changedPromotionCodeRefusal();
	}
};

const linesChargedAtCheckout = (
	session: { mode: string; trial_period_days: number | null },
	lines: readonly CheckoutSessionLineAmount[],
): CheckoutSessionLineAmount[] => {
	const startsTrial =
		session.mode === CheckoutSessionMode.SUBSCRIPTION &&
		subscriptionTrialDays(session.trial_period_days, lines) > 0;
	return lines.map((line) =>
		startsTrial || line.type === Price.METERED
			? { ...line, price_amount: 0, amount: 0, tax_amount: 0 }
			: line,
	);
};

const priceSession = async (
	context: Pick<PaymentContext, "adapter" | "internalAdapter" | "options">,
	session: {
		id: string;
		mode: string;
		customer_id: string;
		discounts: CheckoutSessionResponse["discounts"];
		trial_period_days: number | null;
	},
	currency?: Currency,
) => {
	const lines = linesChargedAtCheckout(
		session,
		await context.internalAdapter.priceCheckoutSessionLineItems(
			session.id,
			currency,
		),
	);
	const sessionDiscounts = await findSessionDiscounts(
		context.internalAdapter,
		session,
	);
	const sessionCurrency = lines[0]?.currency;
	const { findOne } = getAdapterOperations(context.adapter);
	const resolvedDiscounts: CheckoutDiscountInput["discount"][] = [];
	const eligibleDiscounts: Array<
		CheckoutDiscountInput & { eligible: boolean[] }
	> = [];
	for (const entry of sessionDiscounts) {
		let effectiveDiscount = entry.discount;
		if (sessionCurrency) {
			const storedDiscount = await findOne("discounts", [
				{ field: "id", value: stripPrefix(entry.discount.id) },
			]);
			if (storedDiscount) {
				const resolved = await requireDiscountAmountsIn(
					context.adapter,
					storedDiscount,
					sessionCurrency,
				);
				effectiveDiscount = {
					...entry.discount,
					percent_off: resolved.percent_off,
					amount_off: resolved.amount_off,
					currency: resolved.currency ? parseCurrency(resolved.currency) : null,
					minimum_amount: resolved.minimum_amount,
					maximum_discount_amount: resolved.maximum_discount_amount,
				};
			}
		}
		const applicability = await resolveDiscountApplicability(context.adapter, {
			discount_id: entry.discount.id,
			customer_id: session.customer_id,
			items: lines.map((line) => ({
				price_id: line.price_id,
				product_id: line.product_id,
			})),
			include_deleted: true,
		});
		resolvedDiscounts.push(effectiveDiscount);
		eligibleDiscounts.push({
			...entry,
			discount: effectiveDiscount,
			eligible: applicability.eligible,
		});
	}
	return {
		discounts: resolvedDiscounts,
		totals: priceCheckoutLines(lines, eligibleDiscounts, {
			lineTax: lineTaxCalculator(context.options),
			customerId: session.customer_id,
			stacking: resolveDiscountStacking(context.options).stacking,
		}),
	};
};

const buildPublicSession = async (
	context: Pick<
		PaymentContext,
		"adapter" | "internalAdapter" | "options" | "paymentRegistry"
	>,
	session: CheckoutSessionResponse,
): Promise<CheckoutSessionPublicResponse> => {
	const { totals, discounts } = await priceSession(context, session);
	const currencies = new Set(totals.lines.map((line) => line.currency));
	const currency =
		currencies.size === 1 ? (totals.lines[0]?.currency ?? null) : null;
	return {
		id: session.id,
		object: session.object,
		mode: session.mode,
		public_token: session.public_token,
		status: session.status,
		url: session.url,
		checkout_link: session.checkout_link,
		success_url: session.success_url,
		cancel_url: session.cancel_url,
		subscription_id: session.subscription_id,
		allow_promotion_codes: session.allow_promotion_codes,
		trial_period_days: session.trial_period_days,
		line_items: session.line_items.map((item, index) => {
			const line = totals.lines[index];
			if (!line || line.price_id !== item.price_id) {
				throw new Error(
					`Checkout session ${session.id} line ${item.id} was not priced`,
				);
			}
			return {
				...item,
				description: line.description,
				unit_amount: line.unit_amount,
				amount: line.amount,
				discount_amount: line.discount_amount,
				tax_amount: line.tax_amount,
			};
		}),
		currency,
		alternate_currencies: session.alternate_currencies,
		amount_subtotal: totals.subtotal,
		amount_discount: totals.discount,
		amount_tax: totals.tax,
		amount_total: totals.total,
		discounts: totals.discounts.flatMap((applied) => {
			const found = discounts.find((entry) => entry.id === applied.discount_id);
			return found
				? [
						{
							code: found.code,
							name: found.name,
							type: found.type,
							percent_off: found.percent_off,
							amount_off: found.amount_off,
							amount: applied.amount,
						},
					]
				: [];
		}),
		discount: discounts[0]
			? {
					code: discounts[0].code,
					name: discounts[0].name,
					type: discounts[0].type,
					percent_off: discounts[0].percent_off,
					amount_off: discounts[0].amount_off,
				}
			: null,
		expires_at: session.expires_at,
		created_at: session.created_at,
		updated_at: session.updated_at,
		completed_at: session.completed_at,
		payment: await findPublicPayment(
			context.internalAdapter,
			context.paymentRegistry,
			session.payment_intent_id,
		),
	};
};

const findPublicPayment = async (
	internalAdapter: InternalAdapter,
	paymentRegistry: PaymentErrorRegistry,
	paymentIntentId: string | null,
): Promise<CheckoutSessionPublicResponse["payment"]> => {
	if (!paymentIntentId) return null;
	const intent = await internalAdapter.findPaymentIntentById(paymentIntentId);
	if (!intent) return null;
	const hasFailedAttempt =
		intent.status === PaymentIntentStatus.REQUIRES_CONFIRMATION &&
		intent.latest_attempt?.status === "FAILED";
	if (
		!RETRYABLE_PRIOR_INTENT_STATUSES.has(intent.status) &&
		!hasFailedAttempt
	) {
		return { status: intent.status, failure_code: null, failure_message: null };
	}
	const failureCode = intent.latest_attempt?.last_error?.code ?? null;
	const provider =
		(await internalAdapter.findPaymentIntentPayer(intent.id))?.provider ??
		"DARAJA";
	return {
		status: hasFailedAttempt ? PaymentIntentStatus.FAILED : intent.status,
		failure_code: failureCode,
		failure_message:
			failureCode === null
				? GENERIC_CUSTOMER_PAYMENT_MESSAGE
				: customerPaymentMessage(
						failureCode,
						paymentErrorSource(paymentRegistry, {
							provider,
							network: intent.latest_attempt?.network,
						}),
					),
	};
};

export const createCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions",
		{
			method: "POST",
			operationId: "createCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: CheckoutSessionCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as CheckoutSessionCreateRequest,
				},
				openapi: openapi({
					summary: "Create a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Create a new checkout session. A checkout session represents a single payment or subscription setup flow for a customer.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										mode: {
											type: "string",
											enum: ["PAYMENT", "SUBSCRIPTION"],
											description:
												"The mode of the checkout session. 'PAYMENT' for one-time purchases, 'SUBSCRIPTION' for recurring billing.",
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description:
												"Optional currency for the checkout session. Defaults to the currency shared by all line item prices.",
										},
										customer_id: publicIdOpenApi("cus", {
											description:
												"The customer for this session. Pass exactly one of customer_id or customer_email.",
										}),
										customer_email: {
											type: "string",
											format: "email",
											description:
												"The buyer's email for a guest checkout. Each session creates a new customer with this email, even when another customer already has it; pass customer_id to buy as an existing customer. When the session expires, the guest customer is deleted if it has no payment and no other session.",
										},
										customer_name: {
											type: "string",
											description:
												"The buyer's name, used when a guest checkout creates the customer.",
										},
										success_url: {
											type: "string",
											description:
												"App-relative path to redirect to after successful payment.",
											example: "/billing/success",
										},
										cancel_url: {
											type: "string",
											description:
												"App-relative path to redirect to if the customer cancels.",
											example: "/billing/cancel",
										},
										line_items: {
											type: "array",
											minItems: 1,
											maxItems: MAX_CHECKOUT_SESSION_LINE_ITEMS,
											items: {
												type: "object",
												properties: {
													price_id: publicIdOpenApi("price", {
														description: "The ID of the price to charge.",
													}),
													quantity: {
														type: "integer",
														minimum: 1,
														description: "The quantity of the line item.",
													},
												},
												required: ["price_id", "quantity"],
											},
											description: "The line items the customer is purchasing.",
										},
										payment_method_id: publicIdOpenApi("pm", {
											description:
												"Optional default payment method for the session.",
										}),
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
											description: "Arbitrary key-value pairs.",
										},
										checkout: {
											type: "object",
											description:
												"Builds a checkout link on the merchant's own site. The link is base_url, then path, then '/', then the session's public_token: base_url 'https://shop.example.co.ke' with no path gives 'https://shop.example.co.ke/checkout/cs_pub_…'. The session's url and checkout_link hold the result.",
											properties: {
												base_url: {
													type: "string",
													format: "uri",
													description:
														"The merchant URL the link starts with. Its query string, fragment and trailing slashes are dropped, and its path is kept: 'https://shop.example.co.ke/store/' gives links under 'https://shop.example.co.ke/store/checkout/'.",
												},
												path: {
													type: "string",
													description:
														"The route on the merchant site that shows the checkout page, placed between base_url and the public token. Defaults to '/checkout'. '/' puts the token straight after base_url.",
												},
											},
											required: ["base_url"],
										},
										trial_period_days: {
											type: "integer",
											minimum: 1,
											maximum: 730,
											description:
												"Trial days for the subscription a SUBSCRIPTION session starts, in place of the first price's trial. A session with a trial completes without a payment.",
										},
										days_until_due: {
											type: "integer",
											minimum: 1,
											description:
												"Days until invoice due date for a SEND_INVOICE subscription started from a SUBSCRIPTION checkout session. Defaults to 7.",
										},
										allow_promotion_codes: {
											type: "boolean",
											description:
												"Lets the buyer apply a promotion code with POST /checkout/sessions/public/{token}/discount. Defaults to false.",
										},
										expires_in_minutes: {
											type: "integer",
											minimum: 5,
											maximum: 10080,
											description:
												"Minutes the session stays open, from 5 to 10,080. Defaults to 1,440 (1 day). The response's expires_at shows the end time.",
										},
										discounts: {
											type: "array",
											maxItems: MAX_STACKED_DISCOUNTS_LIMIT,
											items: {
												type: "object",
												properties: {
													discount_id: publicIdOpenApi("di", {
														description: "The discount the session applies.",
													}),
												},
												required: ["discount_id"],
											},
											description:
												"Discounts applied to the session from the start, in the order they apply. The instance option discounts.maxStacked sets how many are accepted (default 1) and discounts.stacking sets whether they add together or only the largest applies.",
										},
									},
									required: ["mode", "success_url", "cancel_url", "line_items"],
								},
								example: {
									mode: "PAYMENT",
									customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
									success_url: "/checkout/success",
									cancel_url: "/checkout/cancel",
									line_items: [
										{
											price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
											quantity: 1,
										},
									],
									checkout: {
										base_url: "https://pay.example.co.ke",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Checkout session created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: checkoutSessionExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body or Idempotency-Key, no line items, a price or product that is inactive, or a price of the wrong type",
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
											"LINE_ITEMS_REQUIRED",
											"PAYMENT_METHOD_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_TYPE_MISMATCH",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"CURRENCY_MISMATCH",
											"CHECKOUT_SESSION_TRIAL_NOT_ALLOWED",
											"CHECKOUT_SESSION_CUSTOMER_REQUIRED",
											"INVALID_AMOUNT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer or price not found",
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
								"A price appears twice in a SUBSCRIPTION session, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
											"IDEMPOTENCY_IN_PROGRESS",
											"IDEMPOTENCY_OWNERSHIP_LOST",
											"IDEMPOTENCY_RECORD_EXPIRED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description:
								"Idempotency key reused with a different request, or more discounts than discounts.maxStacked allows",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
										"DISCOUNT_STACK_LIMIT_EXCEEDED",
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
			const {
				mode,
				currency,
				customer_id,
				customer_email,
				customer_name,
				success_url,
				cancel_url,
				line_items,
				payment_method_id,
				metadata,
				checkout,
				trial_period_days,
				days_until_due,
				allow_promotion_codes,
				expires_in_minutes,
				discounts,
			} = ctx.body;

			const idempotencyKey = readIdempotencyKey(ctx) ?? "";
			const scopeSubject =
				customer_id ??
				(customer_email == null
					? undefined
					: createHash("sha256")
							.update(customer_email.toLowerCase())
							.digest("hex"));
			const idempotencyScope = `checkout_session.create:${scopeSubject}`;
			if (!idempotencyKey) {
				throw new IdempotencyKeyRequiredError(idempotencyScope);
			}

			const requestHashes = idempotencyRequestHashes({
				mode,
				currency: currency ?? null,
				customer_id: customer_id ?? null,
				customer_email: customer_email ?? null,
				customer_name: customer_name ?? null,
				success_url,
				cancel_url,
				line_items,
				payment_method_id: payment_method_id ?? null,
				metadata: metadata ?? null,
				checkout: checkout ?? null,
				trial_period_days: trial_period_days ?? null,
				days_until_due: days_until_due ?? null,
				allow_promotion_codes: allow_promotion_codes ?? false,
				expires_in_minutes: expires_in_minutes ?? null,
				discounts: discounts ?? null,
			});

			const replay = await findIdempotencyReplay(ctx.context, {
				scope: idempotencyScope,
				key: idempotencyKey,
				...requestHashes,
			});
			if (replay) {
				return ctx.json(
					replayedBody<CheckoutSessionResponse>(replay.response),
					{
						status: replay.responseStatus ?? 201,
					},
				);
			}

			if (trial_period_days && mode !== CheckoutSessionMode.SUBSCRIPTION) {
				throw new ApiError(
					"trial_period_days applies only to SUBSCRIPTION checkout sessions",
					"CHECKOUT_SESSION_TRIAL_NOT_ALLOWED",
					400,
					{ param: "trial_period_days" },
				);
			}
			if (
				days_until_due !== undefined &&
				mode !== CheckoutSessionMode.SUBSCRIPTION
			) {
				throw new ApiError(
					"days_until_due applies only to SUBSCRIPTION checkout sessions",
					"VALIDATION_ERROR",
					400,
					{ param: "days_until_due" },
				);
			}
			if (payment_method_id && !customer_id) {
				throw new ApiError(
					"payment_method_id needs customer_id",
					"CHECKOUT_SESSION_CUSTOMER_REQUIRED",
					400,
					{ param: "payment_method_id" },
				);
			}

			const presetDiscountIds = (discounts ?? []).map(
				(entry) => entry.discount_id,
			);
			refuseDiscountsPastLimit(
				presetDiscountIds,
				resolveDiscountStacking(ctx.context.options),
				"discounts",
			);
			for (const presetDiscountId of presetDiscountIds) {
				const discount =
					await ctx.context.internalAdapter.findDiscountById(presetDiscountId);
				if (!discount) {
					throw new ApiError(
						`No discount found with id: '${presetDiscountId}'`,
						"DISCOUNT_NOT_FOUND",
						404,
						{ param: "discounts" },
					);
				}
			}

			const existingCustomer = customer_id
				? await ctx.context.internalAdapter.findCustomerById(customer_id)
				: null;

			if (customer_id && !existingCustomer) {
				throw new ApiError(
					`No customer found with id: '${customer_id}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					existingCustomer?.test_clock_id ?? null,
				),
				async () => {
					const subscriptionPrices = new Set<string>();
					let subscriptionCadence: string | null = null;
					let implicitCurrency: Currency | null = null;
					let sessionCurrency: Currency | null = currency ?? null;
					for (const item of line_items ?? []) {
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

						if (
							mode === CheckoutSessionMode.PAYMENT &&
							price.type !== "ONE_TIME"
						) {
							throw new ApiError(
								`Price '${item.price_id}' is recurring but session mode is 'PAYMENT'. Use mode 'SUBSCRIPTION' for recurring prices.`,
								"PRICE_TYPE_MISMATCH",
								400,
							);
						}

						if (
							mode === CheckoutSessionMode.SUBSCRIPTION &&
							!["RECURRING", "METERED"].includes(price.type)
						) {
							throw new ApiError(
								`Price '${item.price_id}' has no recurring billing cadence. Use mode 'PAYMENT' for one-time prices.`,
								"PRICE_TYPE_MISMATCH",
								400,
							);
						}
						if (mode === CheckoutSessionMode.SUBSCRIPTION) {
							const cadence = `${price.billing_interval}:${price.billing_interval_count}`;
							if (subscriptionCadence && subscriptionCadence !== cadence) {
								throw new ApiError(
									"Every price in a SUBSCRIPTION checkout session needs the same billing interval",
									"PRICE_BILLING_INTERVAL_MISMATCH",
									400,
									{ param: "line_items" },
								);
							}
							subscriptionCadence = cadence;
							if (subscriptionPrices.has(price.id)) {
								throw new ApiError(
									`Price '${item.price_id}' appears more than once; set its quantity instead`,
									"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
									409,
									{ param: "line_items", price_id: item.price_id },
								);
							}
							subscriptionPrices.add(price.id);
						}
						if (currency === undefined) {
							if (
								implicitCurrency !== null &&
								implicitCurrency !== price.currency
							) {
								throw new ApiError(
									`Price '${item.price_id}' uses currency ${price.currency}, which does not match ${implicitCurrency}; pass currency explicitly or use prices in the same currency.`,
									"CURRENCY_MISMATCH",
									400,
									{ param: "line_items", currency: price.currency },
								);
							}
							implicitCurrency = price.currency;
						}
						const targetCurrency = sessionCurrency ?? price.currency;
						sessionCurrency = targetCurrency;
						const resolved = await findPriceAmountIn(
							ctx.context.adapter,
							price.id,
							targetCurrency,
						);
						if (!resolved) {
							throw new ApiError(
								`Price '${item.price_id}' has no amount configured for currency ${targetCurrency}.`,
								"CURRENCY_MISMATCH",
								400,
								{ param: "line_items", currency: targetCurrency },
							);
						}
					}
					if (!line_items || sessionCurrency === null) {
						throw new ApiError(
							"At least one line item is required",
							"LINE_ITEMS_REQUIRED",
							400,
						);
					}

					for (const presetDiscountId of presetDiscountIds) {
						const storedDiscount = await getAdapterOperations(
							ctx.context.adapter,
						).findOne("discounts", [
							{ field: "id", value: stripPrefix(presetDiscountId) },
							{ field: "deleted", value: false },
						]);
						if (storedDiscount) {
							await requireDiscountAmountsIn(
								ctx.context.adapter,
								storedDiscount,
								sessionCurrency,
							);
						}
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

						if (paymentMethod.customer_id !== customer_id) {
							throw new ApiError(
								`Payment method '${payment_method_id}' does not belong to customer '${customer_id}'`,
								"PAYMENT_METHOD_MISMATCH",
								400,
							);
						}
					}

					const idempotency = await claimIdempotencyRecord(ctx.context, {
						scope: idempotencyScope,
						key: idempotencyKey,
						...requestHashes,
					});

					if (idempotency.kind === "replay") {
						return ctx.json(
							replayedBody<CheckoutSessionResponse>(idempotency.response),
							{
								status: idempotency.responseStatus ?? 201,
							},
						);
					}

					const session = await createCheckoutSessionRecord(
						ctx,
						{
							mode,
							buyer: existingCustomer
								? { customer: existingCustomer }
								: {
										guest: {
											email: customer_email as string,
											name: customer_name ?? null,
										},
									},
							line_items,
							currency: sessionCurrency,
							success_url,
							cancel_url,
							checkout,
							payment_method_id,
							allow_promotion_codes: allow_promotion_codes ?? false,
							trial_period_days: trial_period_days ?? null,
							days_until_due: days_until_due ?? null,
							expires_in_minutes: expires_in_minutes ?? null,
							discount_id: presetDiscountIds[0] ?? null,
							additional_discount_ids: presetDiscountIds.slice(1),
							payment_link_id: null,
							metadata: metadata ?? {},
						},
						async (created) => {
							if (mode === CheckoutSessionMode.PAYMENT) {
								const router = ctx.context.paymentRegistry.router();
								const { totals } = await priceSession(ctx.context, created);
								const chargeCurrency =
									totals.lines[0]?.currency ?? sessionCurrency;
								const rules = router.amountRules(chargeCurrency);
								let payableElsewhere = false;
								if (!isOnAmountStep(totals.total, rules.step)) {
									for (const alternate of created.alternate_currencies) {
										const priced = await priceSession(
											ctx.context,
											created,
											alternate,
										);
										if (
											isOnAmountStep(
												priced.totals.total,
												router.amountRules(alternate).step,
											)
										) {
											payableElsewhere = true;
											break;
										}
									}
								}
								if (!payableElsewhere) {
									refuseAmountOffStep(
										totals.total,
										chargeCurrency,
										rules,
										"amount_total",
										"line_items",
									);
								}
							}
							await completeIdempotencyRecord(ctx.context, {
								recordId: idempotency.recordId,
								lockToken: idempotency.lockToken,
								responseBody: created,
								responseStatus: 201,
							});
						},
					).catch(async (error: unknown) => {
						throw await settleIdempotencyFailure(ctx.context, {
							recordId: idempotency.recordId,
							lockToken: idempotency.lockToken,
							error,
							requestId: ctx.context.requestId,
						});
					});

					return ctx.json(session, { status: 201 });
				},
			);
		},
	);
export const retrieveCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id",
		{
			method: "GET",
			operationId: "retrieveCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: CheckoutSessionRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a checkout session",
					tags: ["Checkout Sessions"],
					description: "Retrieve a checkout session by its ID.",
					responses: {
						"200": {
							description: "Checkout session retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: checkoutSessionExample,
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
							description: "Checkout session not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CHECKOUT_SESSION_NOT_FOUND",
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
			const { id } = ctx.params;

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!session) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			return ctx.json(session, { status: 200 });
		},
	);
export const retrieveCheckoutSessionByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token",
		{
			method: "GET",
			operationId: "retrieveCheckoutSessionByPublicToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a session by token",
					tags: ["Checkout Sessions"],
					description:
						"Retrieve a checkout session by its public token, for the merchant's checkout page. Each line shows the product name, unit price, quantity, line total and product tax. amount_total is the amount POST /checkout/sessions/public/{token}/pay charges. The customer, payment intent and metadata are not returned.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: {
								type: "string",
							},
						},
					],
					responses: {
						"200": {
							description: "Checkout session retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSessionPublicViewResponse",
									},
									example: checkoutSessionPublicExample,
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Checkout session not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CHECKOUT_SESSION_NOT_FOUND",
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
			const { token } = ctx.params;

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionByPublicToken(
					token,
				);

			if (!session) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					session.test_clock_id,
				),
				async () => {
					if (!isCheckoutSessionOpen(session)) {
						return ctx.json(
							{
								object: "checkout_session" as const,
								status:
									session.status === CheckoutSessionStatus.COMPLETE
										? ("COMPLETE" as const)
										: ("EXPIRED" as const),
							},
							{ status: 200 },
						);
					}
					return ctx.json(await buildPublicSession(ctx.context, session), {
						status: 200,
					});
				},
			);
		},
	);

export const retrieveCheckoutSessionPaymentOptionsByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/payment_options",
		{
			method: "GET",
			operationId: "retrieveCheckoutSessionPaymentOptionsByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve payment options for a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Return the buyer-safe payment methods available for an open checkout session along with its authoritative totals and currency.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": {
							description: "Payment options retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerPaymentOptionsResponse",
									},
								},
							},
						},
						"403": originForbiddenResponse,
						"404": checkoutSessionErrorResponse("Checkout session not found", [
							"CHECKOUT_SESSION_NOT_FOUND",
						]),
						"410": checkoutSessionErrorResponse(
							"The session is already paid, expired or no longer open; context.reason names which",
							["CHECKOUT_SESSION_NOT_PAYABLE"],
							checkoutRefusalContextOpenApi,
						),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const session =
				await ctx.context.internalAdapter.findCheckoutSessionByPublicToken(
					ctx.params.token,
				);
			if (!session) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					session.test_clock_id,
				),
				async () => {
					if (!isCheckoutSessionOpen(session)) {
						throw closedSessionRefusal(session);
					}
					const { totals } = await priceSession(ctx.context, session);
					const currency =
						totals.lines[0]?.currency ?? session.currency ?? PUBLISHED_CURRENCY;
					const router = ctx.context.paymentRegistry.router();
					const testClock = Boolean(session.test_clock_id);
					const options = await filterBuyerPaymentOptions(
						ctx.context,
						router,
						buildBuyerPaymentOptions(
							router,
							{
								currency,
								alternateCurrencies: session.alternate_currencies,
								testClock,
							},
							{
								walletConnectProjectId:
									ctx.context.options.walletConnectProjectId,
								payWithReference:
									session.mode !== CheckoutSessionMode.SUBSCRIPTION,
							},
						),
						{ testClock },
					);
					return ctx.json(
						{
							object: "payment_options" as const,
							currency,
							amount_subtotal: totals.subtotal,
							amount_discount: totals.discount,
							amount_tax: totals.tax,
							amount_total: totals.total,
							line_items: totals.lines.map((line) => ({
								price_id: line.price_id,
								description: line.description,
								quantity: line.quantity,
								unit_amount: line.unit_amount,
								amount: line.amount,
								discount_amount: line.discount_amount,
								tax_amount: line.tax_amount,
							})),
							options,
						},
						{ status: 200 },
					);
				},
			);
		},
	);

export const retrieveCheckoutSessionAttemptByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/attempt",
		{
			method: "GET",
			operationId: "retrieveCheckoutSessionAttemptByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve the latest payment attempt for a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Return the buyer-safe view of the latest payment attempt for a checkout session token. Sends an ETag header and answers 304 Not Modified when If-None-Match matches.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": {
							description: "Payment attempt view retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerAttemptViewResponse",
									},
								},
							},
						},
						"304": {
							description: "Attempt view has not changed since the ETag",
							headers: { ...commonHeaders },
						},
						"403": originForbiddenResponse,
						"404": checkoutSessionErrorResponse("Checkout session not found", [
							"CHECKOUT_SESSION_NOT_FOUND",
						]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const session =
				await ctx.context.internalAdapter.findCheckoutSessionByPublicToken(
					ctx.params.token,
				);
			if (!session) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					session.test_clock_id,
				),
				async () => {
					const { record, view } = await latestBuyerAttemptForIntent(
						ctx.context,
						session.payment_intent_id,
						{ testClock: Boolean(session.test_clock_id) },
					);
					await enforceAttemptRateLimit(
						ctx,
						"buyer_attempt_poll",
						record?.id ?? `cs:${session.id}`,
						BUYER_ATTEMPT_POLL_LIMIT,
					);
					return buyerAttemptResponse(ctx.request, view);
				},
			);
		},
	);

export const reportCheckoutSessionTransactionByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/attempt/report_transaction",
		{
			method: "POST",
			operationId: "reportCheckoutSessionTransactionByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: buyerReportTransactionRequestSchema,
			metadata: {
				public: true,
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BuyerReportTransactionRequest },
				openapi: openapi({
					summary:
						"Report a transaction reference for a checkout session attempt",
					tags: ["Checkout Sessions"],
					description:
						"Accept a buyer-supplied transaction reference to trigger verification against a live attempt. Always returns 202 without disclosing whether a transaction matched.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"202": {
							description: "Transaction report accepted",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerReportTransactionResponse",
									},
								},
							},
						},
						"400": checkoutSessionErrorResponse("Invalid request body", [
							"VALIDATION_ERROR",
							"INVALID_JSON",
						]),
						"403": originForbiddenResponse,
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const session =
				await ctx.context.internalAdapter.findCheckoutSessionByPublicToken(
					ctx.params.token,
				);
			const result = await reportBuyerTransaction(ctx, {
				bucketKey: session
					? `cs:${session.id}`
					: `cs:tok:${hashBuyerToken(ctx.params.token)}`,
				paymentIntentId: session?.payment_intent_id ?? null,
				attemptId: ctx.body.attempt_id,
				txId: ctx.body.tx_id,
				payerAddress: ctx.body.payer_address,
			});
			return ctx.json(result, { status: 202 });
		},
	);

const normalizeRoutePhone = (route: PaymentRoute): string | null =>
	route.network.payer.type === "phone" && route.payer !== null
		? (toKenyanPhoneNumber(route.payer) ?? route.payer)
		: null;

const buyerPaymentMethodOpenApiSchema = {
	oneOf: [
		{
			type: "object",
			properties: {
				type: { type: "string", enum: ["mobile_money"] },
				network: { type: "string" },
				phone: {
					type: "string",
					description:
						"Payer's phone number for an approval prompt. Leave it out to pay by paybill instead: payment_attempt.pay_with_reference then holds the paybill number, the account reference, the amount and the expiry. A subscription session needs a phone.",
				},
			},
			required: ["type", "network"],
		},
		{
			type: "object",
			properties: {
				type: { type: "string", enum: ["stablecoin"] },
				network: { type: "string" },
				asset: { type: "string" },
			},
			required: ["type", "network", "asset"],
		},
		{
			type: "object",
			properties: {
				id: { type: "string" },
			},
			required: ["id"],
		},
	],
};

const checkoutSessionPayRequestBody = {
	content: {
		"application/json": {
			schema: {
				type: "object",
				properties: {
					payment_method: {
						...buyerPaymentMethodOpenApiSchema,
						description: "Payment method selection for this checkout session.",
					},
					selection: {
						...buyerPaymentMethodOpenApiSchema,
						description: "Alias for payment_method used by Checkout clients.",
					},
					phone_number: {
						type: "string",
						description:
							"Legacy mobile money phone number when payment_method and selection are omitted.",
					},
				},
			},
		},
	},
} satisfies { content: { "application/json": SenlyOpenAPIMediaType } };

export const payCheckoutSessionByPublicToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/pay",
		{
			method: "POST",
			operationId: "payCheckoutSessionByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			metadata: {
				public: true,
				$Infer: {
					// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
					body: {} as BuyerPayRequestBody,
				},
				openapi: openapi({
					summary: "Pay a session by token",
					tags: ["Checkout Sessions"],
					description:
						"Start a payment for an open checkout session by its public token using a mobile money prompt, stablecoin transfer, or saved payment method. A PAYMENT session charges its one-time prices; a SUBSCRIPTION session charges the first period of its recurring prices, starts the subscription when the payment succeeds and pays its first invoice with it. The amount is the line totals minus the session discount plus product tax. A session with a price that was archived or deactivated after it opened answers 400 PRICE_NOT_ACTIVE and sends no prompt. A session that a discount or a trial brings to 0 completes at once without a payment.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
						idempotencyKeyParameter(false),
					],
					requestBody: checkoutSessionPayRequestBody,
					responses: {
						"202": {
							description:
								"Payment attempt started, or a prompt from the same phone is already in progress; poll the attempt endpoint",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_attempt"] },
											status: { type: "string", enum: ["pending"] },
											checkout_session_status: {
												type: "string",
												enum: ["OPEN"],
											},
											payment_attempt: {
												type: "object",
												nullable: true,
												description:
													"Buyer-safe view of the latest payment attempt.",
											},
										},
										required: [
											"object",
											"status",
											"checkout_session_status",
											"payment_attempt",
										],
									},
									example: {
										object: "payment_attempt",
										status: "pending",
										checkout_session_status: "OPEN",
										payment_attempt: null,
									},
								},
							},
						},
						"200": {
							description:
								"Nothing to pay: a discount or a trial brings the session to KES 0, so the session completed without a payment",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_attempt"] },
											status: { type: "string", enum: ["not_required"] },
											checkout_session_status: {
												type: "string",
												enum: ["COMPLETE"],
											},
										},
										required: ["object", "status", "checkout_session_status"],
									},
									example: {
										object: "payment_attempt",
										status: "not_required",
										checkout_session_status: "COMPLETE",
									},
								},
							},
						},
						"400": checkoutSessionErrorResponse(
							"Invalid phone number, a price no longer on sale, a price the session mode cannot charge, nothing to pay, an amount not in whole shillings or above the M-PESA limit, or a payment method inactive on this server",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"PRICE_NOT_ACTIVE",
								"CHECKOUT_SESSION_NOT_PAYABLE",
								"INVALID_AMOUNT",
								"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
								"PAYMENT_METHOD_INACTIVE",
							],
							checkoutRefusalContextOpenApi,
						),
						"403": originForbiddenResponse,
						"404": checkoutSessionErrorResponse("Checkout session not found", [
							"CHECKOUT_SESSION_NOT_FOUND",
						]),
						"409": checkoutSessionErrorResponse(
							"The session belongs to an agent order, a prompt is already waiting on another phone, or the session changed while the payment was starting",
							[
								"CHECKOUT_SESSION_NOT_PAYABLE",
								"CHECKOUT_SESSION_CHANGED",
								"PAYMENT_IN_PROGRESS",
								"PAYMENT_INTENT_ALREADY_PROCESSING",
								"CHECKOUT_SUBSCRIPTION_NOT_STARTABLE",
							],
							checkoutRefusalContextOpenApi,
						),
						"410": checkoutSessionErrorResponse(
							"The session is already paid, expired or no longer open; context.reason names which",
							["CHECKOUT_SESSION_NOT_PAYABLE"],
							checkoutRefusalContextOpenApi,
						),
						"415": unsupportedMediaTypeResponse,
						"422": checkoutSessionErrorResponse(
							"The session's promotion code reached its redemption limit or is no longer valid",
							["DISCOUNT_NOT_APPLICABLE"],
						),
						"429": paymentPromptLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const explicitMethod = parseExplicitBuyerPaymentMethod(ctx.body);
			const isStablecoinSelection =
				explicitMethod !== null &&
				"type" in explicitMethod &&
				explicitMethod.type === "stablecoin";
			const isSavedSelection =
				explicitMethod !== null && "id" in explicitMethod;
			const payByReference =
				explicitMethod !== null &&
				"type" in explicitMethod &&
				explicitMethod.type === "mobile_money" &&
				explicitMethod.phone === undefined;
			const phonePayload = extractBuyerPayPhone(ctx.body);
			const { internalAdapter } = ctx.context;

			const session =
				await internalAdapter.findCheckoutSessionByPublicToken(token);

			if (!session) {
				if (!isStablecoinSelection && !isSavedSelection && !payByReference) {
					requirePaymentPhoneNumber(phonePayload);
				}
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			type CheckoutSessionPayResponse =
				| {
						object: "payment_attempt";
						status: "not_required";
						checkout_session_status: "COMPLETE";
				  }
				| {
						object: "payment_attempt";
						status: "pending";
						checkout_session_status: "OPEN";
						payment_attempt: Awaited<
							ReturnType<typeof latestBuyerAttemptForIntent>
						>["view"];
				  };
			const sessionClock = await resolveRowClock(
				internalAdapter,
				session.test_clock_id,
			);
			const outcome = await runWithClock(sessionClock, () =>
				runWithOptionalBuyerIdempotency<CheckoutSessionPayResponse>(
					ctx,
					{
						scope: `checkout_session.pay:${session.id}`,
						request: ctx.body ?? {},
						rejectNewClaim: () => {
							if (!isCheckoutSessionOpen(session)) {
								throw closedSessionRefusal(session);
							}
						},
					},
					async (): Promise<{
						body: CheckoutSessionPayResponse;
						status: number;
					}> => {
						const subscriptionUsesPushPrompt =
							session.mode === CheckoutSessionMode.SUBSCRIPTION &&
							currencySupportsPushPrompt(session.currency);
						const requiresRawPhone =
							!isStablecoinSelection &&
							!isSavedSelection &&
							(session.mode === CheckoutSessionMode.SUBSCRIPTION
								? subscriptionUsesPushPrompt
								: !payByReference);
						const phoneNumber = requiresRawPhone
							? requirePaymentPhoneNumber(phonePayload)
							: "";

						if (
							await internalAdapter.findAgentOrderByCheckoutSessionId(
								session.id,
							)
						) {
							throw checkoutRefusal(
								{ reason: "agent_order" },
								"This checkout session belongs to an agent order; the agent order pays it.",
								409,
							);
						}

						if (!isCheckoutSessionOpen(session)) {
							throw closedSessionRefusal(session);
						}

						const pricedLines =
							await internalAdapter.priceCheckoutSessionLineItems(session.id);
						for (const line of pricedLines) {
							const price = await internalAdapter.findPriceById(line.price_id, {
								includeArchived: true,
							});
							if (price && priceAvailability(price) !== "available") {
								throw priceNotActiveError(line.price_id);
							}
						}
						const subscriptionMode =
							session.mode === CheckoutSessionMode.SUBSCRIPTION;
						if (
							pricedLines.some((line) =>
								subscriptionMode
									? line.type === Price.ONE_TIME
									: line.type !== Price.ONE_TIME,
							)
						) {
							throw checkoutRefusal(
								{ reason: "unsupported_price" },
								subscriptionMode
									? "Only recurring and metered prices can start a subscription through a checkout link."
									: "Only one-time prices can be paid through a checkout link.",
								400,
							);
						}
						const lines = linesChargedAtCheckout(session, pricedLines);
						const sessionDiscounts = await findSessionDiscounts(
							internalAdapter,
							session,
						);
						const ownedRedemptionIds = readTrackedDiscountRedemptionIds(
							await internalAdapter.findCheckoutSessionInternalMetadata(
								stripPrefix(session.id),
							),
						);
						const stacking = resolveDiscountStacking(ctx.context.options);
						const {
							net: netAmount,
							tax: taxAmount,
							total: amount,
							discount: discountAmount,
							discounts: appliedDiscounts,
						} = sessionDiscounts.length > 0 &&
						lines.some((line) => line.amount > 0)
							? await resolveCheckoutDiscounts(
									ctx.context.adapter,
									internalAdapter,
									{
										discounts: sessionDiscounts,
										customer_id: session.customer_id,
										subscription_id: session.subscription_id,
										owned_redemption_ids: ownedRedemptionIds,
										lines,
										lineTax: lineTaxCalculator(ctx.context.options),
										stacking,
									},
								)
							: priceCheckoutLines(lines, [], {
									lineTax: lineTaxCalculator(ctx.context.options),
									customerId: session.customer_id,
									stacking: stacking.stacking,
								});
						if (!subscriptionMode && amount <= 0) {
							if (discountAmount <= 0) {
								throw checkoutRefusal(
									{ reason: "nothing_due" },
									"This checkout session has nothing to pay.",
									400,
								);
							}
							const completed = await completeCheckoutWithoutPayment(
								ctx,
								session,
								{ discounts: appliedDiscounts },
							);
							if (!completed) {
								const current = await internalAdapter.findCheckoutSessionById(
									session.id,
								);
								if (
									current?.status === CheckoutSessionStatus.OPEN &&
									current.currency !== session.currency
								) {
									throw changedCurrencyRefusal();
								}
								if (
									current?.status === CheckoutSessionStatus.OPEN &&
									discountStackKey(current) !== discountStackKey(session)
								) {
									throw changedPromotionCodeRefusal();
								}
								throw closedSessionRefusal(current);
							}
							return {
								body: {
									object: "payment_attempt" as const,
									status: "not_required" as const,
									checkout_session_status: "COMPLETE" as const,
								},
								status: 200,
							};
						}

						const checkoutCurrency =
							pricedLines[0]?.currency ?? session.currency;
						if (!subscriptionMode) {
							refuseAmountOffStep(
								amount,
								checkoutCurrency,
								ctx.context.paymentRegistry
									.router()
									.amountRules(checkoutCurrency),
							);
						}
						const assertDarajaActive = () =>
							ctx.context.paymentRegistry.assertActive(
								"DARAJA",
								"buyer",
								session.test_clock_id,
							);
						if (
							!isStablecoinSelection &&
							!isSavedSelection &&
							(!subscriptionMode || (subscriptionUsesPushPrompt && amount > 0))
						) {
							assertDarajaActive();
						}

						const pendingResponse = async (paymentIntentId: string | null) => {
							const { view } = await latestBuyerAttemptForIntent(
								ctx.context,
								paymentIntentId,
								{ testClock: Boolean(session.test_clock_id) },
							);
							return {
								body: {
									object: "payment_attempt" as const,
									status: "pending" as const,
									checkout_session_status: "OPEN" as const,
									payment_attempt: view,
								},
								status: 202,
							};
						};

						const existingPaymentIntent = session.payment_intent_id
							? await internalAdapter.findPaymentIntentById(
									session.payment_intent_id,
								)
							: null;

						const checkedAt = now().getTime();
						const referenceState = existingPaymentIntent
							? await liveReferenceState(
									internalAdapter,
									existingPaymentIntent.id,
									checkedAt,
								)
							: null;
						if (
							existingPaymentIntent &&
							payByReference &&
							referenceState === "usable"
						) {
							return await pendingResponse(existingPaymentIntent.id);
						}
						if (
							existingPaymentIntent &&
							referenceState === null &&
							(await isPaymentAttemptOpen(
								internalAdapter,
								existingPaymentIntent,
								checkedAt,
							))
						) {
							const openRound = await readAttemptRound(
								internalAdapter,
								existingPaymentIntent.id,
							);
							const openAttempt =
								openRound.latest ??
								openRound.attempts.find(isLivePaymentAttempt) ??
								null;
							if (
								isStablecoinSelection ||
								isSavedSelection ||
								payByReference ||
								(openAttempt?.flow === "PAYER_TRANSFER" &&
									isLivePaymentAttempt(openAttempt))
							) {
								throw new ApiError(
									"This checkout session already has a payment attempt in progress.",
									"PAYMENT_INTENT_ALREADY_PROCESSING",
									409,
								);
							}
							await refusePromptOnOtherPhone(
								internalAdapter,
								existingPaymentIntent,
								phoneNumber,
								{
									noun: "checkout session",
									guidance: CHECKOUT_PROMPT_PENDING_GUIDANCE,
								},
							);
							return await pendingResponse(existingPaymentIntent.id);
						}
						if (
							existingPaymentIntent &&
							(await hasStkStatusCheckEnded(
								internalAdapter,
								existingPaymentIntent,
								checkedAt,
							))
						) {
							await supersedeEndedPrompt(ctx, existingPaymentIntent);
						}

						const queues = isStablecoinSelection ? null : requirePayQueues(ctx);

						const confirmRoute = (chargeAmount: number, currency: Currency) => {
							const paymentMethod: WirePaymentMethod =
								explicitMethod !== null
									? "type" in explicitMethod &&
										explicitMethod.type === "mobile_money" &&
										!payByReference
										? { ...explicitMethod, phone: phoneNumber }
										: explicitMethod
									: { provider: "DARAJA", phone: phoneNumber };
							return resolveConfirm(ctx.context, {
								intent: {
									id: null,
									customer_id: session.customer_id,
									amount: chargeAmount,
									currency,
									test_clock_id: session.test_clock_id,
								},
								paymentMethod,
								audience: "buyer",
								prepare: false,
								payWithReference: payByReference,
							});
						};
						let paymentRoute: PaymentRoute;
						let createdPaymentIntent: Awaited<
							ReturnType<typeof internalAdapter.createPaymentIntent>
						>;

						if (subscriptionMode) {
							let subscriptionPhone = phoneNumber;
							if (subscriptionUsesPushPrompt) {
								if (isStablecoinSelection) {
									throw new ApiError(
										SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
										"PAYMENT_METHOD_INACTIVE",
										400,
									);
								}
								if (isSavedSelection) {
									const savedSubRoute = await confirmRoute(
										amount > 0 ? amount : 100,
										parseCurrency(checkoutCurrency),
									);
									if (savedSubRoute.flow !== "PUSH_PROMPT") {
										throw new ApiError(
											SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
											"PAYMENT_METHOD_INACTIVE",
											400,
										);
									}
									subscriptionPhone = normalizeRoutePhone(savedSubRoute) ?? "";
								}
							}
							const writer = {
								apiVersion: ctx.context.version,
								requestId: ctx.context.requestId ?? `checkout:${session.id}`,
								actor: AuditActor.API,
							};
							let subscriptionId = session.subscription_id;
							if (!subscriptionId) {
								try {
									const { result: start } = await atomicStateChange(
										ctx.context.adapter,
										internalAdapter,
										{
											requireTransaction: true,
											execute: async () => {
												const start = await startCheckoutSubscription(
													ctx.context.adapter,
													internalAdapter,
													session,
													{
														phoneNumber: subscriptionPhone,
														writer,
														refuseUnchargeable: confirmRoute,
													},
												);
												if (
													subscriptionUsesPushPrompt &&
													!ctx.context.paymentRegistry.has(
														"DARAJA",
														session.test_clock_id,
													) &&
													(await findCheckoutSubscriptionInvoiceDue(
														internalAdapter,
														start.subscription.id,
													))
												) {
													assertDarajaActive();
												}
												return start;
											},
											event: () => null,
										},
									);
									await runCheckoutSubscriptionEffects(ctx.context, start);
									subscriptionId = start.subscription.id;
								} catch (error) {
									if (!(error instanceof CheckoutSubscriptionSuperseded)) {
										throw error;
									}
									const current = await internalAdapter.findCheckoutSessionById(
										session.id,
									);
									if (current?.status !== CheckoutSessionStatus.OPEN) {
										throw closedSessionRefusal(current);
									}
									if (current.currency !== session.currency) {
										throw changedCurrencyRefusal();
									}
									if (discountStackKey(current) !== discountStackKey(session)) {
										throw changedPromotionCodeRefusal();
									}
									return await pendingResponse(current.payment_intent_id);
								}
							}
							const startedSubscriptionId = subscriptionId;
							type SubscriptionCharge =
								| {
										kind: "complete";
										session: CheckoutSessionResponse | null;
										superseded: CanceledInvoicePaymentIntent[];
								  }
								| {
										kind: "charge";
										paymentIntent: typeof createdPaymentIntent;
										route: PaymentRoute;
										created: boolean;
										superseded: CanceledInvoicePaymentIntent[];
								  };
							let charge: SubscriptionCharge;
							try {
								const { result, event } = await atomicStateChange(
									ctx.context.adapter,
									internalAdapter,
									{
										requireTransaction: true,
										execute: async (): Promise<SubscriptionCharge> => {
											const cancelUnconfirmedSwitchIntent = async (): Promise<
												CanceledInvoicePaymentIntent[]
											> => {
												if (!session.payment_intent_id) return [];
												const prior =
													await internalAdapter.findPaymentIntentById(
														session.payment_intent_id,
													);
												if (
													!prior ||
													prior.invoice_id !== null ||
													prior.status !==
														PaymentIntentStatus.REQUIRES_CONFIRMATION
												) {
													return [];
												}
												const priorAttempts =
													await internalAdapter.lockPaymentAttemptsForIntent(
														prior.id,
													);
												const priorPayer =
													await internalAdapter.findPaymentIntentPayer(
														prior.id,
													);
												if (
													priorAttempts.length > 0 ||
													priorPayer?.phone_number !== null ||
													priorPayer?.provider !== null
												) {
													return [];
												}
												const canceled =
													await cancelUnsentPaymentIntentInTransaction(
														ctx.context,
														prior,
														{
															apiVersion: ctx.context.version,
															requestId: writer.requestId,
															audit: {
																actor_type: AuditActor.API,
																metadata: {
																	request_id: writer.requestId,
																},
															},
														},
														"payment_superseded",
													);
												if (!canceled) return [];
												const priorMeta =
													await internalAdapter.findCheckoutSessionInternalMetadata(
														stripPrefix(session.id),
													);
												await getAdapterOperations(ctx.context.adapter).update(
													"checkout_sessions",
													[
														{
															field: "id",
															value: stripPrefix(session.id),
														},
														{
															field: "payment_intent_id",
															value: stripPrefix(prior.id),
														},
													],
													{
														payment_intent_id: null,
														internal_metadata: withoutCheckoutChargeSnapshot(
															withSupersededPaymentIntent(priorMeta, prior.id),
														),
													},
												);
												return [canceled];
											};
											if (!subscriptionUsesPushPrompt) {
												const superseded =
													await cancelUnconfirmedSwitchIntent();
												const done =
													await internalAdapter.completeOpenCheckoutSession(
														session.id,
														nowUnix(),
														undefined,
														session.currency,
													);
												return {
													kind: "complete",
													session: done,
													superseded,
												};
											}
											const invoice = await findCheckoutSubscriptionInvoiceDue(
												internalAdapter,
												startedSubscriptionId,
											);
											if (!invoice) {
												const started =
													await internalAdapter.findSubscriptionById(
														startedSubscriptionId,
													);
												if (
													started?.status !== SubscriptionStatus.ACTIVE &&
													started?.status !== SubscriptionStatus.TRIALING
												) {
													throw new ApiError(
														"The subscription this checkout session started has ended unpaid; create a new checkout session.",
														"CHECKOUT_SUBSCRIPTION_NOT_STARTABLE",
														409,
													);
												}
												const superseded =
													await cancelUnconfirmedSwitchIntent();
												return {
													kind: "complete",
													session:
														await internalAdapter.completeOpenCheckoutSession(
															session.id,
															nowUnix(),
															undefined,
															session.currency,
														),
													superseded,
												};
											}
											await internalAdapter.lockInvoiceWithOwners(invoice.id);
											const invoiceCurrency = parseCurrency(invoice.currency);
											const route = await confirmRoute(
												invoice.amount_due,
												invoiceCurrency,
											);
											if (route.flow !== "PUSH_PROMPT") {
												throw new ApiError(
													SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE
														.message,
													"PAYMENT_METHOD_INACTIVE",
													400,
												);
											}
											const subRoutePhone =
												normalizeRoutePhone(route) ?? subscriptionPhone;
											const invoiceIntents =
												await internalAdapter.findPaymentIntentsByInvoice(
													invoice.id,
												);
											if (
												invoiceIntents.some((candidate) =>
													IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(
														candidate.status,
													),
												)
											) {
												throw new PaymentAttemptSuperseded();
											}
											const openIntents = invoiceIntents.filter(
												(candidate) =>
													candidate.status ===
													PaymentIntentStatus.REQUIRES_CONFIRMATION,
											);
											let reusable: (typeof openIntents)[number] | undefined;
											const superseded: CanceledInvoicePaymentIntent[] =
												await cancelUnconfirmedSwitchIntent();
											const expectedPaymentIntentId =
												superseded.length > 0
													? null
													: session.payment_intent_id;
											for (const candidate of openIntents) {
												if (
													!reusable &&
													candidate.amount === invoice.amount_due &&
													candidate.currency === invoiceCurrency
												) {
													reusable = candidate;
													continue;
												}
												const canceled =
													await cancelUnsentPaymentIntentInTransaction(
														ctx.context,
														candidate,
														{
															apiVersion: ctx.context.version,
															requestId: writer.requestId,
															audit: {
																actor_type: AuditActor.API,
																metadata: { request_id: writer.requestId },
															},
														},
														"payment_superseded",
													);
												if (!canceled) throw new PaymentAttemptSuperseded();
												superseded.push(canceled);
											}
											const chargedTax = Math.min(
												invoice.tax,
												invoice.amount_due,
											);
											if (reusable) {
												if (subRoutePhone) {
													await internalAdapter.updatePaymentIntent(
														reusable.id,
														{
															phone_number: subRoutePhone,
														},
													);
												}
												if (expectedPaymentIntentId !== reusable.id) {
													const linked =
														await internalAdapter.linkCheckoutSessionPaymentIntent(
															session.id,
															expectedPaymentIntentId,
															session.discounts.map(
																(entry) => entry.discount_id,
															),
															reusable.id,
															{
																payment_intent_id: reusable.id,
																net_amount: invoice.amount_due - chargedTax,
																tax_amount: chargedTax,
																discount_amount: invoice.discount,
															},
															session.currency,
														);
													if (!linked) throw new PaymentAttemptSuperseded();
												} else {
													const currentSession =
														await internalAdapter.findCheckoutSessionById(
															session.id,
														);
													if (
														currentSession?.status !==
															CheckoutSessionStatus.OPEN ||
														currentSession.currency !== session.currency ||
														discountStackKey(currentSession) !==
															discountStackKey(session)
													) {
														throw new PaymentAttemptSuperseded();
													}
												}
												return {
													kind: "charge",
													route,
													created: false,
													superseded,
													paymentIntent:
														(await internalAdapter.findPaymentIntentById(
															reusable.id,
														)) ?? reusable,
												};
											}
											const subIntentInput: Parameters<
												typeof internalAdapter.createPaymentIntent
											>[0] = {
												amount: invoice.amount_due,
												currency: invoiceCurrency,
												customer_id: session.customer_id,
												provider: route.provider,
												description: checkoutPaymentDescription(
													session.id,
													lines,
												),
												metadata: { checkout_session_id: session.id },
											};
											if (subRoutePhone) {
												subIntentInput.phone_number = subRoutePhone;
											}
											const paymentIntent =
												await internalAdapter.createPaymentIntent(
													subIntentInput,
												);
											await getAdapterOperations(ctx.context.adapter).update(
												"payment_intents",
												[
													{
														field: "id",
														value: stripPrefix(paymentIntent.id),
													},
												],
												{
													invoice_id: stripPrefix(invoice.id),
													subscription_id: stripPrefix(startedSubscriptionId),
												},
											);
											const linked =
												await internalAdapter.linkCheckoutSessionPaymentIntent(
													session.id,
													expectedPaymentIntentId,
													session.discounts.map((entry) => entry.discount_id),
													paymentIntent.id,
													{
														payment_intent_id: paymentIntent.id,
														net_amount: invoice.amount_due - chargedTax,
														tax_amount: chargedTax,
														discount_amount: invoice.discount,
													},
													session.currency,
												);
											if (!linked) throw new PaymentAttemptSuperseded();
											return {
												kind: "charge",
												route,
												created: true,
												superseded,
												paymentIntent:
													(await internalAdapter.findPaymentIntentById(
														paymentIntent.id,
													)) ?? paymentIntent,
											};
										},
										event: (outcome) =>
											outcome.kind === "charge"
												? outcome.created
													? {
															type: EventsEnum.PAYMENT_INTENT_CREATED,
															data: {
																payment_intent: outcome.paymentIntent,
															},
															object_type: "payment_intent",
															object_id: outcome.paymentIntent.id,
															api_version: ctx.context.version,
															request_id: ctx.context.requestId,
															idempotency_key: generateEventIdempotencyKey(
																EventsEnum.PAYMENT_INTENT_CREATED,
																outcome.paymentIntent.id,
															),
														}
													: null
												: outcome.session
													? {
															type: EventsEnum.CHECKOUT_SESSION_COMPLETED,
															data: { checkout_session: outcome.session },
															object_type: "checkout_session",
															object_id: outcome.session.id,
															api_version: ctx.context.version,
															request_id: ctx.context.requestId,
															idempotency_key: generateEventIdempotencyKey(
																EventsEnum.CHECKOUT_SESSION_COMPLETED,
																stripPrefix(outcome.session.id),
															),
														}
													: null,
									},
								);
								charge = result;
								if (result.superseded.length > 0) {
									await runCanceledInvoicePaymentIntentEffects(
										ctx.context,
										result.superseded,
										"payment_superseded",
									);
								}
								if (result.kind === "complete") {
									if (!result.session) {
										const current =
											await internalAdapter.findCheckoutSessionById(session.id);
										if (
											current?.status === CheckoutSessionStatus.OPEN &&
											current.currency !== session.currency
										) {
											throw changedCurrencyRefusal();
										}
										throw closedSessionRefusal(current);
									}
									const completedSession = result.session;
									await runPostCommitEffects(ctx, {
										event,
										scope: "checkout.session.complete_free",
										task: async () => {
											emitEvent(ctx.context, {
												type: "checkout_session.completed",
												data: buildEventData({
													domain: "checkout_session",
													action: "completed",
													resource: completedSession,
													apiEvent: event ? getApiEventMeta(event) : null,
												}),
											});
										},
									});
									await grantCheckoutSubscriptionBenefits(
										ctx.context,
										startedSubscriptionId,
									);
									return {
										body: {
											object: "payment_attempt" as const,
											status: "not_required" as const,
											checkout_session_status: "COMPLETE" as const,
										},
										status: 200,
									};
								}
							} catch (error) {
								if (!(error instanceof PaymentAttemptSuperseded)) throw error;
								const current = await internalAdapter.findCheckoutSessionById(
									session.id,
								);
								if (current?.status !== CheckoutSessionStatus.OPEN) {
									throw closedSessionRefusal(current);
								}
								if (current.currency !== session.currency) {
									throw changedCurrencyRefusal();
								}
								refuseChangedPromotionCode(session, current);
								return await pendingResponse(current.payment_intent_id);
							}
							if (charge.kind !== "charge") {
								throw new Error(`Checkout session ${session.id} has no charge`);
							}
							createdPaymentIntent = charge.paymentIntent;
							paymentRoute = charge.route;
						} else {
							const lineCurrency = parseCurrency(lines[0]?.currency ?? "");
							paymentRoute = await confirmRoute(amount, lineCurrency);
							const resolvedOneTimePhone = normalizeRoutePhone(paymentRoute);
							const paymentRequestId =
								ctx.context.requestId ?? `checkout:${session.id}`;
							try {
								const { result } = await atomicStateChange(
									ctx.context.adapter,
									internalAdapter,
									{
										execute: async (): Promise<{
											paymentIntent: Awaited<
												ReturnType<typeof internalAdapter.createPaymentIntent>
											>;
											created: boolean;
											canceled: CanceledInvoicePaymentIntent | null;
										}> => {
											let canceledPrior: CanceledInvoicePaymentIntent | null =
												null;
											if (session.payment_intent_id) {
												const prior =
													await internalAdapter.findPaymentIntentById(
														session.payment_intent_id,
													);
												if (
													prior?.status ===
													PaymentIntentStatus.REQUIRES_CONFIRMATION
												) {
													await internalAdapter.lockPaymentIntent(prior.id);
													const priorAttempts =
														await internalAdapter.lockPaymentAttemptsForIntent(
															prior.id,
														);
													const priorPayer =
														await internalAdapter.findPaymentIntentPayer(
															prior.id,
														);
													const lockedPrior =
														await internalAdapter.findPaymentIntentById(
															prior.id,
														);
													const isUnconfirmedSwitchIntent =
														lockedPrior?.status ===
															PaymentIntentStatus.REQUIRES_CONFIRMATION &&
														priorAttempts.length === 0 &&
														priorPayer?.phone_number === null &&
														priorPayer?.provider === null;
													const hasOnlyEndedAttempts =
														lockedPrior?.status ===
															PaymentIntentStatus.REQUIRES_CONFIRMATION &&
														priorAttempts.length > 0 &&
														!priorAttempts.some(isLivePaymentAttempt);
													if (
														lockedPrior &&
														(isUnconfirmedSwitchIntent || hasOnlyEndedAttempts)
													) {
														if (
															isUnconfirmedSwitchIntent &&
															lockedPrior.amount === amount &&
															lockedPrior.currency === lineCurrency
														) {
															if (resolvedOneTimePhone) {
																await internalAdapter.updatePaymentIntent(
																	lockedPrior.id,
																	{ phone_number: resolvedOneTimePhone },
																);
															}
															const currentMeta =
																await internalAdapter.findCheckoutSessionInternalMetadata(
																	stripPrefix(session.id),
																);
															const checked = await getAdapterOperations(
																ctx.context.adapter,
															).update(
																"checkout_sessions",
																[
																	{
																		field: "id",
																		value: stripPrefix(session.id),
																	},
																	{
																		field: "status",
																		value: CheckoutSessionStatus.OPEN,
																	},
																	{
																		field: "currency",
																		value: lineCurrency,
																	},
																	{
																		field: "payment_intent_id",
																		value: stripPrefix(lockedPrior.id),
																	},
																	{
																		field: "discount_id",
																		value: session.discount_id
																			? stripPrefix(session.discount_id)
																			: null,
																	},
																],
																{
																	internal_metadata: withCheckoutChargeSnapshot(
																		currentMeta,
																		{
																			payment_intent_id: lockedPrior.id,
																			net_amount: netAmount,
																			tax_amount: taxAmount,
																			discount_amount: discountAmount,
																			discounts: appliedDiscounts,
																		},
																	),
																},
															);
															if (!checked)
																throw new PaymentAttemptSuperseded();
															const refreshed =
																(await internalAdapter.findPaymentIntentById(
																	lockedPrior.id,
																)) ?? lockedPrior;
															return {
																paymentIntent: refreshed,
																created: false,
																canceled: null,
															};
														}
														canceledPrior =
															await cancelUnsentPaymentIntentInTransaction(
																ctx.context,
																lockedPrior,
																{
																	apiVersion: ctx.context.version,
																	requestId: paymentRequestId,
																	audit: {
																		actor_type: AuditActor.API,
																		metadata: {
																			request_id: paymentRequestId,
																		},
																	},
																},
																"payment_superseded",
															);
													}
												}
											}
											const createIntentInput: Parameters<
												typeof internalAdapter.createPaymentIntent
											>[0] = {
												amount,
												currency: lineCurrency,
												customer_id: session.customer_id,
												provider: paymentRoute.provider,
												description: checkoutPaymentDescription(
													session.id,
													lines,
												),
												metadata: { checkout_session_id: session.id },
											};
											if (resolvedOneTimePhone) {
												createIntentInput.phone_number = resolvedOneTimePhone;
											}
											const paymentIntent =
												await internalAdapter.createPaymentIntent(
													createIntentInput,
												);

											const linked =
												await internalAdapter.linkCheckoutSessionPaymentIntent(
													session.id,
													session.payment_intent_id,
													session.discounts.map((entry) => entry.discount_id),
													paymentIntent.id,
													{
														payment_intent_id: paymentIntent.id,
														net_amount: netAmount,
														tax_amount: taxAmount,
														discount_amount: discountAmount,
														discounts: appliedDiscounts,
													},
													lineCurrency,
												);
											if (!linked) throw new PaymentAttemptSuperseded();

											return {
												paymentIntent,
												created: true,
												canceled: canceledPrior,
											};
										},
										event: (outcome) =>
											outcome.created
												? {
														type: EventsEnum.PAYMENT_INTENT_CREATED,
														data: { payment_intent: outcome.paymentIntent },
														object_type: "payment_intent",
														object_id: outcome.paymentIntent.id,
														api_version: ctx.context.version,
														request_id: ctx.context.requestId,
														idempotency_key: generateEventIdempotencyKey(
															EventsEnum.PAYMENT_INTENT_CREATED,
															outcome.paymentIntent.id,
														),
													}
												: null,
										afterEvent: async ({ result: outcome, event }) => {
											if (!outcome.created) return;
											await internalAdapter.createAuditLog({
												action: AuditAction.CREATE,
												actor_type: AuditActor.API,
												object_type: "payment_intent",
												object_id: outcome.paymentIntent.id,
												changes: { after: outcome.paymentIntent },
												api_version: event.api_version,
												metadata: { request_id: ctx.context.requestId },
											});
										},
									},
								);
								if (result.canceled) {
									await runCanceledInvoicePaymentIntentEffects(
										ctx.context,
										[result.canceled],
										"payment_superseded",
									);
								}
								createdPaymentIntent = result.paymentIntent;
							} catch (error) {
								if (!(error instanceof PaymentAttemptSuperseded)) throw error;
								const current = await internalAdapter.findCheckoutSessionById(
									session.id,
								);
								if (current?.status !== CheckoutSessionStatus.OPEN) {
									throw closedSessionRefusal(current);
								}
								if (current.currency !== session.currency) {
									throw changedCurrencyRefusal();
								}
								refuseChangedPromotionCode(session, current);
								if (paymentRoute.flow === "PAYER_TRANSFER") {
									throw new ApiError(
										"This checkout session already has a payment attempt in progress.",
										"PAYMENT_INTENT_ALREADY_PROCESSING",
										409,
									);
								}
								const winner = current.payment_intent_id
									? await internalAdapter.findPaymentIntentById(
											current.payment_intent_id,
										)
									: null;
								if (winner) {
									await refusePromptOnOtherPhone(
										internalAdapter,
										winner,
										resolvedOneTimePhone ?? phoneNumber,
										{
											noun: "checkout session",
											guidance: CHECKOUT_PROMPT_PENDING_GUIDANCE,
										},
									);
								}
								return await pendingResponse(current.payment_intent_id);
							}
						}

						const resolvedPhone = normalizeRoutePhone(paymentRoute);
						const prepared = prepareConfirmRoute(paymentRoute, {
							id: createdPaymentIntent.id,
							amount: createdPaymentIntent.amount,
							currency: createdPaymentIntent.currency,
						});
						const preparedAttempt = {
							provider: paymentRoute.provider,
							network: paymentRoute.network.id,
							flow: paymentRoute.flow,
							asset_id: paymentRoute.asset.id,
							asset_symbol: paymentRoute.asset.symbol,
							asset_decimals: paymentRoute.asset.decimals,
							asset_unit: paymentRoute.asset.unit,
							asset_amount:
								prepared?.amount ?? BigInt(createdPaymentIntent.amount),
							expected_amount: prepared?.expectedAmount,
							asset_offset: prepared?.offset,
							account: confirmAccount(paymentRoute, prepared),
							payer_type:
								paymentRoute.payer !== null &&
								(paymentRoute.network.payer.type === "phone" ||
									paymentRoute.network.payer.type === "address")
									? paymentRoute.network.payer.type
									: null,
							payer_identifier: paymentRoute.payer,
							next_action: prepared?.nextAction ?? null,
							match_keys: prepared?.matchKeys,
						};

						const { result: confirmedPaymentIntent } = await atomicStateChange(
							ctx.context.adapter,
							internalAdapter,
							{
								execute: async () => {
									const confirmed = await internalAdapter.confirmPaymentIntent(
										createdPaymentIntent.id,
										resolvedPhone ? { phone_number: resolvedPhone } : undefined,
										{ prepared: preparedAttempt },
									);

									if (!confirmed) {
										throw new ApiError(
											"This checkout session already has a payment attempt in progress.",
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
											status: createdPaymentIntent.status,
										},
									},
									object_type: "payment_intent",
									object_id: paymentIntent.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_UPDATED,
										`${paymentIntent.id}:confirmed:${paymentIntent.latest_attempt?.id ?? ctx.context.requestId}`,
									),
								}),
								afterEvent: async ({ result: paymentIntent, event }) => {
									await internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "checkout_session",
										object_id: session.id,
										changes: {
											before: {
												payment_intent_id: session.payment_intent_id,
											},
											after: { payment_intent_id: paymentIntent.id },
										},
										api_version: event.api_version,
										metadata: { request_id: ctx.context.requestId },
									});
								},
							},
						);

						if (paymentRoute.flow === "PUSH_PROMPT") {
							await enqueueAttemptSendOrFail(
								ctx.context,
								queues ?? requirePayQueues(ctx),
								paymentRoute,
								confirmedPaymentIntent,
								{
									beforeEnqueue: resolvedPhone
										? () =>
												consumeStkPromptAllowance(ctx.context, {
													paymentLinkId: session.id,
													phoneNumber: resolvedPhone,
													testClockId: session.test_clock_id,
												})
										: undefined,
								},
							);
						} else if (
							paymentRoute.flow === "PAYER_TRANSFER" &&
							confirmedPaymentIntent.latest_attempt
						) {
							const payQueues = queues ?? ctx.context.internalQueues;
							if (payQueues) {
								const storedAttempt = await internalAdapter.findPaymentAttempt(
									confirmedPaymentIntent.latest_attempt.id,
								);
								if (storedAttempt?.watch_until) {
									await scheduleAttemptExpireJob(
										payQueues,
										{
											attempt_id: storedAttempt.id,
											network: storedAttempt.network,
										},
										storedAttempt.watch_until,
									);
								}
							}
						}

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "checkout.session.pay",
							task: async () => {
								emitEvent(ctx.context, {
									type: "checkout_session.payment_initiated",
									data: buildEventData({
										domain: "checkout_session",
										action: "payment_initiated",
										resource: session,
										details: {
											previousStatus: session.status,
											payment_intent_id: confirmedPaymentIntent.id,
											payment_intent_status: confirmedPaymentIntent.status,
										},
									}),
								});
							},
						});

						return await pendingResponse(confirmedPaymentIntent.id);
					},
				),
			);
			return ctx.json(outcome.body, { status: outcome.status });
		},
	);
export const listCheckoutSessions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions",
		{
			method: "GET",
			operationId: "listCheckoutSessions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: CheckoutSessionListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List checkout sessions",
					tags: ["Checkout Sessions"],
					description:
						"List all checkout sessions, with optional filtering and cursor-based pagination.",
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
							schema: publicIdOpenApi("cs"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cs"),
							description: endingBeforeDescription,
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus", {
								description: "Filter by customer ID.",
							}),
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["open", "complete", "expired"],
								description: "Filter by session status.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of checkout sessions",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["list"],
											},
											data: {
												type: "array",
												items: {
													$ref: "#/components/schemas/CheckoutSession",
												},
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [checkoutSessionExample],
										has_more: false,
										url: "/api/billing/checkout/sessions",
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
			const { limit, starting_after, ending_before, customer_id, status } =
				ctx.query;

			const sessions = await ctx.context.internalAdapter.listCheckoutSessions(
				limit,
				starting_after,
				ending_before,
				{
					customer_id: customer_id,
					status: status as CheckoutSessionStatus,
				},
			);

			return ctx.json(sessions, { status: 200 });
		},
	);

export const expireCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id/expire",
		{
			method: "POST",
			operationId: "expireCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: CheckoutSessionExpireRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Expire a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Manually expire an open checkout session. A session can only be expired if its status is 'open'.",
					responses: {
						"200": {
							description: "Checkout session expired successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: {
										...checkoutSessionExample,
										status: "EXPIRED",
										updated_at: 1756293600,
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
							description: "Checkout session not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CHECKOUT_SESSION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The session's payment is in progress or has already succeeded",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_IN_PROGRESS",
										"SESSION_NOT_OPEN",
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
			const { id } = ctx.params;

			const existing =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!existing) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					existing.test_clock_id,
				),
				async () => {
					if (existing.status !== "OPEN") {
						throw new ApiError(
							`Checkout session '${id}' is already '${existing.status}' and cannot be expired`,
							"SESSION_NOT_OPEN",
							409,
							{ status: existing.status },
						);
					}

					const session = await expireOpenCheckoutSession(
						ctx.context,
						id,
						AuditActor.API,
					);

					return ctx.json(session, { status: 200 });
				},
			);
		},
	);
export const listCheckoutSessionLineItems = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id/line_items",
		{
			method: "GET",
			operationId: "listCheckoutSessionLineItems",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: CheckoutSessionRetrieveRequestSchema,
			query: checkoutSessionLineItemListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List checkout session line items",
					tags: ["Checkout Sessions"],
					description:
						"List all line items associated with a checkout session.",
					parameters: [
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
							},
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
							},
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "A paginated list of line items",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["list"],
											},
											data: {
												type: "array",
												items: {
													type: "object",
													properties: {
														id: { type: "integer" },
														object: {
															type: "string",
															enum: ["checkout_session_line_item"],
														},
														session_id: { type: "string" },
														price_id: { type: "string" },
														quantity: { type: "integer" },
														created_at: { type: "integer" },
													},
													required: [
														"id",
														"object",
														"session_id",
														"price_id",
														"quantity",
														"created_at",
													],
												},
											},
											session_id: { type: "string" },
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: [
											"object",
											"data",
											"session_id",
											"has_more",
											"url",
										],
									},
									example: {
										object: "list",
										data: [
											{
												id: 1,
												object: "checkout_session_line_item",
												session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
												price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
												quantity: 1,
												created_at: 1756290000,
											},
										],
										session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
										has_more: false,
										url: "/api/billing/checkout/sessions/cs_01923f3a-7c2e-7000-8000-000000000060/line_items",
									},
								},
							},
						},
						"400": {
							description: "Invalid path parameter or query parameter",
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
						"404": {
							description: "Checkout session not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CHECKOUT_SESSION_NOT_FOUND",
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
			const { id } = ctx.params;
			const { limit, starting_after, ending_before } = ctx.query;

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!session) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			const lineItems =
				await ctx.context.internalAdapter.findCheckoutSessionLineItemsBySession(
					id,
					limit,
					starting_after,
					ending_before,
				);

			return ctx.json(lineItems, { status: 200 });
		},
	);

const promotionCodeRefusal = (): ApiError =>
	new ApiError(
		"This promotion code cannot be used on this checkout session.",
		"DISCOUNT_NOT_APPLICABLE",
		422,
		{ param: "code" },
	);

export const applyCheckoutSessionDiscountByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/discount",
		{
			method: "POST",
			operationId: "applyCheckoutSessionDiscountByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: CheckoutSessionApplyDiscountRequestSchema,
			metadata: {
				public: true,
				$Infer: {
					body: {} as CheckoutSessionApplyDiscountRequest,
				},
				openapi: openapi({
					summary: "Apply a promotion code by token",
					tags: ["Checkout Sessions"],
					description:
						"Apply a promotion code to an open checkout session that allows promotion codes. The code is a discount code; its dates, redemption limits, minimum amount and customer, product and price restrictions apply. With discounts.maxStacked above 1 the code joins the codes already applied and a code past the limit is refused with 422 DISCOUNT_STACK_LIMIT_EXCEEDED; otherwise a new code replaces the one applied before it. The response is the public session with amount_discount and the new amount_total.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										code: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description: "The promotion code the buyer entered.",
										},
									},
									required: ["code"],
								},
								example: { code: "KARIBU10" },
							},
						},
					},
					responses: {
						"200": {
							description: "Promotion code applied",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSessionPublicViewResponse",
									},
									example: checkoutSessionPublicExample,
								},
							},
						},
						"400": checkoutSessionErrorResponse("Invalid request body", [
							"VALIDATION_ERROR",
							"INVALID_JSON",
						]),
						"403": originForbiddenResponse,
						"404": checkoutSessionErrorResponse("Checkout session not found", [
							"CHECKOUT_SESSION_NOT_FOUND",
						]),
						"409": checkoutSessionErrorResponse(
							"The session does not allow promotion codes, a payment is in progress, or a payment or subscription started after the session was read",
							[
								"PROMOTION_CODES_NOT_ALLOWED",
								"PAYMENT_IN_PROGRESS",
								"CHECKOUT_SESSION_CHANGED",
							],
						),
						"410": checkoutSessionErrorResponse(
							"The session is already paid, expired or no longer open; context.reason names which",
							["CHECKOUT_SESSION_NOT_PAYABLE"],
							checkoutRefusalContextOpenApi,
						),
						"415": unsupportedMediaTypeResponse,
						"422": checkoutSessionErrorResponse(
							"The promotion code does not exist or cannot be used on this session; the response does not say which",
							["DISCOUNT_NOT_APPLICABLE", "DISCOUNT_STACK_LIMIT_EXCEEDED"],
						),
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const { internalAdapter } = ctx.context;
			const session =
				await internalAdapter.findCheckoutSessionByPublicToken(token);
			if (!session) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			return await runWithClock(
				await resolveRowClock(internalAdapter, session.test_clock_id),
				async () => {
					if (!isCheckoutSessionOpen(session)) {
						throw closedSessionRefusal(session);
					}
					if (!session.allow_promotion_codes) {
						throw new ApiError(
							"This checkout session does not accept promotion codes.",
							"PROMOTION_CODES_NOT_ALLOWED",
							409,
						);
					}
					const intent = session.payment_intent_id
						? await internalAdapter.findPaymentIntentById(
								session.payment_intent_id,
							)
						: null;
					if (
						intent &&
						(await isPaymentAttemptOpen(
							internalAdapter,
							intent,
							now().getTime(),
						))
					) {
						throw new ApiError(
							"A payment for this checkout session is in progress.",
							"PAYMENT_IN_PROGRESS",
							409,
						);
					}

					const attempt = await consumePromotionCodeAttempt({
						sessionId: session.id,
						paymentLinkId: session.payment_link_id,
						request: ctx.request,
						options: ctx.context.options,
						requestId: ctx.context.requestId,
						logger: ctx.context.logger,
					});
					let discount = await internalAdapter.findDiscountByCode(
						ctx.body.code,
					);
					let discountCodeId: string | null = null;
					if (!discount) {
						const codeRow = await internalAdapter.findDiscountCodeByCode(
							ctx.body.code,
						);
						if (
							codeRow &&
							codeRow.times_used < codeRow.max_uses &&
							(codeRow.customer_id === null ||
								codeRow.customer_id === session.customer_id)
						) {
							discount = await internalAdapter.findDiscountById(
								codeRow.discount_id,
							);
							discountCodeId = codeRow.id;
						}
					}
					const lines = await internalAdapter.priceCheckoutSessionLineItems(
						session.id,
					);
					if (!discount) throw promotionCodeRefusal();
					const stacking = resolveDiscountStacking(ctx.context.options);
					const keptDiscounts =
						stacking.maxStacked > 1
							? (await findSessionDiscounts(internalAdapter, session)).filter(
									(entry) => entry.discount.id !== discount.id,
								)
							: [];
					const nextDiscounts = [
						...keptDiscounts,
						{ discount, discount_code_id: discountCodeId },
					];
					const ownedRedemptionIds = readTrackedDiscountRedemptionIds(
						await internalAdapter.findCheckoutSessionInternalMetadata(
							stripPrefix(session.id),
						),
					);
					const chargedLines = linesChargedAtCheckout(session, lines);
					let discountedTotals: Awaited<
						ReturnType<typeof resolveCheckoutDiscounts>
					>;
					try {
						const validatedTotals = await resolveCheckoutDiscounts(
							ctx.context.adapter,
							internalAdapter,
							{
								discounts: nextDiscounts,
								customer_id: session.customer_id,
								subscription_id: session.subscription_id,
								owned_redemption_ids: ownedRedemptionIds,
								lines,
								lineTax: lineTaxCalculator(ctx.context.options),
								stacking,
							},
						);
						discountedTotals = chargedLines.some(
							(line) => line.price_amount > 0,
						)
							? await resolveCheckoutDiscounts(
									ctx.context.adapter,
									internalAdapter,
									{
										discounts: nextDiscounts,
										customer_id: session.customer_id,
										subscription_id: session.subscription_id,
										owned_redemption_ids: ownedRedemptionIds,
										lines: chargedLines,
										lineTax: lineTaxCalculator(ctx.context.options),
										stacking,
									},
								)
							: {
									...validatedTotals,
									subtotal: 0,
									discount: 0,
									net: 0,
									tax: 0,
									total: 0,
									discounts: [],
								};
					} catch (error) {
						if (
							error instanceof ApiError &&
							error.errorCode === "DISCOUNT_NOT_APPLICABLE"
						) {
							throw promotionCodeRefusal();
						}
						throw error;
					}

					const discountRequestId =
						ctx.context.requestId ?? `checkout:${session.id}`;
					let canceledIntent: CanceledInvoicePaymentIntent | null = null;
					const { result: updated, event } = await atomicStateChange(
						ctx.context.adapter,
						internalAdapter,
						{
							execute: async () => {
								const ops = getAdapterOperations(ctx.context.adapter);
								const rawSessionId = stripPrefix(session.id);
								const [lockedSession] = await ops.findMany(
									"checkout_sessions",
									[{ field: "id", value: rawSessionId }],
									{ limit: 1, lock: "update" },
								);
								if (
									!lockedSession ||
									lockedSession.status !== CheckoutSessionStatus.OPEN ||
									lockedSession.currency !== session.currency ||
									lockedSession.subscription_id !== null ||
									(lockedSession.payment_intent_id ?? null) !==
										(session.payment_intent_id
											? stripPrefix(session.payment_intent_id)
											: null)
								) {
									throw new ApiError(
										"This checkout session changed while the code was applied; read it again and retry.",
										"CHECKOUT_SESSION_CHANGED",
										409,
									);
								}
								let nextPaymentIntentId: string | null =
									lockedSession.payment_intent_id;
								let nextInternalMetadata = internalMetadataOf(lockedSession);
								if (session.payment_intent_id) {
									await internalAdapter.lockPaymentIntent(
										session.payment_intent_id,
									);
									const attempts =
										await internalAdapter.lockPaymentAttemptsForIntent(
											session.payment_intent_id,
										);
									const lockedIntent =
										await internalAdapter.findPaymentIntentById(
											session.payment_intent_id,
										);
									const lockedPayer =
										await internalAdapter.findPaymentIntentPayer(
											session.payment_intent_id,
										);
									if (
										lockedIntent &&
										(await isPaymentAttemptOpen(
											internalAdapter,
											lockedIntent,
											now().getTime(),
										))
									) {
										throw new ApiError(
											"A payment for this checkout session is in progress.",
											"PAYMENT_IN_PROGRESS",
											409,
										);
									}
									const isUnconfirmedSwitchIntent =
										lockedIntent?.status ===
											PaymentIntentStatus.REQUIRES_CONFIRMATION &&
										attempts.length === 0 &&
										lockedPayer?.phone_number === null &&
										lockedPayer?.provider === null;
									if (isUnconfirmedSwitchIntent && lockedIntent) {
										if (discountedTotals.total > 0) {
											await ops.update(
												"payment_intents",
												[
													{
														field: "id",
														value: stripPrefix(lockedIntent.id),
													},
													{
														field: "status",
														value: PaymentIntentStatus.REQUIRES_CONFIRMATION,
													},
												],
												{
													amount: discountedTotals.total,
													updated_at: realClock.now(),
												},
											);
											nextInternalMetadata = withCheckoutChargeSnapshot(
												nextInternalMetadata,
												{
													payment_intent_id: lockedIntent.id,
													net_amount: discountedTotals.net,
													tax_amount: discountedTotals.tax,
													discount_amount: discountedTotals.discount,
													discounts: discountedTotals.discounts.filter(
														(entry) => entry.amount > 0,
													),
												},
											);
										} else {
											canceledIntent =
												await cancelUnsentPaymentIntentInTransaction(
													ctx.context,
													lockedIntent,
													{
														apiVersion: ctx.context.version,
														requestId: discountRequestId,
														audit: {
															actor_type: AuditActor.API,
															metadata: { request_id: discountRequestId },
														},
													},
													"invoice_amount_reduced",
												);
											nextPaymentIntentId = null;
											nextInternalMetadata = withoutCheckoutChargeSnapshot(
												withSupersededPaymentIntent(
													nextInternalMetadata,
													lockedIntent.id,
												),
											);
										}
									}
								}
								const changed = await ops.update(
									"checkout_sessions",
									[
										{ field: "id", value: rawSessionId },
										{ field: "status", value: CheckoutSessionStatus.OPEN },
										{ field: "currency", value: session.currency },
										{
											field: "payment_intent_id",
											value: session.payment_intent_id
												? stripPrefix(session.payment_intent_id)
												: null,
										},
										{ field: "subscription_id", value: null },
									],
									{
										discount_id: stripPrefix(nextDiscounts[0]!.discount.id),
										discount_code_id: nextDiscounts[0]!.discount_code_id
											? stripPrefix(nextDiscounts[0]!.discount_code_id)
											: null,
										additional_discounts: additionalSessionDiscountsColumn(
											nextDiscounts.slice(1).map((entry) => ({
												discount_id: entry.discount.id,
												discount_code_id: entry.discount_code_id,
											})),
										),
										payment_intent_id: nextPaymentIntentId,
										internal_metadata: nextInternalMetadata,
									},
								);
								const next = changed
									? await internalAdapter.findCheckoutSessionById(session.id)
									: null;
								if (!next) {
									throw new ApiError(
										"This checkout session changed while the code was applied; read it again and retry.",
										"CHECKOUT_SESSION_CHANGED",
										409,
									);
								}
								return next;
							},
							event: (next) => ({
								type: EventsEnum.CHECKOUT_SESSION_UPDATED,
								data: {
									checkout_session: next,
									previous_attributes: {
										discount_id: session.discount_id,
										discounts: session.discounts,
									},
								},
								object_type: "checkout_session",
								object_id: next.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.CHECKOUT_SESSION_UPDATED,
									`${next.id}:discount:${discount.id}:${ctx.context.requestId}`,
								),
							}),
							afterEvent: async ({ result: next, event }) => {
								await internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.API,
									object_type: "checkout_session",
									object_id: next.id,
									changes: {
										before: {
											discount_id: session.discount_id,
											discounts: session.discounts,
										},
										after: {
											discount_id: next.discount_id,
											discounts: next.discounts,
										},
									},
									api_version: event.api_version,
									metadata: { request_id: ctx.context.requestId },
								});
							},
						},
					);
					await releasePromotionCodeAttempt(attempt, ctx.context.logger);

					if (canceledIntent) {
						await runCanceledInvoicePaymentIntentEffects(
							ctx.context,
							[canceledIntent],
							"invoice_amount_reduced",
						);
					}

					await runPostCommitEffects(ctx, {
						event,
						scope: "checkout.session.discount",
					});

					return ctx.json(await buildPublicSession(ctx.context, updated), {
						status: 200,
					});
				},
			);
		},
	);

export const switchCheckoutSessionCurrencyByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token/currency",
		{
			method: "POST",
			operationId: "switchCheckoutSessionCurrencyByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: CheckoutSessionSwitchCurrencyRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Switch checkout session currency by token",
					tags: ["Checkout Sessions"],
					description:
						"Switch an open checkout session to one of its alternate_currencies. Refuses once a payment receipt exists or a push prompt is in flight, caps switches at 4 per session, supersedes receipt-less payer transfers while keeping their match keys quarantined, cancels the previous unpaid intent and creates a new REQUIRES_CONFIRMATION payment intent in the target currency.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										currency: {
											type: "string",
											description:
												"Target 3-letter ISO currency code from alternate_currencies (or the current currency for a no-op).",
										},
									},
									required: ["currency"],
								},
								example: { currency: PUBLISHED_CURRENCY },
							},
						},
					},
					responses: {
						"200": {
							description: "Checkout session currency updated",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSessionPublicResponse",
									},
									example: checkoutSessionPublicExample,
								},
							},
						},
						"400": checkoutSessionErrorResponse(
							"Invalid request body or target currency not offered in alternate_currencies",
							["VALIDATION_ERROR", "INVALID_JSON", "CURRENCY_MISMATCH"],
						),
						"403": originForbiddenResponse,
						"404": checkoutSessionErrorResponse("Checkout session not found", [
							"CHECKOUT_SESSION_NOT_FOUND",
						]),
						"409": checkoutSessionErrorResponse(
							"A payment is already in progress or has a receipt, or the session reached the 4-switch limit",
							["transaction_in_progress", "CURRENCY_SWITCH_LIMIT_EXCEEDED"],
						),
						"410": checkoutSessionErrorResponse(
							"The session is already paid, expired or no longer open; context.reason names which",
							["CHECKOUT_SESSION_NOT_PAYABLE"],
							checkoutRefusalContextOpenApi,
						),
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const { internalAdapter } = ctx.context;
			const session =
				await internalAdapter.findCheckoutSessionByPublicToken(token);
			if (!session) {
				throw new ApiError(
					"No checkout session found for this link.",
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			return await runWithClock(
				await resolveRowClock(internalAdapter, session.test_clock_id),
				async () => {
					const { session: updated } = await switchCheckoutSessionCurrency(
						ctx,
						{
							sessionId: session.id,
							targetCurrency: ctx.body.currency,
						},
					);
					return ctx.json(await buildPublicSession(ctx.context, updated), {
						status: 200,
					});
				},
			);
		},
	);
