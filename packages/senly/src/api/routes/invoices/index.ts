import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";
import { transitionInvoice } from "@senly/machines/invoice/invoice.transition.machine";
import type { InvoiceStatus } from "@senly/shared";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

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
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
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
import { runWithTransaction } from "@/core/context";
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	type InvoiceFinalizationBalance,
	runCustomerBalanceEffects,
	stalePaymentIntentAmount,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
	violatesConstraint,
} from "@/core/idempotency";
import { requireInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import {
	applySucceededPaymentToInvoice,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import {
	recordVatBadDebtReliefInTransaction,
	toVatBadDebtReliefResponse,
} from "@/core/invoices/vat-bad-debt-relief";
import type { CanceledInvoicePaymentIntent } from "@/core/invoices/void-invoice";
import {
	cancelUnsentPaymentIntentInTransaction,
	markInvoiceUncollectibleInTransaction,
	runCanceledInvoicePaymentIntentEffects,
	voidInvoiceInTransaction,
} from "@/core/invoices/void-invoice";
import { isUnsentPaymentIntent } from "@/core/payments/attempts/attempt-rounds";
import {
	confirmAccount,
	resolveConfirm,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import { PaymentPromptEnqueueError } from "@/core/payments/prompt-enqueue-error";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import {
	enqueueInvoiceAutoCharge,
	scheduleAttemptExpireJob,
} from "@/core/queue/queues/jobs";
import type {
	InvoiceCreateRequest,
	InvoiceFinalizeRequest,
	InvoicePayRequest,
	InvoiceResponse,
	InvoiceUpdateRequest,
	InvoiceVatBadDebtReliefRequest,
	PaymentIntentResponse,
} from "@/core/schemas";
import {
	invoiceCreateRequestSchema,
	invoiceFinalizeRequestSchema,
	invoiceListRequestSchema,
	invoicePayRequestSchema,
	invoiceRetrieveRequestSchema,
	invoiceUpdateRequestSchema,
	invoiceVatBadDebtReliefRequestSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
	vatBadDebtReliefResponseSchema,
} from "@/core/schemas";
import { assertCollectionMethodAvailable } from "@/core/subscriptions/collection-method";
import { runSubscriptionRestoredEffects } from "@/core/subscriptions/dunning";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import {
	OPEN_PAYMENT_INTENT_STATUSES,
	paymentPromptLimitResponse,
} from "../pay/link-payment";

type InvoiceRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

const getInvoiceEventRequestMeta = (
	ctx: InvoiceRouteContext,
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

const getInvoiceApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string;
	} | null,
): SenlyApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type,
				objectId: event.object_id,
				apiVersion: event.api_version,
			}
		: null;

const emitInvoiceFailure = (
	ctx: InvoiceRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		invoiceId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "invoice",
			action: options.type.replace(/^invoice\./, ""),
			outcome: "failed",
			resource: options.invoiceId ? { id: options.invoiceId } : null,
			request: getInvoiceEventRequestMeta(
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

const requireInvoiceQueues = (ctx: InvoiceRouteContext): InternalQueues => {
	const queues = ctx.context.internalQueues;

	if (!queues) {
		throw new ApiError(
			"Invoice payment queues are not configured",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}

	return queues;
};

const getInvoiceAuditContext = (ctx: InvoiceRouteContext) => {
	return ctx.context.requestId
		? { metadata: { request_id: ctx.context.requestId } }
		: {};
};

const requireInvoiceApiEvent = (
	event: SenlyApiEventMeta | null,
): SenlyApiEventMeta => {
	if (!event) {
		throw new Error("Expected invoice API event to exist");
	}

	return event;
};

const invoiceExample = {
	id: "in_01923f3a-7c2e-7000-8000-000000000040",
	object: "invoice",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000030",
	payment_method_id: "pm_01923f3a-7c2e-7000-8000-000000000010",
	payment_intent_id: null,
	status: "DRAFT",
	number: null,
	subtotal: 250000,
	tax: 0,
	discount: 0,
	total: 250000,
	amount_paid: 0,
	balance_applied: 0,
	amount_credited: 0,
	tax_credited: 0,
	amount_due: 250000,
	amount_remaining: 250000,
	partial_payments: null,
	currency: PUBLISHED_CURRENCY,
	customer_name: "Amina Wanjiru",
	customer_email: "amina.wanjiru@example.co.ke",
	customer_phone: "+254712345678",
	lines: [
		{
			id: "il_41",
			object: "invoice_item",
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			description: "Growth plan (monthly)",
			quantity: 1,
			unit_amount: 250000,
			amount: 250000,
			currency: PUBLISHED_CURRENCY,
			period: {
				start: 1756290000,
				end: 1758968400,
			},
			metadata: {},
			created_at: 1756290000,
			updated_at: null,
		},
	],
	period: {
		start: 1756290000,
		end: 1758968400,
	},
	due_date: null,
	collection_method: "CHARGE_AUTOMATICALLY",
	auto_advance: true,
	attempt_count: 0,
	next_payment_attempt: null,
	description: "August subscription invoice",
	test_clock_id: null,
	metadata: {},
	reporting: null,
	external_references: {},
	created_at: 1756290000,
	updated_at: null,
	finalized_at: null,
	paid_at: null,
	voided_at: null,
	marked_uncollectible_at: null,
};

export const createInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices",
		{
			method: "POST",
			operationId: "createInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: invoiceCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as InvoiceCreateRequest,
				},
				openapi: openapi({
					summary: "Create an invoice",
					tags: ["Invoices"],
					description:
						"Create a new invoice in DRAFT status. Add line items before finalizing. A retry with the same Idempotency-Key and body returns the first invoice; the same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE.",
					parameters: [idempotencyKeyParameter(false)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										customer_id: publicIdOpenApi("cus", {
											description: "The customer this invoice is for.",
										}),
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description: "Three-letter ISO currency code.",
										},
										subscription_id: publicIdOpenApi("sub", {
											description:
												"Optional subscription this invoice is associated with.",
										}),
										collection_method: {
											type: "string",
											enum: ["CHARGE_AUTOMATICALLY", "SEND_INVOICE"],
											default: "CHARGE_AUTOMATICALLY",
										},
										days_until_due: {
											type: "integer",
											minimum: 1,
											description:
												"Required when collection_method is SEND_INVOICE.",
										},
										description: { type: "string" },
										partial_payments: {
											type: "string",
											enum: ["allowed", "disallowed"],
											description:
												"Whether the open invoice accepts payments smaller than its amount due. Omitted or null follows the instance option invoices.partialPayments.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
									},
									required: ["customer_id", "currency"],
								},
								example: {
									customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
									currency: PUBLISHED_CURRENCY,
									subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000030",
									collection_method: "CHARGE_AUTOMATICALLY",
									description: "August subscription invoice",
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Invoice created in DRAFT status",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: invoiceExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, or the subscription belongs to another customer",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"COLLECTION_METHOD_NOT_AVAILABLE",
											"CURRENCY_MISMATCH",
											"SUBSCRIPTION_CUSTOMER_MISMATCH",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer or subscription not found",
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
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "The Idempotency-Key was used with a different body",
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
				customer_id,
				currency,
				subscription_id,
				collection_method,
				days_until_due,
				description,
				partial_payments,
				metadata,
			} = ctx.body;
			let idempotency: RouteIdempotency<InvoiceResponse> | undefined;

			try {
				assertCollectionMethodAvailable(collection_method, currency);

				const idempotencyRequest = readIdempotencyKey(ctx)
					? { scope: "invoice.create", request: ctx.body }
					: null;
				if (idempotencyRequest) {
					const replay = await findIdempotencyReplayForRoute<InvoiceResponse>(
						ctx,
						idempotencyRequest,
					);
					if (replay) {
						return ctx.json(replay.body, { status: replay.status ?? 201 });
					}
				}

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
						if (subscription_id) {
							const subscription =
								await ctx.context.internalAdapter.findSubscriptionById(
									subscription_id,
								);

							if (!subscription) {
								throw new ApiError(
									`No subscription found with id: '${subscription_id}'`,
									"SUBSCRIPTION_NOT_FOUND",
									404,
								);
							}

							if (subscription.customer_id !== customer_id) {
								throw new ApiError(
									`Subscription '${subscription_id}' does not belong to customer '${customer_id}'`,
									"SUBSCRIPTION_CUSTOMER_MISMATCH",
									400,
								);
							}

							if (subscription.currency !== currency) {
								throw new ApiError(
									`Invoice currency ${currency} does not match subscription currency ${subscription.currency}`,
									"CURRENCY_MISMATCH",
									400,
									{ param: "currency", currency },
								);
							}
						}

						if (idempotencyRequest) {
							idempotency = await claimRouteIdempotencyKey<InvoiceResponse>(
								ctx,
								idempotencyRequest,
							);
							if (idempotency.replay) {
								return ctx.json(idempotency.replay.body, {
									status: idempotency.replay.status ?? 201,
								});
							}
						}

						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: () => {
									return ctx.context.internalAdapter.createInvoice({
										customer_id,
										currency,
										subscription_id,
										collection_method,
										days_until_due,
										description,
										partial_payments,
										metadata,
									});
								},
								event: (invoice) => ({
									type: EventsEnum.INVOICE_CREATED,
									data: { invoice },
									object_type: "invoice",
									object_id: invoice.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.INVOICE_CREATED,
										invoice.id,
									),
								}),
								afterEvent: async ({ result: invoice, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "invoice",
										object_id: invoice.id,
										changes: { after: invoice },
										api_version: event.api_version,
										...getInvoiceAuditContext(ctx),
									});
								},
							},
						);

						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "invoice.create",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.created",
									data: buildEventData({
										domain: "invoice",
										action: "created",
										resource: result,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices",
											startedAt,
											201,
										),
										apiEvent,
										related: {
											customerId: customer_id,
											subscriptionId: subscription_id ?? null,
										},
										details: {
											collection_method: collection_method ?? null,
											days_until_due: days_until_due ?? null,
										},
									}),
								});
							},
						});

						await idempotency?.complete(result, 201);
						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				const refusal = idempotency ? await idempotency.fail(error) : error;
				emitInvoiceFailure(ctx, {
					type: "invoice.create_failed",
					route: "/invoices",
					startedAt,
					error,
					input: {
						customer_id,
						subscription_id: subscription_id ?? null,
						collection_method: collection_method ?? null,
						days_until_due: days_until_due ?? null,
					},
				});
				throw refusal;
			}
		},
	);
