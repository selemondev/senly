import { ApiError } from "@senly/errors";
import { createProviderLog } from "@senly/logger";
import {
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type { CreateEventInput } from "@/core/db/adapters/internal-adapter";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { PulledRecoveryOutcome } from "@/core/payments/pull-sweeper";
import {
	buildC2BConfirmationFromPull,
	processC2BConfirmation,
	processC2BValidation,
} from "@/core/providers/daraja/process";
import type { ParsedPullTransaction } from "@/core/providers/daraja/types";
import {
	getTrustedRequestIp,
	isAllowedDarajaCallbackIp,
} from "@/core/providers/daraja/utils";
import type {
	InvoiceResponse,
	PaymentIntentResponse,
	TransactionResponse,
} from "@/core/schemas";
import type {
	GenericEndpointContext,
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const C2B_MUTABLE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
] as const;

const C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

const C2B_REPLACED_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.FAILED,
	PaymentIntentStatus.CANCELED,
];

const isC2BMutablePaymentIntent = (
	paymentIntent: PaymentIntentResponse,
): boolean =>
	C2B_MUTABLE_PAYMENT_INTENT_STATUSES.includes(
		paymentIntent.status as (typeof C2B_MUTABLE_PAYMENT_INTENT_STATUSES)[number],
	) && !paymentIntent.provider_transaction_id;

const getInvoicePaymentDescription = (invoice: InvoiceResponse) =>
	invoice.description ?? `Payment for invoice ${invoice.number}`;

const paymentIntentNeedsC2BUpdate = (
	paymentIntent: PaymentIntentResponse,
	invoice: InvoiceResponse,
	phoneNumber: string,
) =>
	paymentIntent.phone_number !== phoneNumber ||
	paymentIntent.amount !== invoice.amount_due ||
	paymentIntent.description !== getInvoicePaymentDescription(invoice);

type InvoicePaymentIntentEnsureResult = {
	paymentIntent: PaymentIntentResponse;
	created: boolean;
	updated: boolean;
	previousPaymentIntent?: PaymentIntentResponse;
};

export const ensureInvoicePaymentIntent = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	phoneNumber: string,
): Promise<InvoicePaymentIntentEnsureResult> => {
	const existingPaymentIntent = invoice.payment_intent_id
		? await internalAdapter.findPaymentIntentById(invoice.payment_intent_id)
		: null;

	if (existingPaymentIntent) {
		if (existingPaymentIntent.status === PaymentIntentStatus.SUCCEEDED) {
			return {
				paymentIntent: existingPaymentIntent,
				created: false,
				updated: false,
			};
		}

		if (
			!C2B_REPLACED_PAYMENT_INTENT_STATUSES.includes(
				existingPaymentIntent.status,
			)
		) {
			const needsUpdate = paymentIntentNeedsC2BUpdate(
				existingPaymentIntent,
				invoice,
				phoneNumber,
			);

			if (!needsUpdate) {
				return {
					paymentIntent: existingPaymentIntent,
					created: false,
					updated: false,
				};
			}

			if (isC2BMutablePaymentIntent(existingPaymentIntent)) {
				const updatedPaymentIntent = await internalAdapter.updatePaymentIntent(
					existingPaymentIntent.id,
					{
						amount: invoice.amount_due,
						phone_number: phoneNumber,
						description: getInvoicePaymentDescription(invoice),
					},
				);

				return {
					paymentIntent: updatedPaymentIntent,
					created: false,
					updated: true,
					previousPaymentIntent: existingPaymentIntent,
				};
			}
		}
	}

	const paymentIntent = await internalAdapter.createPaymentIntent({
		amount: invoice.amount_due,
		currency: Currency.KES,
		phone_number: phoneNumber,
		customer_id: invoice.customer_id,
		provider: PaymentProviders.DARAJA,
		description: getInvoicePaymentDescription(invoice),
		invoice_id: invoice.id,
		subscription_id: invoice.subscription_id ?? undefined,
	});

	await internalAdapter.updateInvoice(invoice.id, {
		payment_intent_id: paymentIntent.id,
	});

	return {
		paymentIntent,
		created: true,
		updated: false,
		previousPaymentIntent: existingPaymentIntent ?? undefined,
	};
};

