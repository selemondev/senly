import { ApiError, IdempotencyKeyRequiredError } from "@senly/errors";
import { AuditAction, AuditActor } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type { SenlyRequestEventMeta } from "@/core/api/utils/event-schema";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { openapi } from "@/core/api/utils/openapi";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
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
import { runWithTransaction } from "@/core/context";
import { realClock, runWithClock } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import {
	creditPaymentReceipt as creditReceiptToBalance,
	describePaymentReceipt,
	listPaymentReceipts as readPaymentReceipts,
} from "@/core/payments/credit-payment-receipt";
import { validateOperatorActor } from "@/core/payments/operator-actor";
import {
	assetHighValueFrom,
	operatorApprovalReasons,
	operatorWriterOf,
	requestOperatorApproval,
	resolutionCarriesBuyerClaim,
} from "@/core/payments/operator-controls";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import { reassignPaymentReceiptCredit as reassignReceiptCredit } from "@/core/payments/reassign-credit";
import {
	asReceiptReviewSource,
	isReceiptReviewableStatus,
	readPaymentReceiptReviewContext,
	registryPayerCanonicalizer,
} from "@/core/payments/receipt-review";
import {
	checkReceiptResolvable,
	resolvePaymentReceipt as resolveReceipt,
	resolveReceiptClockId,
} from "@/core/payments/resolve-payment-receipt";
import type {
	OperatorApprovalRequest,
	PaymentReceiptCreditRequest,
	PaymentReceiptListRequest,
	PaymentReceiptReassignCreditRequest,
	PaymentReceiptResolveRequest,
	PaymentReceiptResponse,
} from "@/core/schemas";
import {
	paymentReceiptCreditRequestSchema,
	paymentReceiptListRequestSchema,
	paymentReceiptReassignCreditRequestSchema,
	paymentReceiptResolveRequestSchema,
	paymentReceiptRetrieveRequestSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";
import { operatorApprovalOpenApiSchema } from "../operator-approvals";

type ReceiptRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getReceiptRequestMeta = (
	ctx: ReceiptRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): SenlyRequestEventMeta => ({
	requestId: ctx.context.requestId ?? null,
	method: ctx.request?.method ?? null,
	route,
	statusCode,
	durationMs: getDurationMs(startedAt),
	userAgent: ctx.request?.headers.get("user-agent") ?? null,
	forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
	realIp: ctx.request?.headers.get("x-real-ip") ?? null,
});

const emitReceiptFailure = (
	ctx: ReceiptRouteContext,
	options: {
		action: string;
		route: string;
		startedAt: number;
		error: unknown;
		receiptId?: string;
	},
) => {
	const errorMeta = getErrorMeta(options.error);
	emitEvent(ctx.context, {
		type: `payment_receipt.${options.action}`,
		data: buildEventData({
			domain: "payment_receipt",
			action: options.action,
			outcome: "failed",
			resource: options.receiptId ? { id: options.receiptId } : null,
			request: getReceiptRequestMeta(
				ctx,
				options.route,
				options.startedAt,
				errorMeta.statusCode,
			),
			error: errorMeta,
		}),
	});
};

const paymentReceiptOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: {
			type: "string",
			description: "Unique payment receipt identifier",
		},
		object: {
			type: "string",
			enum: ["payment_receipt"],
		},
		amount: {
			type: "integer",
			description: "Amount paid in minor units",
		},
		receipt_number: {
			type: "string",
			description: "M-PESA receipt number (TransID)",
		},
		account_reference: {
			type: "string",
			description: "Account number the payer entered (BillRefNumber)",
		},
		payer_name: {
			type: "string",
			nullable: true,
			description: "Payer name as M-PESA reported it",
		},
		payer_phone_number: {
			type: "string",
			description: "Masked payer phone number",
		},
		payer: {
			type: "object",
			nullable: true,
			properties: {
				type: { type: "string", enum: ["phone", "address"] },
				display: { type: "string" },
			},
			required: ["type", "display"],
			description: "Masked payer identifier",
		},
		payment_line: {
			type: "object",
			nullable: true,
			properties: {
				text: { type: "string" },
				explorer_url: { type: "string", nullable: true },
			},
			required: ["text", "explorer_url"],
			description: "Human-readable network and receipt reference line",
		},
		status: {
			type: "string",
			enum: [
				"matched",
				"credited",
				"unmatched",
				"unverified",
				"held",
				"needs_review",
				"ignored",
				"dropped",
			],
			description:
				"matched: paid an invoice. credited: added to a customer balance. unmatched: names no invoice and waits to be resolved. unverified: not yet confirmed with the provider. held: part payment awaiting remainder. needs_review: flagged for operator review. ignored: resolved as ignored. dropped: unconfirmed and dropped.",
		},
		lifecycle_status: {
			type: "string",
			enum: [
				"DETECTED",
				"FINAL",
				"HELD",
				"SETTLED",
				"NEEDS_REVIEW",
				"UNMATCHED",
				"IGNORED",
				"DROPPED",
			],
			description: "Underlying receipt lifecycle state",
		},
		currency: {
			type: "string",
			description: "Three-letter ISO currency code",
		},
		network: {
			type: "string",
			description: "Payment network identifier",
		},
		asset_id: {
			type: "string",
			description: "Asset identifier on the network",
		},
		asset_amount: {
			type: "string",
			description: "Amount received in asset base units",
		},
		payer_identifier: {
			type: "string",
			nullable: true,
			description: "Full sender identifier recorded on the receipt",
		},
		review_reason: {
			type: "string",
			nullable: true,
			description: "Reason this receipt requires operator review, if any",
		},
		screening: {
			type: "object",
			nullable: true,
			properties: {
				status: {
					type: "string",
					enum: ["clear", "flagged", "blocked", "unknown"],
				},
				reason: { type: "string", nullable: true },
				provider: { type: "string", nullable: true },
				checked_at: { type: "integer", nullable: true },
			},
			required: ["status", "reason", "provider", "checked_at"],
		},
		resolution: {
			type: "object",
			nullable: true,
			properties: {
				action: {
					type: "string",
					enum: ["apply_to_attempt", "credit_customer", "ignore"],
				},
				actor: { type: "string" },
				note: { type: "string" },
				resolved_at: { type: "integer" },
				payment_attempt_id: { type: "string", nullable: true },
				customer_id: { type: "string", nullable: true },
				override_screening: { type: "boolean" },
				confirm_competing_hints: { type: "boolean" },
				transfer_predates_attempt: { type: "boolean" },
			},
			required: [
				"action",
				"actor",
				"note",
				"resolved_at",
				"payment_attempt_id",
				"customer_id",
			],
		},
		hinting_attempts: {
			type: "array",
			description:
				"Payment attempts whose buyer-submitted hint reference matches this receipt",
			items: {
				type: "object",
				properties: {
					attempt_id: { type: "string" },
					payment_intent_id: { type: "string" },
					customer_id: { type: "string", nullable: true },
					invoice_id: { type: "string", nullable: true },
					status: { type: "string" },
					flow: { type: "string" },
					amount: { type: "integer" },
					currency: { type: "string" },
					asset_id: { type: "string" },
					asset_symbol: { type: "string" },
					asset_decimals: { type: "integer" },
					asset_amount: { type: "string" },
					asset_amount_received: { type: "string" },
					shortfall_base_units: { type: "string" },
					shortfall_display: { type: "string", nullable: true },
					hint_reference: { type: "string", nullable: true },
					payer_identifier: { type: "string", nullable: true },
					payer_matches_sender: { type: "string", enum: ["claimed", "none"] },
					predates_attempt: { type: "boolean" },
					created_at: { type: "integer" },
					expires_at: { type: "integer", nullable: true },
				},
			},
		},
		suggested_matches: {
			type: "object",
			description: "Candidate late and short payment attempts for review",
			properties: {
				late: { type: "array", items: { type: "object" } },
				short: { type: "array", items: { type: "object" } },
			},
		},
		remainder: {
			type: "object",
			nullable: true,
			properties: {
				attempt_id: { type: "string" },
				amount: { type: "string" },
				offset: { type: "string" },
				match_key: { type: "string" },
			},
		},
		correction_refund_id: {
			type: "string",
			nullable: true,
			description: "Resolution correction refund ID when credit was reassigned",
		},
		invoice_id: {
			type: "string",
			nullable: true,
			description: "Invoice the receipt paid",
		},
		customer_id: {
			type: "string",
			nullable: true,
			description: "Customer the receipt paid or credited",
		},
		payment_intent_id: {
			type: "string",
			nullable: true,
			description: "Payment intent that records the money",
		},
		occurred_at: {
			type: "integer",
			description: "Unix timestamp when the payment occurred on the network",
		},
		recorded_at: {
			type: "integer",
			description: "Unix timestamp when Senly recorded the receipt",
		},
		settled_at: {
			type: "integer",
			nullable: true,
			description: "Unix timestamp when the receipt settled, or null",
		},
		created_at: {
			type: "integer",
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"amount",
		"receipt_number",
		"account_reference",
		"payer_name",
		"payer_phone_number",
		"payer",
		"payment_line",
		"status",
		"invoice_id",
		"customer_id",
		"payment_intent_id",
		"occurred_at",
		"recorded_at",
		"settled_at",
		"created_at",
	],
};