export const retrieveInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id",
		{
			method: "GET",
			operationId: "retrieveInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve an invoice",
					tags: ["Invoices"],
					description: "Retrieve an invoice by its ID, including line items.",
					responses: {
						"200": {
							description: "Invoice retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: invoiceExample,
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
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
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
				const invoice = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!invoice) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "invoice.retrieved",
					data: buildEventData({
						domain: "invoice",
						action: "retrieved",
						resource: invoice,
						request: getInvoiceEventRequestMeta(
							ctx,
							"/invoices/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(invoice, { status: 200 });
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.retrieve_failed",
					route: "/invoices/:id",
					startedAt,
					error,
					invoiceId: id,
				});
				throw error;
			}
		},
	);
export const updateInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id",
		{
			method: "POST",
			operationId: "updateInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			body: invoiceUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as InvoiceUpdateRequest,
				},
				openapi: openapi({
					summary: "Update an invoice",
					tags: ["Invoices"],
					description:
						"Update an invoice. Only DRAFT invoices can be updated. Once finalized, an invoice is immutable.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										description: { type: "string" },
										collection_method: {
											type: "string",
											enum: ["CHARGE_AUTOMATICALLY", "SEND_INVOICE"],
										},
										days_until_due: { type: "integer", minimum: 1 },
										auto_advance: {
											type: "boolean",
											description:
												"Whether to auto-finalize and auto-charge, and send due-date reminders.",
										},
										partial_payments: {
											type: "string",
											enum: ["allowed", "disallowed"],
											nullable: true,
											description:
												"Whether the open invoice accepts payments smaller than its amount due. Omitted or null follows the instance option invoices.partialPayments.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
									},
								},
								example: {
									description: "August subscription invoice (revised)",
									auto_advance: true,
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Invoice updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										description: "August subscription invoice (revised)",
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"COLLECTION_METHOD_NOT_AVAILABLE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Invoice was finalized while it was being updated",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_DRAFT",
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
			const {
				description,
				collection_method,
				days_until_due,
				auto_advance,
				partial_payments,
				metadata,
			} = ctx.body;

			try {
				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						if (existing.status !== "DRAFT") {
							throw new ApiError(
								`Invoice '${id}' is '${existing.status}' and can only be updated in DRAFT status`,
								"INVOICE_NOT_DRAFT",
								409,
								{ status: existing.status },
							);
						}

						if (collection_method !== undefined) {
							assertCollectionMethodAvailable(
								collection_method,
								existing.currency,
							);
						}

						const previous_attributes: Record<string, unknown> = {};
						if (
							description !== undefined &&
							description !== existing.description
						)
							previous_attributes.description = existing.description;
						if (
							collection_method !== undefined &&
							collection_method !== existing.collection_method
						)
							previous_attributes.collection_method =
								existing.collection_method;
						if (days_until_due !== undefined)
							previous_attributes.days_until_due = existing.due_date;
						if (
							auto_advance !== undefined &&
							auto_advance !== existing.auto_advance
						)
							previous_attributes.auto_advance = existing.auto_advance;
						if (
							partial_payments !== undefined &&
							partial_payments !== existing.partial_payments
						)
							previous_attributes.partial_payments = existing.partial_payments;
						if (metadata !== undefined)
							previous_attributes.metadata = existing.metadata;

						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: async () => {
									const updated =
										await ctx.context.internalAdapter.updateDraftInvoice(id, {
											description,
											collection_method,
											days_until_due,
											auto_advance,
											partial_payments,
											metadata,
										});
									if (updated) return updated;
									const current =
										await ctx.context.internalAdapter.findInvoiceById(id);
									if (!current) {
										throw new ApiError(
											`No invoice found with id: '${id}'`,
											"INVOICE_NOT_FOUND",
											404,
										);
									}
									throw new ApiError(
										`Invoice '${id}' became '${current.status}' while it was being updated and can only be updated in DRAFT status`,
										"INVOICE_NOT_DRAFT",
										409,
										{ status: current.status },
									);
								},
								event: (invoice) => ({
									type: EventsEnum.INVOICE_UPDATED,
									data: { invoice, previous_attributes },
									object_type: "invoice",
									object_id: invoice.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.INVOICE_UPDATED,
										invoice.id,
									),
								}),
								afterEvent: async ({ result: invoice, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "invoice",
										object_id: invoice.id,
										changes: { before: previous_attributes, after: invoice },
										api_version: event.api_version,
										...getInvoiceAuditContext(ctx),
									});
								},
							},
						);

						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "invoice.update",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.updated",
									data: buildEventData({
										domain: "invoice",
										action: "updated",
										resource: result,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id",
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousAttributes: previous_attributes,
										},
									}),
								});
							},
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.update_failed",
					route: "/invoices/:id",
					startedAt,
					error,
					invoiceId: id,
					input: {
						description: description ?? null,
						collection_method: collection_method ?? null,
						days_until_due: days_until_due ?? null,
						auto_advance: auto_advance ?? null,
					},
				});
				throw error;
			}
		},
	);
