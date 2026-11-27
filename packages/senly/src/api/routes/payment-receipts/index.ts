import { ApiError } from "@senly/errors";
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
import {
	creditPaymentReceipt as creditReceiptToBalance,
	findPaymentReceipt,
	listPaymentReceipts as readPaymentReceipts,
} from "@/core/payments/credit-payment-receipt";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import type {
	PaymentReceiptCreditRequest,
	PaymentReceiptListRequest,
} from "@/core/schemas";
import {
	paymentReceiptCreditRequestSchema,
	paymentReceiptListRequestSchema,
	paymentReceiptRetrieveRequestSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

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
			enum: ["matched", "credited", "unmatched", "unverified"],
			description:
				"matched: paid an invoice. credited: added to a customer balance. unmatched: names no invoice and waits to be credited. unverified: not yet confirmed with Safaricom.",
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
								enum: ["matched", "credited", "unmatched", "unverified"],
							},
							description: "Only receipts with this status",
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
				const receipt = await findPaymentReceipt(ctx.context.adapter, id, {
					networkDirectory: ctx.context.networkDirectory,
					...paymentLineOptionsFor(ctx.context.paymentRegistry),
				});
				if (!receipt) {
					throw new ApiError(
						`No payment receipt found with id: '${id}'`,
						"PAYMENT_RECEIPT_NOT_FOUND",
						404,
					);
				}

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