const createEventIfMissing = async (
	internalAdapter: InternalAdapter,
	eventInput: CreateEventInput,
) => {
	if (
		eventInput.idempotency_key &&
		(await internalAdapter.findEventByIdempotencyKey(
			eventInput.idempotency_key,
		))
	) {
		return;
	}

	await internalAdapter.createEvent(eventInput);
};

const c2bPaymentIntentSucceededEventKey = (providerTransactionId: string) =>
	generateEventIdempotencyKey(
		EventsEnum.PAYMENT_INTENT_UPDATED,
		`${PaymentProviders.DARAJA}:${providerTransactionId}:payment_intent_succeeded`,
	);

const c2bTransactionCreatedEventKey = (providerTransactionId: string) =>
	generateEventIdempotencyKey(
		EventsEnum.TRANSACTION_CREATED,
		`${PaymentProviders.DARAJA}:${providerTransactionId}`,
	);

const c2bInvoicePaidEventKey = (invoiceId: string) =>
	generateEventIdempotencyKey(EventsEnum.INVOICE_PAID, invoiceId);

const assertDarajaCallbackIp = (
	requestHeaders: Headers | undefined,
	trustedIpHeaders?: string[],
) => {
	const clientIp = requestHeaders
		? getTrustedRequestIp(requestHeaders, {
				trustedIpHeaders,
			})
		: null;

	if (!clientIp) {
		throw new ApiError(
			"Could not determine callback source IP",
			"DARAJA_CALLBACK_SOURCE_IP_MISSING",
			403,
		);
	}

	if (!isAllowedDarajaCallbackIp(clientIp)) {
		throw new ApiError(
			`Forbidden callback source IP: ${clientIp}`,
			"DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN",
			403,
		);
	}

	return clientIp;
};

type C2BProcessResult = Awaited<ReturnType<typeof processC2BConfirmation>>;

type C2BConfirmationAtomicResult = {
	receipt: PaymentReceiptRecord;
	paymentIntent: PaymentIntentResponse | null;
	transaction: TransactionResponse | null;
	invoice: InvoiceResponse | null;
	duplicate: boolean;
	events: CreateEventInput[];
};

// STRUCTURAL: `rawBody` is the untouched C2B request body (the route declares
// `body: z.unknown()`), persisted verbatim beside the decoded callback as the
// receipt's audit payload — it is whatever Safaricom posted, by design.
const buildC2BReceiptInput = (
	result: C2BProcessResult,
	rawBody: unknown,
	links?: {
		invoiceId?: string | null;
		paymentIntentId?: string | null;
		transactionId?: string | null;
	},
) => ({
	provider: PaymentProviders.DARAJA,
	provider_transaction_id: result.callback.transaction_id,
	payment_reference: result.callback.bill_ref_number,
	amount: result.callback.transaction_amount,
	provider_transaction_time: result.callback.transaction_time,
	provider_recorded_at: result.callback.transaction_at,
	receiver_account_id: result.callback.business_short_code,
	receiver_reference: result.callback.invoice_number,
	account_balance_snapshot: result.callback.org_account_balance,
	external_reference: result.callback.third_party_transaction_id,
	payer_phone_number: result.callback.msisdn,
	normalized_payer_phone_number: result.callback.normalized_msisdn,
	payer_phone_number_is_masked: result.callback.msisdn_is_masked,
	payer_first_name: result.callback.first_name,
	payer_middle_name: result.callback.middle_name,
	payer_last_name: result.callback.last_name,
	matched_invoice_id: links?.invoiceId ?? result.invoice_id,
	payment_intent_id: links?.paymentIntentId ?? result.payment_intent_id,
	transaction_record_id: links?.transactionId ?? result.transaction_record_id,
	raw_payload: {
		callback: result.callback,
		payload: rawBody as Record<string, unknown>,
	},
});

const primaryC2BEvent = (events: CreateEventInput[]) =>
	events.find(
		(event) =>
			event.type === EventsEnum.PAYMENT_INTENT_UPDATED &&
			String(event.idempotency_key ?? "").includes(":payment_intent_succeeded"),
	) ??
	events.find((event) => event.type === EventsEnum.PAYMENT_INTENT_CREATED) ??
	events[0] ??
	null;