export const finalizeInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/finalize",
		{
			method: "POST",
			operationId: "finalizeInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			body: invoiceFinalizeRequestSchema,
			metadata: {
				$Infer: {
					body: {} as InvoiceFinalizeRequest,
				},
				openapi: openapi({
					summary: "Finalize an invoice",
					tags: ["Invoices"],
					description:
						"Finalize a draft invoice. This transitions it to OPEN, assigns an invoice number, calculates totals, and sets the due date. Once finalized, the invoice is immutable.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										auto_advance: {
											type: "boolean",
											description:
												"Whether to auto-charge the invoice after finalizing, and send due-date reminders.",
										},
									},
								},
								example: {
									auto_advance: true,
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Invoice finalized successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										status: "OPEN",
										number: "INV-000123",
										finalized_at: 1756293600,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, the invoice is not a draft, or it has no line items",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_ALREADY_FINALIZED",
											"INVOICE_ALREADY_PAID",
											"INVOICE_ALREADY_UNCOLLECTIBLE",
											"INVOICE_ALREADY_VOIDED",
											"INVOICE_NO_LINE_ITEMS",
											"INVALID_AMOUNT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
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
										"INVALID_STATUS_TRANSITION",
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
			const { auto_advance } = ctx.body;

			try {
				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionInvoice(existing.status as InvoiceStatus, {
							type: "FINALIZE",
						});

						let lineItemCount = 0;
						const autoChargeQueues =
							(auto_advance ?? existing.auto_advance) &&
							existing.collection_method === "CHARGE_AUTOMATICALLY"
								? requireInvoiceQueues(ctx)
								: null;
						let balanceEvents: InvoiceFinalizationBalance["events"] = [];

						const {
							result,
							event,
							afterEvent: paidEvent,
						} = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction: true,
								execute: async () => {
									const lineCount =
										await ctx.context.internalAdapter.lockDraftInvoiceLineCount(
											id,
										);
									if (lineCount === null) {
										throw new ApiError(
											`Invoice '${id}' left DRAFT status concurrently and can no longer be finalized`,
											"INVALID_STATUS_TRANSITION",
											409,
										);
									}
									if (lineCount === 0) {
										throw new ApiError(
											`Invoice '${id}' has no line items. Add at least one before finalizing.`,
											"INVOICE_NO_LINE_ITEMS",
											400,
										);
									}
									lineItemCount = lineCount;

									const balance: InvoiceFinalizationBalance = {
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
										events: [],
									};
									const invoice =
										await ctx.context.internalAdapter.finalizeInvoice(
											id,
											{ auto_advance },
											{ balance },
										);
									balanceEvents = balance.events;

									if (!invoice) {
										throw new ApiError(
											`Invoice '${id}' left DRAFT status concurrently and can no longer be finalized`,
											"INVALID_STATUS_TRANSITION",
											409,
										);
									}

									if (
										invoice.collection_method === "SEND_INVOICE" &&
										invoice.status === "OPEN"
									) {
										refuseAmountOffStep(
											invoice.amount_due,
											invoice.currency,
											ctx.context.paymentRegistry
												.router()
												.amountRules(invoice.currency),
											`The amount due on invoice '${id}'`,
											"amount_due",
										);
									}

									return invoice;
								},

								event: (invoice) => ({
									type: EventsEnum.INVOICE_FINALIZED,
									data: { invoice },
									object_type: "invoice",
									object_id: id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.INVOICE_FINALIZED,
										id,
									),
								}),
								afterEvent: async ({ result: invoice, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "invoice",
										object_id: id,
										changes: {
											before: { status: existing.status },
											after: {
												status: invoice.status,
												finalized_at: invoice.finalized_at,
											},
										},
										api_version: event.api_version,
										...getInvoiceAuditContext(ctx),
									});
									return invoice.status === "PAID"
										? ctx.context.internalAdapter.createEvent({
												type: EventsEnum.INVOICE_PAID,
												data: { invoice },
												object_type: "invoice",
												object_id: id,
												api_version: ctx.context.version,
												request_id: ctx.context.requestId,
												idempotency_key: generateEventIdempotencyKey(
													EventsEnum.INVOICE_PAID,
													id,
												),
											})
										: null;
								},
							},
						);

						if (autoChargeQueues && result.status === "OPEN") {
							await enqueueInvoiceAutoCharge(autoChargeQueues, {
								invoice_id: result.id,
							});
						}

						if (paidEvent) {
							await runPostCommitEffects(ctx, {
								event: paidEvent,
								scope: "invoice.finalize.paid",
							});
						}
						await runCustomerBalanceEffects(ctx.context, {
							events: balanceEvents,
						});

						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "invoice.finalize",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.finalized",
									data: buildEventData({
										domain: "invoice",
										action: "finalized",
										resource: result,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/finalize",
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
											lineItemCount,
											auto_advance: auto_advance ?? null,
										},
									}),
								});
							},
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.finalize_failed",
					route: "/invoices/:id/finalize",
					startedAt,
					error,
					invoiceId: id,
					input: {
						auto_advance: auto_advance ?? null,
					},
				});
				throw error;
			}
		},
	);