const paymentReceiptExample = {
	id: "rcpt_01923f3a-7c2e-7000-8000-000000000070",
	object: "payment_receipt",
	amount: 150000,
	receipt_number: "TK81AB2CDE",
	account_reference: "INV-0042",
	payer_name: "Jane Wanjiru",
	payer_phone_number: "07••••5678",
	payer: { type: "phone", display: "+254•••5678" },
	payment_line: { text: "M-PESA TK81AB2CDE", explorer_url: null },
	status: "credited",
	invoice_id: "in_01923f3a-7c2e-7000-8000-000000000042",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000071",
	occurred_at: 1756289990,
	recorded_at: 1756290000,
	settled_at: 1756290005,
	created_at: 1756290000,
};

const receiptIdParameter = {
	name: "id",
	in: "path" as const,
	required: true,
	description: "The payment receipt's identifier",
};

export const listPaymentReceipts = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_receipts",
		{
			method: "GET",
			operationId: "listPaymentReceipts",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: paymentReceiptListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as PaymentReceiptListRequest,
				},
				openapi: openapi({
					summary: "List payment receipts",
					tags: ["Payment Receipts"],
					description:
						"List paybill payment receipts, newest first, with cursor-based pagination. Filters by status, customer and creation time.",
					parameters: [
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: [
									"matched",
									"credited",
									"unmatched",
									"unverified",
									"held",
									"needs_review",
									"ignored",
									"dropped",
								],
							},
							description: "Only receipts with this status",
						},
						{
							name: "review_reason",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: "Only receipts with this review_reason",
						},
						{
							name: "customer",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: "Only receipts that paid or credited this customer",
						},
						...(
							[
								"created_gt",
								"created_gte",
								"created_lt",
								"created_lte",
							] as const
						).map((name) => ({
							name,
							in: "query" as const,
							required: false,
							schema: { type: "integer" },
							description: `Only receipts with created_at ${name.slice(8)} this Unix timestamp`,
						})),
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
								description: "Number of receipts to return. Between 1 and 100.",
							},
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "A paginated list of payment receipts",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: paymentReceiptOpenApiSchema,
											},
											has_more: {
												type: "boolean",
												description:
													"Whether there are more results beyond this page.",
											},
											url: {
												type: "string",
												description: "The URL for this list endpoint.",
											},
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [paymentReceiptExample],
										has_more: false,
										url: "/api/billing/payment_receipts",
									},
								},
							},
						},
						"400": {
							description: "Invalid query parameters",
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
			try {
				const receipts = await readPaymentReceipts(
					ctx.context.adapter,
					ctx.query,
					{
						networkDirectory: ctx.context.networkDirectory,
						...paymentLineOptionsFor(ctx.context.paymentRegistry),
					},
				);

				emitEvent(ctx.context, {
					type: "payment_receipt.listed",
					data: buildEventData({
						domain: "payment_receipt",
						action: "listed",
						resource: receipts,
						request: getReceiptRequestMeta(
							ctx,
							"/payment_receipts",
							startedAt,
							200,
						),
						details: {
							summary: {
								count: receipts.data.length,
								hasMore: receipts.has_more,
							},
							query: {
								status: ctx.query.status ?? null,
								customer: ctx.query.customer ?? null,
								limit: ctx.query.limit,
								starting_after: ctx.query.starting_after ?? null,
								ending_before: ctx.query.ending_before ?? null,
							},
						},
					}),
				});

				return ctx.json(receipts, { status: 200 });
			} catch (error) {
				emitReceiptFailure(ctx, {
					action: "list_failed",
					route: "/payment_receipts",
					startedAt,
					error,
				});
				throw error;
			}
		},
	);