const confirmMatchedDarajaC2BPaymentOnce = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	paymentPhoneNumber: string,
): Promise<C2BConfirmationAtomicResult> => {
	const change = await atomicStateChange(
		ctx.context.adapter,
		ctx.context.internalAdapter,
		{
			execute: async (): Promise<C2BConfirmationAtomicResult> => {
				if (!result.invoice_id) {
					throw new ApiError(
						"Matched C2B confirmation is missing an invoice id.",
						"C2B_CONFIRMATION_INVOICE_MISSING",
						400,
					);
				}

				const invoice = await ctx.context.internalAdapter.findInvoiceById(
					result.invoice_id,
				);

				if (!invoice) {
					throw new ApiError(
						`No invoice found with id: '${result.invoice_id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}

				const ensureResult = await ensureInvoicePaymentIntent(
					ctx.context.internalAdapter,
					invoice,
					paymentPhoneNumber,
				);

				let paymentIntent = ensureResult.paymentIntent;
				const events: CreateEventInput[] = [];

				if (ensureResult.created) {
					events.push({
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
					});
				}

				if (ensureResult.updated) {
					events.push({
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: paymentIntent,
							previous_attributes: {
								amount: ensureResult.previousPaymentIntent?.amount,
								phone_number: ensureResult.previousPaymentIntent?.phone_number,
								description: ensureResult.previousPaymentIntent?.description,
							},
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_UPDATED,
							`${paymentIntent.id}:c2b-safe-update`,
						),
					});
				}

				let receipt =
					await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
						PaymentProviders.DARAJA,
						result.callback.transaction_id,
					);

				const duplicate = Boolean(receipt);
				if (!receipt) {
					receipt = await ctx.context.internalAdapter.createPaymentReceipt(
						buildC2BReceiptInput(result, ctx.body, {
							invoiceId: invoice.id,
							paymentIntentId: paymentIntent.id,
						}),
					);
				}

				const previousPaymentIntentStatus = paymentIntent.status;
				let paymentIntentSucceeded = false;

				if (paymentIntent.status !== PaymentIntentStatus.SUCCEEDED) {
					const transitioned =
						await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
							paymentIntent.id,
							C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES,
							{
								status: PaymentIntentStatus.SUCCEEDED,
								provider_transaction_id: result.callback.transaction_id,
								provider_metadata: {
									callback: result.callback,
								},
								completed_at: new Date(result.callback.transaction_at * 1000),
							},
						);

					if (!transitioned) {
						// Lost the CAS. If another path (e.g. the STK callback worker)
						// already completed this intent, keep the receipt we just
						// inserted and continue idempotently — aborting here would roll
						// back the receipt for money that was actually received.
						const current =
							await ctx.context.internalAdapter.findPaymentIntentById(
								paymentIntent.id,
							);
						if (current?.status !== PaymentIntentStatus.SUCCEEDED) {
							throw new ApiError(
								`Payment intent '${paymentIntent.id}' cannot be completed from its current state.`,
								"INVALID_PROVIDER_STATE_TRANSITION",
								409,
							);
						}
						paymentIntent = current;
					} else {
						paymentIntent = transitioned;
						paymentIntentSucceeded = true;
					}
				}

				if (paymentIntentSucceeded) {
					events.push({
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: paymentIntent,
							previous_attributes: {
								status: previousPaymentIntentStatus,
							},
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bPaymentIntentSucceededEventKey(
							result.callback.transaction_id,
						),
					});
				} else if (
					paymentIntent.status === PaymentIntentStatus.SUCCEEDED &&
					paymentIntent.provider_transaction_id ===
						result.callback.transaction_id &&
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						c2bPaymentIntentSucceededEventKey(result.callback.transaction_id),
					))
				) {
					events.push({
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: paymentIntent,
							previous_attributes: {
								status: previousPaymentIntentStatus,
							},
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bPaymentIntentSucceededEventKey(
							result.callback.transaction_id,
						),
					});
				}

				let transaction =
					await ctx.context.internalAdapter.findTransactionByProviderReference(
						result.callback.transaction_id,
					);
				let transactionCreated = false;

				if (!transaction) {
					transaction = await ctx.context.internalAdapter.createTransaction({
						customer_id: invoice.customer_id,
						payment_intent_id: paymentIntent.id,
						amount: result.callback.transaction_amount,
						type: Transaction.PAYMENT,
						status: TransactionStatus.COMPLETED,
						payment_provider: PaymentProviders.DARAJA,
						provider_reference: result.callback.transaction_id,
						provider_metadata: {
							callback: result.callback,
						},
						description: `Daraja payment for invoice ${invoice.number}`,
						metadata: {
							invoice_number: invoice.number,
						},
					});
					transactionCreated = true;
				}

				if (transactionCreated) {
					events.push({
						type: EventsEnum.TRANSACTION_CREATED,
						data: { transaction },
						object_type: "transaction",
						object_id: transaction.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bTransactionCreatedEventKey(
							result.callback.transaction_id,
						),
					});
				} else if (
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						c2bTransactionCreatedEventKey(result.callback.transaction_id),
					))
				) {
					events.push({
						type: EventsEnum.TRANSACTION_CREATED,
						data: { transaction },
						object_type: "transaction",
						object_id: transaction.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bTransactionCreatedEventKey(
							result.callback.transaction_id,
						),
					});
				}

				if (
					receipt.matched_invoice_id !== invoice.id ||
					receipt.payment_intent_id !== paymentIntent.id ||
					receipt.transaction_record_id !== transaction.id
				) {
					receipt = await ctx.context.internalAdapter.updatePaymentReceipt(
						receipt.id,
						{
							matched_invoice_id: invoice.id,
							payment_intent_id: paymentIntent.id,
							transaction_record_id: transaction.id,
						},
					);
				}

				const paidInvoice =
					await ctx.context.internalAdapter.payInvoiceIfCurrent(
						invoice.id,
						[InvoiceStatus.OPEN],
						{
							paid_at: result.callback.transaction_at,
							...(invoice.payment_method_id !== null && {
								payment_method_id: invoice.payment_method_id,
							}),
						},
					);

				const currentInvoice =
					paidInvoice ??
					(await ctx.context.internalAdapter.findInvoiceById(invoice.id));

				if (paidInvoice) {
					events.push({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice: paidInvoice },
						object_type: "invoice",
						object_id: invoice.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bInvoicePaidEventKey(invoice.id),
					});
				} else if (
					currentInvoice?.status === InvoiceStatus.PAID &&
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						c2bInvoicePaidEventKey(invoice.id),
					))
				) {
					events.push({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice: currentInvoice },
						object_type: "invoice",
						object_id: invoice.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bInvoicePaidEventKey(invoice.id),
					});
				}

				return {
					receipt,
					paymentIntent,
					transaction,
					invoice: currentInvoice,
					duplicate,
					events,
				};
			},
			event: (confirmation) => primaryC2BEvent(confirmation.events),
			afterEvent: async ({ result: confirmation, event }) => {
				const primaryKey = event.idempotency_key;
				for (const eventInput of confirmation.events) {
					if (eventInput.idempotency_key === primaryKey) {
						continue;
					}

					await createEventIfMissing(ctx.context.internalAdapter, eventInput);
				}
			},
		},
	);

	return change.result;
};

export const confirmMatchedDarajaC2BPayment = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	paymentPhoneNumber: string,
) => {
	try {
		return await confirmMatchedDarajaC2BPaymentOnce(
			ctx,
			result,
			paymentPhoneNumber,
		);
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) {
			throw error;
		}

		return confirmMatchedDarajaC2BPaymentOnce(ctx, result, paymentPhoneNumber);
	}
};

/**
 * Recover one pulled C2B transaction through the SAME match→settle path a live
 * confirmation takes: map it to a C2B body, run `processC2BConfirmation` (which
 * dedups on TransID), and settle a matched, non-duplicate result. Convergence
 * with a later live callback is guaranteed by that dedup — the second ingestion
 * sees the existing receipt and never double-posts. Reused by the periodic Pull
 * recovery sweep with a synthetic context: the settle reads `ctx.context.*` plus
 * `ctx.body` (the raw payload stored on the receipt), so we pass the
 * reconstructed C2B body — no HTTP request is required.
 */
export const recoverPulledC2BTransaction = async (
	ctx: GenericEndpointContext,
	pull: ParsedPullTransaction,
): Promise<PulledRecoveryOutcome> => {
	const body = buildC2BConfirmationFromPull(pull);
	const result = await processC2BConfirmation(ctx.context, body);

	// Settle a matched result FIRST — exactly as the live confirmation route does.
	// A payment that arrived before its invoice was OPEN is stored as an unmatched
	// receipt; when the invoice later opens, the re-match returns duplicate:true AND
	// matched:true with invoice_id set. Short-circuiting on `duplicate` before this
	// check (the previous behavior) stranded that payment unsettled forever. `handled`
	// is set only once the receipt is already fully processed, so those are skipped
	// here and fall through to the duplicate branch (re-settling would be a no-op).
	if (result.matched && result.invoice_id && !result.handled) {
		// Supply the reconstructed body so the recovered payment_receipt records a
		// raw payload just like a live callback would.
		await confirmMatchedDarajaC2BPayment(
			{ ...ctx, body },
			result,
			result.callback.normalized_msisdn ?? result.callback.msisdn,
		);
		return "recovered";
	}

	if (result.duplicate) return "duplicate";

	// Genuinely unmatched on first sighting: persist an unmatched receipt just like
	// the live route (line ~960) so the inbound money is visible for operator
	// reconciliation AND every subsequent sweep dedupes on its TransID instead of
	// re-processing the same row as "unmatched" forever.
	try {
		await atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
			execute: () =>
				ctx.context.internalAdapter.createPaymentReceipt(
					buildC2BReceiptInput(result, body),
				),
			event: () => null,
		});
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) {
			throw error;
		}
	}
	return "unmatched";
};

export const receiveDarajaC2BValidation = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/providers/daraja/c2b/validation",
		{
			method: "POST",
			operationId: "receiveDarajaC2BValidation",
			use: [requestIdMiddleware, rateLimiter.create],
			body: z.unknown(),
			metadata: {
				SERVER_ONLY: true,
				openapi: openapi({
					summary: "Validate a Daraja C2B payment",
					tags: ["Providers"],
					description: "Receive Daraja C2B validation callbacks.",
					responses: {
						"200": {
							description: "Validation processed successfully",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid callback payload",
							headers: { ...commonHeaders },
						},
						"403": {
							description: "Forbidden callback source",
							headers: { ...commonHeaders },
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = Date.now();
			try {
				const clientIp = assertDarajaCallbackIp(
					ctx.request?.headers,
					ctx.context.options.trustedIpHeaders,
				);
				const providerLog = createProviderLog({
					provider: {
						provider: PaymentProviders.DARAJA,
						callbackType: "c2b.validation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/validation",
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
						ip: clientIp,
					},
				});

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.validation.received`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.validation.received",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/validation",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
					}),
				});

				const result = await processC2BValidation(ctx.context, ctx.body);
				providerLog.set({
					outcome:
						String(result.validation_response.ResultCode) === "0"
							? "success"
							: "ignored",
					details: {
						validation_enabled: result.validation_enabled,
						result_code: result.validation_response.ResultCode,
						result_desc: result.validation_response.ResultDesc,
					},
				});

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.validation.processed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.validation.processed",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/validation",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
						details: result,
					}),
				});
				providerLog.info("Daraja C2B validation processed", {
					request: {
						statusCode: 200,
						durationMs: getDurationMs(startedAt),
					},
				});

				return ctx.json(result.validation_response, { status: 200 });
			} catch (error) {
				const providerLog = createProviderLog({
					provider: {
						provider: PaymentProviders.DARAJA,
						callbackType: "c2b.validation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/validation",
						statusCode:
							error instanceof ApiError ? Number(error.statusCode) : 500,
						durationMs: getDurationMs(startedAt),
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
					},
					outcome: "failed",
					error: getErrorMeta(error),
				});
				providerLog.error(error instanceof Error ? error : String(error));
				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.validation.failed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.validation.failed",
						outcome: "failed",
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/validation",
							statusCode:
								error instanceof ApiError ? Number(error.statusCode) : 500,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
					}),
				});
				throw error;
			}
		},
	);