export const payInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/pay",
		{
			method: "POST",
			operationId: "payInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			body: invoicePayRequestSchema,
			metadata: {
				$Infer: {
					body: {} as InvoicePayRequest,
				},
				openapi: openapi({
					summary: "Pay an invoice",
					tags: ["Invoices"],
					description:
						"Attempt to pay an open or uncollectible invoice. Triggers an STK push to the customer's payment method for amount_due, or for `amount` when it pays part of the invoice. " +
						"A retry with the same Idempotency-Key and body returns the first response; the same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										payment_method_id: publicIdOpenApi("pm", {
											description:
												"Override the default payment method for this payment attempt.",
										}),
										amount: {
											type: "integer",
											minimum: 1,
											description:
												"Amount to charge in minor units, in whole shillings. Defaults to amount_due. A smaller amount pays an instalment and leaves the invoice OPEN with the rest due.",
										},
									},
								},
								example: {
									payment_method_id: "pm_01923f3a-7c2e-7000-8000-000000000010",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment initiated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										status: "PAID",
										number: "INV-000123",
										payment_intent_id:
											"pi_01923f3a-7c2e-7000-8000-000000000050",
										amount_paid: 250000,
										amount_due: 0,
										finalized_at: 1756290000,
										paid_at: 1756293600,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, the invoice is a draft, paid or void, the payment method is missing, mismatched or inactive on this server, the amount is not in whole shillings or is above the M-PESA limit, or amount is not a positive integer (INVOICE_PAYMENT_AMOUNT_INVALID with reason not_positive_integer)",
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
											"INVOICE_ALREADY_PAID",
											"INVOICE_ALREADY_VOIDED",
											"INVOICE_NOT_FINALIZED",
											"NO_PAYMENT_METHOD",
											"INVALID_AMOUNT",
											"INVOICE_PAYMENT_AMOUNT_INVALID",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_METHOD_MISMATCH",
											"PAYMENT_METHOD_INACTIVE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice or payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"A payment for the invoice is in progress, the payment intent's amount no longer matches the invoice's amount due, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"PAYMENT_INTENT_ALREADY_PROCESSING",
										"PAYMENT_INTENT_AMOUNT_STALE",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description:
								"Idempotency key reused with a different request, or amount is above amount_due (exceeds_amount_due), not in whole shillings (not_whole_shillings), below the minimum (below_minimum), or less than amount_due on an invoice that takes only full payments (partial_payments_disallowed); error.context holds reason, amount, amount_due, minimum and partial_payments",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
										"INVOICE_PAYMENT_AMOUNT_INVALID",
									]),
								},
							},
						},
						"429": paymentPromptLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { payment_method_id, amount } = ctx.body;
			let idempotency: RouteIdempotency<InvoiceResponse> | undefined;

			try {
				const idempotencyRequest = {
					scope: `invoice.pay:${id}`,
					request: ctx.body,
				};
				const replay = await findIdempotencyReplayForRoute<InvoiceResponse>(
					ctx,
					idempotencyRequest,
				);
				if (replay) {
					return ctx.json(replay.body, { status: replay.status ?? 200 });
				}

				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}

				transitionInvoice(existing.status as InvoiceStatus, { type: "PAY" });
				const paymentAmount = requireInvoicePaymentAmount(
					ctx.context.options,
					existing,
					amount,
					ctx.context.paymentRegistry.router().amountRules(existing.currency),
				);

				const customer = await ctx.context.internalAdapter.findCustomerById(
					existing.customer_id,
				);

				if (!customer) {
					throw new ApiError(
						`Customer '${existing.customer_id}' not found`,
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
						const effectivePaymentMethodId =
							payment_method_id ??
							existing.payment_method_id ??
							customer.default_payment_method;

						if (!effectivePaymentMethodId) {
							throw new ApiError(
								`Invoice '${id}' has no payment method to charge`,
								"NO_PAYMENT_METHOD",
								400,
							);
						}

						const paymentMethod =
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

						if (paymentMethod.customer_id !== existing.customer_id) {
							throw new ApiError(
								`Payment method '${effectivePaymentMethodId}' does not belong to this customer`,
								"PAYMENT_METHOD_MISMATCH",
								400,
							);
						}

						if (paymentMethod.provider !== "DARAJA") {
							throw new ApiError(
								`Provider ${paymentMethod.provider} is not supported for invoice STK push payments`,
								"PAYMENT_PROVIDER_NOT_SUPPORTED",
								400,
							);
						}
						const paymentMethodPayer =
							await ctx.context.internalAdapter.findPaymentMethodPayer(
								effectivePaymentMethodId,
							);
						const paymentMethodPhone =
							paymentMethodPayer?.payer?.type === "phone"
								? paymentMethodPayer.payer.value
								: null;
						ctx.context.paymentRegistry.assertActive(
							paymentMethod.provider,
							"operator",
							customer.test_clock_id,
						);

						idempotency = await claimRouteIdempotencyKey<InvoiceResponse>(
							ctx,
							idempotencyRequest,
						);
						if (idempotency.replay) {
							return ctx.json(idempotency.replay.body, {
								status: idempotency.replay.status ?? 200,
							});
						}
						const claimed = idempotency;

						let paymentIntent = existing.payment_intent_id
							? await ctx.context.internalAdapter.findPaymentIntentById(
									existing.payment_intent_id,
								)
							: null;

						if (paymentIntent?.status === PaymentIntentStatus.SUCCEEDED) {
							const succeededPaymentIntent = paymentIntent;
							const invoicePayment = await runWithTransaction(
								ctx.context.adapter,
								() =>
									applySucceededPaymentToInvoice(
										ctx.context.internalAdapter,
										succeededPaymentIntent,
										{
											apiVersion: ctx.context.version,
											requestId: ctx.context.requestId ?? "",
											refundUnapplied: false,
											paymentRegistry: ctx.context.paymentRegistry,
										},
									),
								{ requireTransaction: true },
							);
							if (invoicePayment) {
								await runInvoicePaymentEffects(
									ctx.context,
									invoicePayment,
									DARAJA_PROVIDER_ACCOUNT_ID,
								);
								await claimed.complete(invoicePayment.invoice, 200);
								return ctx.json(invoicePayment.invoice, { status: 200 });
							}
						}

						const queues = requireInvoiceQueues(ctx);
						const plannedRoute = await resolveConfirm(ctx.context, {
							intent: {
								id: null,
								amount: paymentAmount,
								currency: existing.currency,
								test_clock_id: customer.test_clock_id,
							},
							paymentMethod: {
								provider: paymentMethod.provider,
								phone: paymentMethodPhone,
							},
							audience: "operator",
							prepare: false,
							payWithReference: true,
						});

						if (
							paymentIntent &&
							[
								PaymentIntentStatus.REQUIRES_CONFIRMATION,
								PaymentIntentStatus.REQUIRES_ACTION,
							].includes(paymentIntent.status as PaymentIntentStatus) &&
							paymentIntent.amount !== paymentAmount
						) {
							if (
								!(await isUnsentPaymentIntent(
									ctx.context.internalAdapter,
									paymentIntent,
								))
							) {
								throw new ApiError(
									`Invoice '${id}' already has a payment attempt in progress`,
									"PAYMENT_INTENT_ALREADY_PROCESSING",
									409,
								);
							}
							const stale = paymentIntent;
							const { result: canceled, event: canceledEvent } =
								await atomicStateChange(
									ctx.context.adapter,
									ctx.context.internalAdapter,
									{
										execute: async () => {
											const canceledIntent =
												await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
													stale.id,
													[stale.status as PaymentIntentStatus],
													{
														status: PaymentIntentStatus.CANCELED,
														canceled_at: now(),
													},
												);
											if (!canceledIntent) {
												throw new ApiError(
													`Invoice '${id}' already has a payment attempt in progress`,
													"PAYMENT_INTENT_ALREADY_PROCESSING",
													409,
												);
											}
											return canceledIntent;
										},
										event: (canceledIntent) => ({
											type: EventsEnum.PAYMENT_INTENT_CANCELED,
											data: { payment_intent: canceledIntent },
											object_type: "payment_intent",
											object_id: canceledIntent.id,
											api_version: ctx.context.version,
											request_id: ctx.context.requestId,
											idempotency_key: generateEventIdempotencyKey(
												EventsEnum.PAYMENT_INTENT_CANCELED,
												canceledIntent.id,
											),
										}),
									},
								);
							await runPostCommitEffects(ctx, {
								event: canceledEvent,
								scope: "invoice.pay.cancel_stale_intent",
							});
							paymentIntent = canceled;
						}

						const shouldCreatePaymentIntent =
							!paymentIntent ||
							[
								PaymentIntentStatus.SUCCEEDED,
								PaymentIntentStatus.FAILED,
								PaymentIntentStatus.CANCELED,
							].includes(paymentIntent.status as PaymentIntentStatus);

						if (paymentIntent?.status === PaymentIntentStatus.PROCESSING) {
							throw new ApiError(
								`Invoice '${id}' already has a payment attempt in progress`,
								"PAYMENT_INTENT_ALREADY_PROCESSING",
								409,
								{
									payment_intent_id: paymentIntent.id,
									status: paymentIntent.status,
								},
							);
						}

						if (plannedRoute.flow === "PUSH_PROMPT" && paymentMethodPhone) {
							await consumeStkPromptAllowance(ctx.context, {
								paymentLinkId: existing.id,
								phoneNumber: paymentMethodPhone,
								testClockId: customer.test_clock_id,
							});
						}

						let linkedInvoice = existing;
						if (shouldCreatePaymentIntent) {
							const writer = {
								apiVersion: ctx.context.version,
								requestId: ctx.context.requestId,
								audit: {
									actor_type: AuditActor.API,
									...getInvoiceAuditContext(ctx),
								},
							};
							const { result: attempt } = await atomicStateChange(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									requireTransaction: true,
									execute: async () => {
										const { internalAdapter } = ctx.context;
										await internalAdapter.lockInvoiceWithOwners(id);
										const current = await internalAdapter.findInvoiceById(id);
										if (!current) {
											throw new ApiError(
												`No invoice found with id: '${id}'`,
												"INVOICE_NOT_FOUND",
												404,
											);
										}
										transitionInvoice(current.status as InvoiceStatus, {
											type: "PAY",
										});
										const chargeAmount = requireInvoicePaymentAmount(
											ctx.context.options,
											current,
											amount,
											ctx.context.paymentRegistry
												.router()
												.amountRules(current.currency),
										);

										const open = (
											await internalAdapter.findPaymentIntentsByInvoice(id)
										).filter((intent) =>
											OPEN_PAYMENT_INTENT_STATUSES.has(intent.status),
										);
										if (
											open.some(
												(intent) =>
													intent.status === PaymentIntentStatus.PROCESSING,
											)
										) {
											throw new ApiError(
												`Invoice '${id}' already has a payment attempt in progress`,
												"PAYMENT_INTENT_ALREADY_PROCESSING",
												400,
											);
										}

										const superseded: CanceledInvoicePaymentIntent[] = [];
										let adopted: PaymentIntentResponse | undefined;
										for (const intent of open) {
											if (
												!(await isUnsentPaymentIntent(
													ctx.context.internalAdapter,
													intent,
												))
											) {
												throw new ApiError(
													`Invoice '${id}' already has a payment attempt in progress`,
													"PAYMENT_INTENT_ALREADY_PROCESSING",
													409,
												);
											}
											if (!adopted && intent.amount === chargeAmount) {
												adopted = intent;
												continue;
											}
											const canceled =
												await cancelUnsentPaymentIntentInTransaction(
													ctx.context,
													intent,
													writer,
													"payment_superseded",
												);
											if (!canceled) {
												throw new ApiError(
													`Invoice '${id}' already has a payment attempt in progress`,
													"PAYMENT_INTENT_ALREADY_PROCESSING",
													409,
												);
											}
											superseded.push(canceled);
										}

										const target =
											adopted ??
											(await internalAdapter.createPaymentIntent({
												amount: chargeAmount,
												currency: current.currency,
												phone_number: paymentMethodPhone ?? undefined,
												customer_id: current.customer_id,
												provider: "DARAJA",
												description:
													current.description ??
													`Payment for invoice ${current.number}`,
												invoice_id: current.id,
												subscription_id: current.subscription_id ?? undefined,
											}));
										const invoice = await internalAdapter.updateInvoice(id, {
											payment_method_id: effectivePaymentMethodId,
											payment_intent_id: target.id,
										});
										return {
											paymentIntent: target,
											created: !adopted,
											invoice,
											superseded,
										};
									},
									event: ({ paymentIntent: target, created }) =>
										created
											? {
													type: EventsEnum.PAYMENT_INTENT_CREATED,
													data: { payment_intent: target },
													object_type: "payment_intent",
													object_id: target.id,
													api_version: ctx.context.version,
													request_id: ctx.context.requestId,
													idempotency_key: generateEventIdempotencyKey(
														EventsEnum.PAYMENT_INTENT_CREATED,
														target.id,
													),
												}
											: null,
								},
							).catch((error: unknown) => {
								if (
									violatesConstraint(error, "payment_intent_open_invoice_idx")
								) {
									throw new ApiError(
										`Invoice '${id}' already has a payment attempt in progress`,
										"PAYMENT_INTENT_ALREADY_PROCESSING",
										409,
									);
								}
								throw error;
							});
							await runCanceledInvoicePaymentIntentEffects(
								ctx.context,
								attempt.superseded,
								"payment_superseded",
							);
							paymentIntent = attempt.paymentIntent;
							linkedInvoice = attempt.invoice;
						}

						if (!paymentIntent) {
							throw new ApiError(
								`Unable to create a payment intent for invoice '${id}'`,
								"INTERNAL_SERVER_ERROR",
								500,
							);
						}
						const paymentRoute = await resolveConfirm(ctx.context, {
							intent: paymentIntent,
							paymentMethod: {
								provider: paymentMethod.provider,
								phone: paymentMethodPhone,
							},
							audience: "operator",
							payWithReference: true,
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
								paymentRoute.prepared?.amount ?? BigInt(paymentIntent.amount),
							expected_amount: paymentRoute.prepared?.expectedAmount,
							asset_offset: paymentRoute.prepared?.offset ?? 0n,
							account: confirmAccount(paymentRoute, paymentRoute.prepared),
							payer_type:
								paymentRoute.payer !== null &&
								paymentRoute.network.payer.type === "phone"
									? ("phone" as const)
									: null,
							payer_identifier: paymentRoute.payer,
							next_action: paymentRoute.prepared?.nextAction ?? null,
							match_keys: paymentRoute.prepared?.matchKeys ?? [],
						};

						const {
							result: { invoice: result, confirmedPaymentIntent },
						} = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								requireTransaction: true,
								execute: async () => {
									await ctx.context.internalAdapter.lockInvoice(id);
									let paymentIntentForConfirmation = paymentIntent;

									const intentPayer =
										await ctx.context.internalAdapter.findPaymentIntentPayer(
											paymentIntent.id,
										);
									if (
										paymentMethodPhone !== null &&
										intentPayer?.phone_number !== paymentMethodPhone
									) {
										paymentIntentForConfirmation =
											await ctx.context.internalAdapter.updatePaymentIntent(
												paymentIntent.id,
												{
													phone_number: paymentMethodPhone,
												},
											);
									}

									if (
										linkedInvoice.payment_intent_id !==
										paymentIntentForConfirmation.id
									) {
										await ctx.context.internalAdapter.updateInvoice(id, {
											payment_method_id: effectivePaymentMethodId,
											payment_intent_id: paymentIntentForConfirmation.id,
										});
									} else if (
										linkedInvoice.payment_method_id !== effectivePaymentMethodId
									) {
										await ctx.context.internalAdapter.updateInvoice(id, {
											payment_method_id: effectivePaymentMethodId,
										});
									}

									const confirmedPaymentIntent =
										await ctx.context.internalAdapter.confirmPaymentIntent(
											paymentIntentForConfirmation.id,
											undefined,
											{ prepared: preparedAttempt },
										);

									if (!confirmedPaymentIntent) {
										const stale = await stalePaymentIntentAmount(
											ctx.context.internalAdapter,
											paymentIntentForConfirmation.id,
										);
										if (stale) throw stale;
										const settled =
											await ctx.context.internalAdapter.findInvoiceById(id);
										if (settled) {
											transitionInvoice(settled.status as InvoiceStatus, {
												type: "PAY",
											});
										}
										throw new ApiError(
											`Invoice '${id}' already has a payment attempt in progress`,
											"PAYMENT_INTENT_ALREADY_PROCESSING",
											409,
										);
									}

									const invoice =
										await ctx.context.internalAdapter.findInvoiceById(id);

									if (!invoice) {
										throw new ApiError(
											`No invoice found with id: '${id}'`,
											"INVOICE_NOT_FOUND",
											404,
										);
									}

									return { invoice, confirmedPaymentIntent };
								},
								event: ({ confirmedPaymentIntent }) => ({
									type: EventsEnum.PAYMENT_INTENT_UPDATED,
									data: {
										payment_intent: confirmedPaymentIntent,
										previous_attributes: { status: paymentIntent.status },
									},
									object_type: "payment_intent",
									object_id: confirmedPaymentIntent.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_UPDATED,
										`${confirmedPaymentIntent.id}:confirmed:${confirmedPaymentIntent.latest_attempt?.id ?? ctx.context.requestId}`,
									),
								}),
								afterEvent: async ({ result: { invoice }, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "invoice",
										object_id: id,
										changes: {
											before: {
												payment_intent_id: existing.payment_intent_id,
												payment_method_id: existing.payment_method_id,
											},
											after: {
												payment_intent_id: invoice.payment_intent_id,
												payment_method_id: effectivePaymentMethodId,
											},
										},
										api_version: event.api_version,
										...getInvoiceAuditContext(ctx),
									});
								},
							},
						);

						if (paymentRoute.flow === "PUSH_PROMPT") {
							await enqueueAttemptSendOrFail(
								ctx.context,
								queues,
								paymentRoute,
								confirmedPaymentIntent,
								{ beforeEnqueue: claimed.renew },
							).catch((error) => {
								throw error instanceof IdempotencyOwnershipLostError
									? error
									: new PaymentPromptEnqueueError(error);
							});
						} else if (confirmedPaymentIntent.latest_attempt) {
							const storedAttempt =
								await ctx.context.internalAdapter.findPaymentAttempt(
									confirmedPaymentIntent.latest_attempt.id,
								);
							if (storedAttempt?.watch_until) {
								await scheduleAttemptExpireJob(
									queues,
									{
										attempt_id: storedAttempt.id,
										network: storedAttempt.network,
									},
									storedAttempt.watch_until,
								);
							}
						}
						await claimed.complete(result, 200);

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "invoice.pay",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.payment_initiated",
									data: buildEventData({
										domain: "invoice",
										action: "payment_initiated",
										resource: result,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/pay",
											startedAt,
											200,
										),
										details: {
											previousStatus: existing.status,
											payment_method_id: effectivePaymentMethodId,
											payment_intent_id: confirmedPaymentIntent.id,
											payment_intent_status: confirmedPaymentIntent.status,
										},
									}),
								});
							},
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				const refusal = idempotency ? await idempotency.fail(error) : error;
				emitInvoiceFailure(ctx, {
					type: "invoice.pay_failed",
					route: "/invoices/:id/pay",
					startedAt,
					error,
					invoiceId: id,
					input: {
						payment_method_id: payment_method_id ?? null,
						amount: amount ?? null,
					},
				});
				throw refusal;
			}
		},
	);