export const retrievePaymentReceipt = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_receipts/:id",
		{
			method: "GET",
			operationId: "retrievePaymentReceipt",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: paymentReceiptRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a payment receipt",
					tags: ["Payment Receipts"],
					description: "Retrieve a paybill payment receipt by its ID.",
					parameters: [receiptIdParameter],
					responses: {
						"200": {
							description: "Payment receipt retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentReceiptOpenApiSchema,
									example: paymentReceiptExample,
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment receipt not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_FOUND",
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
				const rawId = stripPrefix(id);
				const row = await getAdapterOperations(ctx.context.adapter).findOne(
					"payment_receipts",
					[{ field: "id", value: rawId }],
				);
				if (!row) {
					throw new ApiError(
						`No payment receipt found with id: '${id}'`,
						"PAYMENT_RECEIPT_NOT_FOUND",
						404,
					);
				}
				const [described, review] = await Promise.all([
					describePaymentReceipt(ctx.context.adapter, row, {
						networkDirectory: ctx.context.networkDirectory,
						...paymentLineOptionsFor(ctx.context.paymentRegistry),
					}),
					readPaymentReceiptReviewContext(
						ctx.context.adapter,
						asReceiptReviewSource(row),
						registryPayerCanonicalizer(ctx.context.paymentRegistry),
					),
				]);
				const receipt = {
					...described,
					hinting_attempts: review.hintingAttempts,
					suggested_matches: review.suggestedMatches,
				};

				emitEvent(ctx.context, {
					type: "payment_receipt.retrieved",
					data: buildEventData({
						domain: "payment_receipt",
						action: "retrieved",
						resource: receipt,
						request: getReceiptRequestMeta(
							ctx,
							"/payment_receipts/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(receipt, { status: 200 });
			} catch (error) {
				emitReceiptFailure(ctx, {
					action: "retrieve_failed",
					route: "/payment_receipts/:id",
					startedAt,
					error,
					receiptId: id,
				});
				throw error;
			}
		},
	);

export const creditPaymentReceipt = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_receipts/:id/credit",
		{
			method: "POST",
			operationId: "creditPaymentReceipt",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentReceiptRetrieveRequestSchema,
			body: paymentReceiptCreditRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentReceiptCreditRequest,
				},
				openapi: openapi({
					summary: "Credit a payment receipt",
					tags: ["Payment Receipts"],
					description:
						"Credit an unmatched paybill receipt to a customer's balance. With apply_to_invoice, the balance then pays that invoice in full or in part. Sending the same request again returns the credited receipt and credits nothing twice.",
					parameters: [receiptIdParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										customer: {
											type: "string",
											description: "Customer whose balance receives the money",
										},
										apply_to_invoice: {
											type: "string",
											description:
												"OPEN or UNCOLLECTIBLE invoice of that customer that the balance pays",
										},
									},
									required: ["customer"],
								},
								example: {
									customer: "cus_01923f3a-7c2e-7000-8000-000000000001",
									apply_to_invoice: "in_01923f3a-7c2e-7000-8000-000000000042",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment receipt credited",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentReceiptOpenApiSchema,
									example: paymentReceiptExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, or the invoice belongs to another customer",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"INVALID_JSON",
											"VALIDATION_ERROR",
											"INVOICE_CUSTOMER_MISMATCH",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment receipt, customer or invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The receipt already went to an invoice, a customer or another payment, has conflicting confirmations, is not yet confirmed with Safaricom, or the invoice cannot take the balance now",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"PAYMENT_RECEIPT_ALREADY_APPLIED",
											"PAYMENT_RECEIPT_UNVERIFIED",
											"PAYMENT_RECEIPT_CONFLICTING",
											"INVOICE_NOT_OPEN",
											"INVOICE_PAYMENT_IN_PROGRESS",
										],
										{
											context: {
												type: "object",
												properties: {
													invoice_id: {
														type: "string",
														description:
															"Invoice the receipt already paid (PAYMENT_RECEIPT_ALREADY_APPLIED)",
													},
													customer_id: {
														type: "string",
														description:
															"Customer the receipt already credited (PAYMENT_RECEIPT_ALREADY_APPLIED)",
													},
													payment_intent_id: {
														type: "string",
														description:
															"The payment that already recorded the receipt (PAYMENT_RECEIPT_ALREADY_APPLIED), or the in-progress payment on the invoice (INVOICE_PAYMENT_IN_PROGRESS)",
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
			const { customer: customerId, apply_to_invoice } = ctx.body;
			try {
				const customer =
					await ctx.context.internalAdapter.findCustomerById(customerId);
				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${customerId}'`,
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
						const credit = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const result = await creditReceiptToBalance(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									{
										receiptId: id,
										customerId,
										applyToInvoiceId: apply_to_invoice,
									},
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
										paymentRegistry: ctx.context.paymentRegistry,
									},
								);
								if (result.created) {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "payment_receipt",
										object_id: result.receipt.id,
										changes: {
											before: { status: "unmatched" },
											after: {
												status: result.receipt.status,
												customer_id: result.receipt.customer_id,
												invoice_id: result.receipt.invoice_id,
												payment_intent_id: result.receipt.payment_intent_id,
											},
										},
										api_version: ctx.context.version,
										ip_address: getAuditIpAddress(
											ctx.request,
											ctx.context.options,
										),
										user_agent:
											ctx.request?.headers.get("user-agent") ?? undefined,
										...(ctx.context.requestId
											? { metadata: { request_id: ctx.context.requestId } }
											: {}),
									});
								}
								return result;
							},
							{ requireTransaction: true },
						);

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "payment_receipt.credit",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									events: credit.events,
									applications: credit.application ? [credit.application] : [],
								});
								emitEvent(ctx.context, {
									type: "payment_receipt.credited",
									data: buildEventData({
										domain: "payment_receipt",
										action: "credited",
										resource: credit.receipt,
										request: getReceiptRequestMeta(
											ctx,
											"/payment_receipts/:id/credit",
											startedAt,
											200,
										),
										details: {
											created: credit.created,
											applied: credit.application?.applied ?? 0,
										},
									}),
								});
							},
						});

						return ctx.json(credit.receipt, { status: 200 });
					},
				);
			} catch (error) {
				emitReceiptFailure(ctx, {
					action: "credit_failed",
					route: "/payment_receipts/:id/credit",
					startedAt,
					error,
					receiptId: id,
				});
				throw error;
			}
		},
	);