export const receiveDarajaC2BConfirmation = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/providers/daraja/c2b/confirmation",
		{
			method: "POST",
			operationId: "receiveDarajaC2BConfirmation",
			use: [requestIdMiddleware, rateLimiter.create],
			body: z.unknown(),
			metadata: {
				SERVER_ONLY: true,
				openapi: openapi({
					summary: "Confirm a Daraja C2B payment",
					tags: ["Providers"],
					description: "Receive Daraja C2B confirmation callbacks.",
					responses: {
						"200": {
							description: "Confirmation processed successfully",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid callback payload",
							headers: { ...commonHeaders },
						},
						"403": {
							description: "Forbidden callback source",
							headers: { ...commonHeaders },
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = Date.now();
			try {
				const clientIp = assertDarajaCallbackIp(
					ctx.request?.headers,
					ctx.context.options.trustedIpHeaders,
				);
				const providerLog = createProviderLog({
					provider: {
						provider: PaymentProviders.DARAJA,
						callbackType: "c2b.confirmation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/confirmation",
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
						ip: clientIp,
					},
				});

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.confirmation.received`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.confirmation.received",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/confirmation",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
					}),
				});

				const result = await processC2BConfirmation(ctx.context, ctx.body);
				providerLog.set({
					provider: {
						providerTransactionId: result.callback.transaction_id,
					},
					payment: {
						invoiceId: result.invoice_id ?? null,
						paymentIntentId: result.payment_intent_id ?? null,
					},
					outcome: result.duplicate
						? "duplicate"
						: result.matched
							? "success"
							: "ignored",
					details: {
						matched: result.matched,
						duplicate: result.duplicate,
						handled: result.handled,
					},
				});

				if (result.matched && result.invoice_id) {
					const invoice = await ctx.context.internalAdapter.findInvoiceById(
						result.invoice_id,
					);

					if (!invoice) {
						throw new ApiError(
							`No invoice found with id: '${result.invoice_id}'`,
							"INVOICE_NOT_FOUND",
							404,
						);
					}

					const customer = await ctx.context.internalAdapter.findCustomerById(
						invoice.customer_id,
					);

					if (!customer) {
						throw new ApiError(
							`Customer '${invoice.customer_id}' not found`,
							"CUSTOMER_NOT_FOUND",
							404,
						);
					}

					const invoicePaymentMethod = invoice.payment_method_id
						? await ctx.context.internalAdapter.findPaymentMethodById(
								invoice.payment_method_id,
							)
						: null;
					const customerDefaultPaymentMethod = customer.default_payment_method
						? await ctx.context.internalAdapter.findPaymentMethodById(
								customer.default_payment_method,
							)
						: null;

					const paymentPhoneNumber =
						result.callback.normalized_msisdn ??
						invoicePaymentMethod?.phone_number ??
						customerDefaultPaymentMethod?.phone_number ??
						invoice.customer_phone ??
						customer.phone_number ??
						result.callback.msisdn;

					if (paymentPhoneNumber) {
						await confirmMatchedDarajaC2BPayment(
							ctx,
							result,
							paymentPhoneNumber,
						);
					}
				} else if (!result.duplicate) {
					try {
						await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: () =>
									ctx.context.internalAdapter.createPaymentReceipt(
										buildC2BReceiptInput(result, ctx.body),
									),
								event: () => null,
							},
						);
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) {
							throw error;
						}
					}
				}

				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.confirmation.processed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.confirmation.processed",
						resource: {
							provider: PaymentProviders.DARAJA,
						},
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/confirmation",
							statusCode: 200,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
						related: {
							clientIp,
						},
						details: result,
					}),
				});
				providerLog.info("Daraja C2B confirmation processed", {
					request: {
						statusCode: 200,
						durationMs: getDurationMs(startedAt),
					},
				});

				return ctx.json(
					{ ResultCode: 0, ResultDesc: "Accepted" },
					{ status: 200 },
				);
			} catch (error) {
				const providerLog = createProviderLog({
					provider: {
						provider: PaymentProviders.DARAJA,
						callbackType: "c2b.confirmation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/confirmation",
						statusCode:
							error instanceof ApiError ? Number(error.statusCode) : 500,
						durationMs: getDurationMs(startedAt),
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
					},
					outcome: "failed",
					error: getErrorMeta(error),
				});
				providerLog.error(error instanceof Error ? error : String(error));
				emitEvent(ctx.context, {
					type: `${PaymentProviders.DARAJA.toLowerCase()}.c2b.confirmation.failed`,
					data: buildEventData({
						domain: PaymentProviders.DARAJA.toLowerCase(),
						action: "c2b.confirmation.failed",
						outcome: "failed",
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/confirmation",
							statusCode:
								error instanceof ApiError ? Number(error.statusCode) : 500,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
					}),
				});
				throw error;
			}
		},
	);