export const voidInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/void",
		{
			method: "POST",
			operationId: "voidInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Void an invoice",
					tags: ["Invoices"],
					description:
						"Void an invoice. Only DRAFT, OPEN and UNCOLLECTIBLE invoices can be voided. Voiding is permanent and cannot be undone.",
					responses: {
						"200": {
							description: "Invoice voided successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										status: "VOID",
										number: "INV-000123",
										finalized_at: 1756290000,
										voided_at: 1756293600,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid path parameter, or the invoice is paid, void or uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVOICE_ALREADY_PAID",
											"INVOICE_ALREADY_UNCOLLECTIBLE",
											"INVOICE_ALREADY_VOIDED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Invoice changed status while it was being voided, or it has a payment in progress",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_STATUS_TRANSITION",
										"PAYMENT_IN_PROGRESS",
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
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionInvoice(existing.status as InvoiceStatus, {
							type: "VOID",
						});

						const voided = await runWithTransaction(
							ctx.context.adapter,
							() =>
								voidInvoiceInTransaction(ctx.context.internalAdapter, id, {
									apiVersion: ctx.context.version,
									requestId: ctx.context.requestId,
									audit: {
										actor_type: AuditActor.API,
										...getInvoiceAuditContext(ctx),
									},
								}),
							{ requireTransaction: true },
						);

						if (!voided) {
							throw new ApiError(
								`Invoice '${id}' left a voidable status concurrently and can no longer be voided`,
								"INVALID_STATUS_TRANSITION",
								409,
							);
						}

						const { invoice: result, event } = voided;
						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "invoice.void",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.voided",
									data: buildEventData({
										domain: "invoice",
										action: "voided",
										resource: result,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/void",
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
										},
									}),
								});
							},
						});
						await runCanceledInvoicePaymentIntentEffects(
							ctx.context,
							voided.paymentIntents,
							"invoice_voided",
						);
						await runCustomerBalanceEffects(ctx.context, {
							events: voided.balanceEvents,
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.void_failed",
					route: "/invoices/:id/void",
					startedAt,
					error,
					invoiceId: id,
				});
				throw error;
			}
		},
	);