export const resolvePaymentReceipt = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_receipts/:id/resolve",
		{
			method: "POST",
			operationId: "resolvePaymentReceipt",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentReceiptRetrieveRequestSchema,
			body: paymentReceiptResolveRequestSchema,
			metadata: {
				$Infer: {
					// SAFETY: better-call $Infer marker is never read at runtime and carries only the body request type.
					body: {} as PaymentReceiptResolveRequest,
				},
				openapi: openapi({
					summary: "Resolve a payment receipt",
					tags: ["Payment Receipts"],
					description:
						"Resolve an UNMATCHED or NEEDS_REVIEW payment receipt by applying it to an attempt, crediting a customer balance, or ignoring it. Requires an Idempotency-Key header. A retry with the same key and body returns the first response with no second effect. A resolution that sets override_screening, confirm_competing_hints or transfer_predates_attempt, applies or credits a receipt a buyer reported, applies the receipt to an attempt whose buyer reported a transaction, or whose asset amount is at or above the asset's high_value_from, answers 202 with a pending operator approval and changes nothing until POST /operator_approvals/:id/approve runs it.",
					parameters: [receiptIdParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										actor: {
											type: "string",
											minLength: 3,
											maxLength: 64,
											description:
												"Operator identifier (3-64 characters, cannot start with 'studio:')",
										},
										action: {
											type: "string",
											enum: ["apply_to_attempt", "credit_customer", "ignore"],
											description: "Resolution action to apply",
										},
										note: {
											type: "string",
											minLength: 1,
											maxLength: 1000,
											description: "Required operator audit note",
										},
										payment_attempt: {
											type: "string",
											description:
												"Target payment attempt ID (required when action is apply_to_attempt)",
										},
										customer: {
											type: "string",
											description:
												"Target customer ID (required when action is credit_customer)",
										},
										apply_to_invoice: {
											type: "string",
											description:
												"Optional OPEN or UNCOLLECTIBLE invoice of that customer when action is credit_customer",
										},
										override_screening: {
											type: "boolean",
											description:
												"Required to resolve a receipt that failed screening",
										},
										confirm_competing_hints: {
											type: "boolean",
											description:
												"Required when two or more payment attempts hint at this receipt",
										},
										transfer_predates_attempt: {
											type: "boolean",
											description:
												"Required when applying a transfer that occurred before the target attempt was created",
										},
									},
									required: ["actor", "action", "note"],
								},
								example: {
									actor: "ops@example.com",
									action: "apply_to_attempt",
									note: "Exchange deducted transfer fee; hold partial transfer and await remainder",
									payment_attempt: "pat_01923f3a-7c2e-7000-8000-000000000072",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment receipt resolved",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentReceiptOpenApiSchema,
									example: paymentReceiptExample,
								},
							},
						},
						"202": {
							description:
								"The resolution sets override_screening, confirm_competing_hints or transfer_predates_attempt, resolves a receipt a buyer reported or applies it to an attempt whose buyer reported a transaction, or the receipt's asset amount is at or above the asset's high_value_from, so it is stored as a pending operator approval and the receipt does not change until another operator approves it. The same operator may approve it after 24 hours unless its reasons include buyer_claim, which only another operator can approve.",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: operatorApprovalOpenApiSchema },
							},
						},
						"400": {
							description:
								"Invalid request body, missing note/actor, or missing/invalid Idempotency-Key",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"INVALID_JSON",
											"INVALID_FIELD_TYPE",
											"VALIDATION_ERROR",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"OPERATOR_ACTOR_INVALID",
											"INVOICE_CUSTOMER_MISMATCH",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Payment receipt, payment attempt, customer or invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_FOUND",
										"PAYMENT_ATTEMPT_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Receipt is not reviewable, safety confirmation flag is missing, target attempt is not applicable, or idempotency conflict",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_REVIEWABLE",
										"PAYMENT_RECEIPT_COMPETING_HINTS",
										"PAYMENT_RECEIPT_SCREENING_BLOCKED",
										"PAYMENT_RECEIPT_PREDATES_ATTEMPT",
										"PAYMENT_ATTEMPT_NOT_APPLICABLE",
										"INVOICE_NOT_OPEN",
										"INVOICE_PAYMENT_IN_PROGRESS",
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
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
			const { id } = ctx.params;
			const body = ctx.body;
			const idempotencyScope = `payment_receipt.resolve:${id}`;
			let claim: { recordId: string; lockToken: number } | null = null;

			try {
				const actor = validateOperatorActor(body.actor);
				const idempotencyKey = readIdempotencyKey(ctx);
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const requestHashes = idempotencyRequestHashes({
					receipt_id: id,
					actor,
					action: body.action,
					note: body.note,
					payment_attempt: body.payment_attempt ?? null,
					customer: body.customer ?? null,
					apply_to_invoice: body.apply_to_invoice ?? null,
					override_screening: body.override_screening ?? false,
					confirm_competing_hints: body.confirm_competing_hints ?? false,
					transfer_predates_attempt: body.transfer_predates_attempt ?? false,
				});

				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});

				if (idempotency.kind === "replay") {
					// SAFETY: idempotency records for payment_receipt.resolve store a serialized PaymentReceiptResponse (200) or OperatorApprovalResponse (202).
					return ctx.json(idempotency.response as PaymentReceiptResponse, {
						status: idempotency.responseStatus ?? 200,
					});
				}
				const acquired = {
					recordId: idempotency.recordId,
					lockToken: idempotency.lockToken,
				};
				claim = acquired;

				const rawReceiptId = stripPrefix(id);
				const receiptRow = await getAdapterOperations(
					ctx.context.adapter,
				).findOne("payment_receipts", [{ field: "id", value: rawReceiptId }]);
				if (!receiptRow) {
					throw new ApiError(
						`No payment receipt found with id: '${id}'`,
						"PAYMENT_RECEIPT_NOT_FOUND",
						404,
					);
				}
				if (!isReceiptReviewableStatus(receiptRow.status)) {
					throw new ApiError(
						`Payment receipt ${id} has status ${receiptRow.status} and cannot be resolved; only UNMATCHED or NEEDS_REVIEW receipts are reviewable`,
						"PAYMENT_RECEIPT_NOT_REVIEWABLE",
						409,
						{ status: receiptRow.status },
					);
				}
				const hintingAttempts = await checkReceiptResolvable(
					ctx.context,
					receiptRow,
					{
						action: body.action,
						overrideScreening: body.override_screening,
						confirmCompetingHints: body.confirm_competing_hints,
					},
				);
				const reasons = operatorApprovalReasons({
					overrideScreening: body.override_screening,
					confirmCompetingHints: body.confirm_competing_hints,
					transferPredatesAttempt: body.transfer_predates_attempt,
					buyerClaim: await resolutionCarriesBuyerClaim(
						ctx.context.internalAdapter,
						{
							action: body.action,
							paymentAttemptId: body.payment_attempt,
							hintingAttempts,
						},
					),
					assetAmount: /^\d+$/.test(receiptRow.asset_amount)
						? BigInt(receiptRow.asset_amount)
						: null,
					highValueFrom: assetHighValueFrom(
						ctx.context.paymentRegistry,
						receiptRow.network,
						receiptRow.asset_id,
					),
				});
				if (reasons.length > 0) {
					const request: OperatorApprovalRequest = {
						action: "payment_receipt.resolve",
						payload: { action: body.action, note: body.note },
					};
					if (body.payment_attempt !== undefined) {
						request.payload.payment_attempt = body.payment_attempt;
					}
					if (body.customer !== undefined) {
						request.payload.customer = body.customer;
					}
					if (body.apply_to_invoice !== undefined) {
						request.payload.apply_to_invoice = body.apply_to_invoice;
					}
					if (body.override_screening === true) {
						request.payload.override_screening = true;
					}
					if (body.confirm_competing_hints === true) {
						request.payload.confirm_competing_hints = true;
					}
					if (body.transfer_predates_attempt === true) {
						request.payload.transfer_predates_attempt = true;
					}
					const pending = await runWithTransaction(
						ctx.context.adapter,
						async () => {
							const requested = await requestOperatorApproval(
								ctx.context.internalAdapter,
								ctx.context.adapter,
								{
									request,
									reasons,
									objectType: "payment_receipt",
									objectId: id,
									amount: receiptRow.amount,
									currency: receiptRow.currency,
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
						scope: "payment_receipt.resolve.approval_requested",
					});
					return ctx.json(pending.approval, { status: 202 });
				}

				const clockId = await resolveReceiptClockId(
					ctx.context.internalAdapter,
					{
						customerId: body.customer,
						paymentAttemptId: body.payment_attempt,
					},
				);

				return await runWithClock(
					await resolveRowClock(ctx.context.internalAdapter, clockId),
					async () => {
						const resolved = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const result = await resolveReceipt(
									ctx.context,
									{
										receiptId: id,
										actor,
										action: body.action,
										note: body.note,
										paymentAttemptId: body.payment_attempt,
										customerId: body.customer,
										applyToInvoiceId: body.apply_to_invoice,
										overrideScreening: body.override_screening,
										confirmCompetingHints: body.confirm_competing_hints,
										transferPredatesAttempt: body.transfer_predates_attempt,
									},
									{
										ipAddress: getAuditIpAddress(
											ctx.request,
											ctx.context.options,
										),
										userAgent:
											ctx.request?.headers.get("user-agent") ?? undefined,
									},
								);

								await completeIdempotencyRecord(ctx.context, {
									recordId: acquired.recordId,
									lockToken: acquired.lockToken,
									responseBody: result.receipt,
									responseStatus: 200,
								});
								return result;
							},
							{ requireTransaction: true },
						);
						claim = null;

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "payment_receipt.resolve",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									events: resolved.events,
									applications: resolved.application
										? [resolved.application]
										: [],
								});
								emitEvent(ctx.context, {
									type: "payment_receipt.resolved",
									data: buildEventData({
										domain: "payment_receipt",
										action: "resolved",
										resource: resolved.receipt,
										request: getReceiptRequestMeta(
											ctx,
											"/payment_receipts/:id/resolve",
											startedAt,
											200,
										),
										details: {
											action: body.action,
											actor,
										},
									}),
								});
							},
						});

						return ctx.json(resolved.receipt, { status: 200 });
					},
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
				emitReceiptFailure(ctx, {
					action: "resolve_failed",
					route: "/payment_receipts/:id/resolve",
					startedAt,
					error: thrown,
					receiptId: id,
				});
				throw thrown;
			}
		},
	);