export const markUncollectible = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/mark_uncollectible",
		{
			method: "POST",
			operationId: "markInvoiceUncollectible",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Mark an invoice uncollectible",
					tags: ["Invoices"],
					description:
						"Mark an open invoice as uncollectible. This is typically used after all payment retry attempts have been exhausted.",
					responses: {
						"200": {
							description: "Invoice marked as uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										status: "UNCOLLECTIBLE",
										number: "INV-000123",
										finalized_at: 1756290000,
										marked_uncollectible_at: 1756293600,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description:
								"Invalid path parameter, or the invoice is a draft, paid, void or already uncollectible",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVOICE_ALREADY_PAID",
											"INVOICE_ALREADY_UNCOLLECTIBLE",
											"INVOICE_ALREADY_VOIDED",
											"INVOICE_NOT_FINALIZED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Invoice changed status while it was being marked uncollectible, or it has a payment in progress",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_STATUS_TRANSITION",
										"PAYMENT_IN_PROGRESS",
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
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionInvoice(existing.status as InvoiceStatus, {
							type: "MARK_UNCOLLECTIBLE",
						});

						const marked = await runWithTransaction(
							ctx.context.adapter,
							() =>
								markInvoiceUncollectibleInTransaction(
									ctx.context.internalAdapter,
									id,
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
										audit: {
											actor_type: AuditActor.API,
											...getInvoiceAuditContext(ctx),
										},
									},
								),
							{ requireTransaction: true },
						);

						if (!marked) {
							throw new ApiError(
								`Invoice '${id}' left OPEN status concurrently and can no longer be marked uncollectible`,
								"INVALID_STATUS_TRANSITION",
								409,
							);
						}

						const { invoice, event } = marked;
						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(event),
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "invoice.mark_uncollectible",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.marked_uncollectible",
									data: buildEventData({
										domain: "invoice",
										action: "marked_uncollectible",
										resource: invoice,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/mark_uncollectible",
											startedAt,
											200,
										),
										apiEvent,
										details: {
											previousStatus: existing.status,
										},
									}),
								});
							},
						});
						await runCanceledInvoicePaymentIntentEffects(
							ctx.context,
							marked.paymentIntents,
							"invoice_marked_uncollectible",
						);

						return ctx.json(invoice, { status: 200 });
					},
				);
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.mark_uncollectible_failed",
					route: "/invoices/:id/mark_uncollectible",
					startedAt,
					error,
					invoiceId: id,
				});
				throw error;
			}
		},
	);

export const recordVatBadDebtRelief = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/vat_bad_debt_relief",
		{
			method: "POST",
			operationId: "recordInvoiceVatBadDebtRelief",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			body: invoiceVatBadDebtReliefRequestSchema,
			metadata: {
				$Infer: {
					body: {
						actor: "",
						note: "",
					} satisfies InvoiceVatBadDebtReliefRequest,
				},
				openapi: openapi({
					summary: "Record accrual VAT bad-debt relief",
					tags: ["Invoices"],
					description:
						"Records VAT bad-debt relief once on an UNCOLLECTIBLE accrual-basis invoice with unpaid VAT. Requires an Idempotency-Key header.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["actor", "note"],
									properties: {
										actor: { type: "string" },
										note: { type: "string" },
									},
								},
								example: {
									actor: "finance@example.com",
									note: "Customer written off after statutory relief period",
								},
							},
						},
					},
					responses: {
						"201": {
							description: "VAT bad-debt relief recorded",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										required: [
											"id",
											"object",
											"invoice_id",
											"currency",
											"amount",
											"actor",
											"note",
											"recorded_at",
											"created_at",
										],
										properties: {
											id: publicIdOpenApi("vbdr"),
											object: {
												type: "string",
												enum: ["vat_bad_debt_relief"],
											},
											invoice_id: publicIdOpenApi("in"),
											currency: { type: "string", enum: [PUBLISHED_CURRENCY] },
											amount: { type: "integer" },
											actor: { type: "string" },
											note: { type: "string" },
											recorded_at: { type: "integer" },
											created_at: { type: "integer" },
										},
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, or VAT bad-debt relief is not available for this invoice",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"IDEMPOTENCY_KEY_REQUIRED",
											"INVALID_IDEMPOTENCY_KEY",
											"VAT_RELIEF_NOT_AVAILABLE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"A request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "The Idempotency-Key was used with a different body",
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
			const { id } = ctx.params;
			const body = ctx.body;
			const scope = "invoice.vat_bad_debt_relief";
			const idempotencyKey = readIdempotencyKey(ctx);
			if (!idempotencyKey) throw new IdempotencyKeyRequiredError(scope);

			const existing = await ctx.context.internalAdapter.findInvoiceById(id);
			if (!existing) {
				throw new ApiError(
					`No invoice found with id: '${id}'`,
					"INVOICE_NOT_FOUND",
					404,
				);
			}

			const idempotency = await claimIdempotencyRecord(ctx.context, {
				scope,
				key: idempotencyKey,
				...idempotencyRequestHashes({ invoice_id: id, ...body }),
			});
			if (idempotency.kind === "replay") {
				return ctx.json(
					vatBadDebtReliefResponseSchema.parse(idempotency.response),
					{
						status: idempotency.responseStatus ?? 201,
					},
				);
			}

			let claim: { recordId: string; lockToken: number } | null = {
				recordId: idempotency.recordId,
				lockToken: idempotency.lockToken,
			};

			const lookupExistingRelief = async () =>
				getAdapterOperations(ctx.context.adapter).findOne(
					"vat_bad_debt_reliefs",
					[{ field: "idempotency_key", value: idempotencyKey }],
				);

			const replayOrRejectExistingRelief = async (
				existingRelief: Awaited<ReturnType<typeof lookupExistingRelief>>,
			) => {
				if (existingRelief === null) return null;
				const sameRequest =
					existingRelief.invoice_id === stripPrefix(id) &&
					existingRelief.actor === body.actor &&
					existingRelief.note === body.note;
				if (!sameRequest) throw new IdempotencyKeyReuseError(scope);
				const replayed = toVatBadDebtReliefResponse(existingRelief);
				if (claim) {
					await completeIdempotencyRecord(ctx.context, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						responseBody: replayed,
						responseStatus: 201,
					});
					claim = null;
				}
				return ctx.json(replayed, { status: 201 });
			};

			try {
				const priorReplay = await replayOrRejectExistingRelief(
					await lookupExistingRelief(),
				);
				if (priorReplay !== null) return priorReplay;

				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						const acquired = claim!;
						const recorded = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const result = await recordVatBadDebtReliefInTransaction(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									{
										invoiceId: id,
										actor: body.actor,
										note: body.note,
										idempotencyKey,
									},
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
										audit: {
											actor_type: AuditActor.API,
											...getInvoiceAuditContext(ctx),
										},
									},
								);
								await completeIdempotencyRecord(ctx.context, {
									recordId: acquired.recordId,
									lockToken: acquired.lockToken,
									responseBody: result.relief,
									responseStatus: 201,
								});
								return result;
							},
							{ requireTransaction: true },
						);
						claim = null;

						const apiEvent = requireInvoiceApiEvent(
							getInvoiceApiEventMeta(recorded.event),
						);
						await runPostCommitEffects(ctx, {
							event: recorded.event,
							scope: "invoice.vat_bad_debt_relief",
							task: async () => {
								emitEvent(ctx.context, {
									type: "invoice.vat_relief_recorded",
									data: buildEventData({
										domain: "invoice",
										action: "vat_relief_recorded",
										resource: recorded.invoice,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/vat_bad_debt_relief",
											startedAt,
											201,
										),
										apiEvent,
										details: {
											vat_bad_debt_relief_id: recorded.relief.id,
											amount: recorded.relief.amount,
											actor: recorded.relief.actor,
										},
									}),
								});
							},
						});

						return ctx.json(recorded.relief, { status: 201 });
					},
				);
			} catch (error) {
				let refusal = error;
				if (
					violatesConstraint(error, "vat_bad_debt_reliefs_idempotency_key_idx")
				) {
					try {
						const racedReplay = await replayOrRejectExistingRelief(
							await lookupExistingRelief(),
						);
						if (racedReplay !== null) return racedReplay;
						refusal = new IdempotencyKeyReuseError(scope);
					} catch (reuseError) {
						refusal = reuseError;
					}
				}
				emitInvoiceFailure(ctx, {
					type: "invoice.vat_relief_failed",
					route: "/invoices/:id/vat_bad_debt_relief",
					startedAt,
					error: refusal,
					invoiceId: id,
				});
				if (claim) {
					throw await settleIdempotencyFailure(ctx.context, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						error: refusal,
						requestId: ctx.context.requestId,
					});
				}
				throw refusal;
			}
		},
	);