export const reassignPaymentReceiptCredit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_receipts/:id/reassign_credit",
		{
			method: "POST",
			operationId: "reassignPaymentReceiptCredit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentReceiptRetrieveRequestSchema,
			body: paymentReceiptReassignCreditRequestSchema,
			metadata: {
				$Infer: {
					// SAFETY: better-call $Infer marker is never read at runtime and carries only the body request type.
					body: {} as PaymentReceiptReassignCreditRequest,
				},
				openapi: openapi({
					summary: "Reassign a credited payment receipt",
					tags: ["Payment Receipts"],
					description:
						"Move a settled balance-funded receipt credit from its current customer to another customer, posting a resolution correction refund and new allocation so reconciliation reports zero difference. Requires an Idempotency-Key header.",
					parameters: [receiptIdParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										actor: {
											type: "string",
											minLength: 3,
											maxLength: 64,
											description:
												"Operator identifier (3-64 characters, cannot start with 'studio:')",
										},
										note: {
											type: "string",
											minLength: 1,
											maxLength: 1000,
											description: "Required operator audit note",
										},
										customer: {
											type: "string",
											description: "Target customer ID receiving the credit",
										},
									},
									required: ["actor", "note", "customer"],
								},
								example: {
									actor: "ops@example.com",
									note: "Credited wrong customer account reference",
									customer: "cus_01923f3a-7c2e-7000-8000-000000000002",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment receipt credit reassigned",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentReceiptOpenApiSchema,
									example: paymentReceiptExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, same customer, or missing/invalid Idempotency-Key",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"INVALID_JSON",
											"INVALID_FIELD_TYPE",
											"VALIDATION_ERROR",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"OPERATOR_ACTOR_INVALID",
											"PAYMENT_RECEIPT_SAME_CUSTOMER",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Payment receipt or target customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Receipt is not settled, not balance-funded, source balance is insufficient, or idempotency conflict",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_RECEIPT_NOT_SETTLED",
										"PAYMENT_RECEIPT_NOT_BALANCE_FUNDED",
										"CUSTOMER_BALANCE_INSUFFICIENT",
										"REFUND_AMOUNT_EXCEEDS_PAYMENT",
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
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
			const { id } = ctx.params;
			const { actor: rawActor, note, customer: customerId } = ctx.body;
			const idempotencyScope = `payment_receipt.reassign_credit:${id}`;
			let claim: { recordId: string; lockToken: number } | null = null;

			try {
				const actor = validateOperatorActor(rawActor);
				const idempotencyKey = readIdempotencyKey(ctx);
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const requestHashes = idempotencyRequestHashes({
					receipt_id: id,
					actor,
					note,
					customer: customerId,
				});

				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});

				if (idempotency.kind === "replay") {
					// SAFETY: idempotency records for payment_receipt.reassign_credit store serialized PaymentReceiptResponse payloads.
					return ctx.json(idempotency.response as PaymentReceiptResponse, {
						status: idempotency.responseStatus ?? 200,
					});
				}
				const acquired = {
					recordId: idempotency.recordId,
					lockToken: idempotency.lockToken,
				};
				claim = acquired;

				const targetCustomer =
					await ctx.context.internalAdapter.findCustomerById(customerId);
				if (!targetCustomer || targetCustomer.deleted) {
					throw new ApiError(
						`No customer found with id: '${customerId}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						targetCustomer.test_clock_id,
					),
					async () => {
						const result = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const reassigned = await reassignReceiptCredit(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									{
										receiptId: id,
										customerId,
										actor,
										note,
										idempotencyKey,
									},
									{
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
										paymentRegistry: ctx.context.paymentRegistry,
									},
								);
								const responseBody = {
									...reassigned.receipt,
									correction_refund_id: reassigned.correctionRefund.id,
								};
								await completeIdempotencyRecord(ctx.context, {
									recordId: acquired.recordId,
									lockToken: acquired.lockToken,
									responseBody,
									responseStatus: 200,
								});
								return { ...reassigned, responseBody };
							},
							{ requireTransaction: true },
						);
						claim = null;

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "payment_receipt.reassign_credit",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									events: result.events,
									applications: [],
								});
								emitEvent(ctx.context, {
									type: "payment_receipt.credit_reassigned",
									data: buildEventData({
										domain: "payment_receipt",
										action: "credit_reassigned",
										resource: result.responseBody,
										request: getReceiptRequestMeta(
											ctx,
											"/payment_receipts/:id/reassign_credit",
											startedAt,
											200,
										),
										details: {
											actor,
											correction_refund_id: result.correctionRefund.id,
										},
									}),
								});
							},
						});

						return ctx.json(result.responseBody, { status: 200 });
					},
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
				emitReceiptFailure(ctx, {
					action: "reassign_credit_failed",
					route: "/payment_receipts/:id/reassign_credit",
					startedAt,
					error: thrown,
					receiptId: id,
				});
				throw thrown;
			}
		},
	);