export const applyInvoiceBalance = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/apply_balance",
		{
			method: "POST",
			operationId: "applyInvoiceBalance",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Apply customer balance to an invoice",
					tags: ["Invoices"],
					description:
						"Apply the credit a customer holds to one open or uncollectible " +
						"invoice, up to its amount due. An invoice with an in-progress " +
						"payment returns 409 INVOICE_PAYMENT_IN_PROGRESS. A retry that " +
						"finds nothing left to apply returns the invoice unchanged.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The invoice's identifier",
						},
					],
					responses: {
						"200": {
							description: "Balance applied to the invoice",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
									example: {
										...invoiceExample,
										status: "PAID",
										amount_paid: 250000,
										balance_applied: 250000,
										amount_due: 0,
										finalized_at: 1756290000,
										paid_at: 1756293600,
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Invoice cannot receive a balance application",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FINALIZED",
										"INVOICE_ALREADY_PAID",
										"INVOICE_ALREADY_VOIDED",
										"INVALID_STATUS_TRANSITION",
									]),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The invoice has a payment intent in progress; apply the balance after it ends",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["INVOICE_PAYMENT_IN_PROGRESS"],
										{
											context: {
												type: "object",
												properties: {
													payment_intent_id: {
														type: "string",
														description:
															"The in-progress payment intent on the invoice",
													},
												},
											},
										},
									),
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
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findInvoiceById(id);

				if (!existing) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						existing.test_clock_id,
					),
					async () => {
						transitionInvoice(existing.status as InvoiceStatus, {
							type: "PAY",
						});

						const result = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const application = await applyBalanceToInvoice(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									{ invoiceId: id, onPaymentInProgress: "throw" },
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
									},
								);
								const { applied, invoice } = application;
								if (applied > 0) {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "invoice",
										object_id: id,
										changes: {
											before: {
												amount_paid: invoice.amount_paid - applied,
												balance_applied: invoice.balance_applied - applied,
												amount_due: invoice.amount_due + applied,
												status: existing.status,
											},
											after: {
												amount_paid: invoice.amount_paid,
												balance_applied: invoice.balance_applied,
												amount_due: invoice.amount_due,
												status: invoice.status,
											},
										},
										api_version: ctx.context.version,
										...getInvoiceAuditContext(ctx),
									});
								}
								return application;
							},
							{ requireTransaction: true },
						);

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "invoice.apply_balance",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									events: result.events,
								});
								emitEvent(ctx.context, {
									type: "invoice.balance_applied",
									data: buildEventData({
										domain: "invoice",
										action: "balance_applied",
										resource: result.invoice,
										request: getInvoiceEventRequestMeta(
											ctx,
											"/invoices/:id/apply_balance",
											startedAt,
											200,
										),
										details: {
											applied: result.applied,
											previousStatus: existing.status,
											balance_transaction_id: result.transaction?.id ?? null,
										},
									}),
								});
							},
						});
						await runSubscriptionRestoredEffects(ctx.context, result.restored);

						return ctx.json(result.invoice, { status: 200 });
					},
				);
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.apply_balance_failed",
					route: "/invoices/:id/apply_balance",
					startedAt,
					error,
					invoiceId: id,
				});
				throw error;
			}
		},
	);

export const listInvoices = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices",
		{
			method: "GET",
			operationId: "listInvoices",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: invoiceListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List invoices",
					tags: ["Invoices"],
					description:
						"List invoices, with optional filtering by customer, subscription, and status.",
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
							schema: publicIdOpenApi("in"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("in"),
							description: endingBeforeDescription,
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
						},
						{
							name: "subscription_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("sub"),
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["DRAFT", "OPEN", "PAID", "VOID", "UNCOLLECTIBLE"],
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of invoices",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: { $ref: "#/components/schemas/Invoice" },
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [invoiceExample],
										has_more: false,
										url: "/api/billing/invoices",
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
			const {
				limit,
				starting_after,
				ending_before,
				customer_id,
				subscription_id,
				status,
			} = ctx.query;

			try {
				const invoices = await ctx.context.internalAdapter.listInvoices(
					limit,
					starting_after,
					ending_before,
					{ customer_id, subscription_id, status } as { status: InvoiceStatus },
				);

				emitEvent(ctx.context, {
					type: "invoice.listed",
					data: buildEventData({
						domain: "invoice",
						action: "listed",
						resource: invoices,
						request: getInvoiceEventRequestMeta(
							ctx,
							"/invoices",
							startedAt,
							200,
						),
						details: {
							summary: {
								count: invoices.data.length,
								hasMore: invoices.has_more,
							},
							query: {
								limit: limit ?? null,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
								customer_id: customer_id ?? null,
								subscription_id: subscription_id ?? null,
								status: status ?? null,
							},
						},
					}),
				});

				return ctx.json(invoices, { status: 200 });
			} catch (error) {
				emitInvoiceFailure(ctx, {
					type: "invoice.list_failed",
					route: "/invoices",
					startedAt,
					error,
					input: {
						limit: limit ?? null,
						starting_after: starting_after ?? null,
						ending_before: ending_before ?? null,
						customer_id: customer_id ?? null,
						subscription_id: subscription_id ?? null,
						status: status ?? null,
					},
				});
				throw error;
			}
		},
	);
