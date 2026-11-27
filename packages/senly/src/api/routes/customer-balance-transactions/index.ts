import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
} from "@senly/errors";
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
import {
	creditBalance,
	debitBalance,
	findCustomerBalanceTransaction,
	listCustomerBalanceTransactions as readCustomerBalanceTransactions,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import type {
	CustomerBalanceTransactionCreateRequest,
	CustomerBalanceTransactionListRequest,
} from "@/core/schemas";
import {
	customerBalanceTransactionCreateRequestSchema,
	customerBalanceTransactionListRequestSchema,
	customerBalanceTransactionRetrieveRequestSchema,
	customerRetrieveSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

type BalanceRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getBalanceTransactionRequestMeta = (
	ctx: BalanceRouteContext,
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

const getBalanceTransactionAuditContext = (ctx: BalanceRouteContext) => ({
	api_version: ctx.context.version,
	ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
	user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	...(ctx.context.requestId
		? { metadata: { request_id: ctx.context.requestId } }
		: {}),
});

const emitBalanceTransactionFailure = (
	ctx: BalanceRouteContext,
	options: {
		route: string;
		startedAt: number;
		error: unknown;
		customerId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: "customer_balance_transaction.create_failed",
		data: buildEventData({
			domain: "customer_balance_transaction",
			action: "create_failed",
			outcome: "failed",
			resource: options.customerId ? { id: options.customerId } : null,
			request: getBalanceTransactionRequestMeta(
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

const customerBalanceTransactionOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: {
			type: "string",
			description: "Unique customer balance transaction identifier",
		},
		object: {
			type: "string",
			enum: ["customer_balance_transaction"],
		},
		customer_id: {
			type: "string",
			description: "The customer the balance transaction belongs to",
		},
		amount: {
			type: "integer",
			description:
				"Signed amount in minor units. Positive amounts credit the balance; negative amounts use it.",
		},
		ending_balance: {
			type: "integer",
			description:
				"The customer's balance after this transaction, in minor units",
		},
		type: {
			type: "string",
			enum: [
				"PRORATION_CREDIT",
				"PAYMENT_RECEIPT",
				"INVOICE_APPLIED",
				"INVOICE_VOID_RETURNED",
				"REFUND",
				"REFUND_RETURNED",
				"REFUND_RECLAIMED",
				"PAYOUT",
				"PAYOUT_RETURNED",
				"PAYOUT_RECLAIMED",
				"ADJUSTMENT",
			],
		},
		currency: {
			type: "string",
			description: "Three-letter ISO currency code",
		},
		description: {
			type: "string",
			nullable: true,
		},
		metadata: {
			type: "object",
			additionalProperties: {
				type: "string",
			},
		},
		invoice_id: {
			type: "string",
			nullable: true,
		},
		subscription_id: {
			type: "string",
			nullable: true,
		},
		payment_receipt_id: {
			type: "string",
			nullable: true,
		},
		payment_intent_id: {
			type: "string",
			nullable: true,
		},
		refund_id: {
			type: "string",
			nullable: true,
		},
		payout_id: {
			type: "string",
			nullable: true,
		},
		created_at: {
			type: "integer",
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"customer_id",
		"amount",
		"ending_balance",
		"type",
		"currency",
		"description",
		"metadata",
		"invoice_id",
		"subscription_id",
		"payment_receipt_id",
		"payment_intent_id",
		"refund_id",
		"payout_id",
		"created_at",
	],
};

const customerBalanceTransactionExample = {
	id: "cbt_01923f3a-7c2e-7000-8000-000000000060",
	object: "customer_balance_transaction",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	amount: 5000,
	ending_balance: 5000,
	type: "ADJUSTMENT",
	currency: PUBLISHED_CURRENCY,
	description: "Goodwill credit for delayed onboarding",
	metadata: {},
	invoice_id: null,
	subscription_id: null,
	payment_receipt_id: null,
	payment_intent_id: null,
	refund_id: null,
	payout_id: null,
	created_at: 1756290000,
};

export const listCustomerBalanceTransactions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/balance_transactions",
		{
			method: "GET",
			operationId: "listCustomerBalanceTransactions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerRetrieveSchema,
			query: customerBalanceTransactionListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as CustomerBalanceTransactionListRequest,
				},
				openapi: openapi({
					summary: "List a customer's balance transactions",
					tags: ["Customer Balance Transactions"],
					description:
						"List the balance transactions of a customer, newest first, with cursor-based pagination.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
								description:
									"Number of balance transactions to return. Between 1 and 100.",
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
							description: "A paginated list of balance transactions",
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
												items: customerBalanceTransactionOpenApiSchema,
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
										data: [customerBalanceTransactionExample],
										has_more: false,
										url: "/api/billing/customers/cus_01923f3a-7c2e-7000-8000-000000000001/balance_transactions",
									},
								},
							},
						},
						"400": {
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_CURSOR",
										"MUTUALLY_EXCLUSIVE_PARAMS",
									]),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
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
			const { limit, starting_after, ending_before } = ctx.query;

			try {
				const customer = await ctx.context.internalAdapter.findCustomerById(id);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const transactions = await readCustomerBalanceTransactions(
					ctx.context.internalAdapter,
					ctx.context.adapter,
					{
						customerId: id,
						limit,
						starting_after,
						ending_before,
					},
				);

				emitEvent(ctx.context, {
					type: "customer_balance_transaction.listed",
					data: buildEventData({
						domain: "customer_balance_transaction",
						action: "listed",
						resource: transactions,
						request: getBalanceTransactionRequestMeta(
							ctx,
							"/customers/:id/balance_transactions",
							startedAt,
							200,
						),
						details: {
							summary: {
								count: transactions.data.length,
								hasMore: transactions.has_more,
							},
							query: {
								limit: limit ?? null,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
							},
						},
					}),
				});

				return ctx.json(transactions, { status: 200 });
			} catch (error) {
				emitEvent(ctx.context, {
					type: "customer_balance_transaction.list_failed",
					data: buildEventData({
						domain: "customer_balance_transaction",
						action: "list_failed",
						outcome: "failed",
						resource: { id },
						request: getBalanceTransactionRequestMeta(
							ctx,
							"/customers/:id/balance_transactions",
							startedAt,
							getErrorMeta(error).statusCode,
						),
						error: getErrorMeta(error),
					}),
				});
				throw error;
			}
		},
	);

export const createCustomerBalanceTransaction = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/balance_transactions",
		{
			method: "POST",
			operationId: "createCustomerBalanceTransaction",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: customerRetrieveSchema,
			body: customerBalanceTransactionCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as CustomerBalanceTransactionCreateRequest,
				},
				openapi: openapi({
					summary: "Grant or debit customer balance",
					tags: ["Customer Balance Transactions"],
					description:
						"Grant credit to a customer's balance or debit credit it holds. A positive " +
						"amount grants credit; a negative amount debits credit the customer holds. " +
						"Requires an Idempotency-Key header. A retry with the same key and body " +
						"returns the first response; the same key with a different body returns 422 " +
						"IDEMPOTENCY_KEY_REUSE.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										amount: {
											type: "integer",
											not: { const: 0 },
											minimum: -2147483647,
											maximum: 2147483647,
											description:
												"Non-zero amount in minor units. A positive amount grants credit; a negative amount debits credit the customer holds.",
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description: "Three-letter ISO currency code",
										},
										description: {
											type: "string",
											maxLength: 500,
											description:
												"Reason for the grant or debit, shown on the balance transaction",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												type: "string",
											},
											description: "Arbitrary key-value pairs",
										},
									},
									required: ["amount", "currency"],
								},
								example: {
									amount: 5000,
									currency: PUBLISHED_CURRENCY,
									description: "Goodwill credit for delayed onboarding",
									metadata: {
										ticket: "SUP-4821",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Balance transaction created",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerBalanceTransactionOpenApiSchema,
									example: customerBalanceTransactionExample,
								},
							},
						},
						"400": {
							description: "Invalid request body or idempotency key",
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
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The balance does not cover the debit, or a request with this Idempotency-Key is in progress, expired or lost its lock",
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
			const { id } = ctx.params;
			const { amount, currency, description, metadata } = ctx.body;
			const idempotencyScope = `customer_balance_transaction.create:${id}`;
			let claim: { recordId: string; lockToken: number } | null = null;

			try {
				const idempotencyKey = readIdempotencyKey(ctx);
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}

				const customer = await ctx.context.internalAdapter.findCustomerById(id);

				if (!customer || customer.deleted) {
					throw new ApiError(
						`No customer found with id: '${id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const requestHashes = idempotencyRequestHashes({
					customer_id: id,
					amount,
					currency,
					description: description ?? null,
					metadata: metadata ?? null,
				});

				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...requestHashes,
				});

				if (idempotency.kind === "replay") {
					return ctx.json(idempotency.response as Record<string, unknown>, {
						status: idempotency.responseStatus ?? 201,
					});
				}
				const acquired = {
					recordId: idempotency.recordId,
					lockToken: idempotency.lockToken,
				};
				claim = acquired;

				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						customer.test_clock_id,
					),
					async () => {
						const writer = {
							apiVersion: ctx.context.version,
							requestId: ctx.context.requestId,
						};
						const result = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const movement =
									amount > 0
										? await creditBalance(
												ctx.context.internalAdapter,
												ctx.context.adapter,
												{
													customerId: id,
													type: "ADJUSTMENT",
													currency,
													amount,
													description,
													metadata,
													idempotencyKey,
												},
												writer,
											)
										: await debitBalance(
												ctx.context.internalAdapter,
												ctx.context.adapter,
												{
													customerId: id,
													type: "ADJUSTMENT",
													currency,
													amount: Math.abs(amount),
													description,
													metadata,
													idempotencyKey,
												},
												writer,
											);

								if (!movement.created) {
									const replayed = movement.transaction;
									if (
										replayed.type !== "ADJUSTMENT" ||
										replayed.amount !== amount ||
										replayed.currency !== currency ||
										replayed.description !== (description ?? null)
									) {
										throw new IdempotencyKeyReuseError(idempotencyScope);
									}
								} else {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "customer_balance_transaction",
										object_id: movement.transaction.id,
										changes: { after: movement.transaction },
										...getBalanceTransactionAuditContext(ctx),
									});
								}

								await completeIdempotencyRecord(ctx.context, {
									recordId: acquired.recordId,
									lockToken: acquired.lockToken,
									responseBody: movement.transaction,
									responseStatus: 201,
								});
								return movement;
							},
							{ requireTransaction: true },
						);
						claim = null;

						await runPostCommitEffects(ctx, {
							event: null,
							scope: "customer_balance_transaction.create",
							task: async () => {
								await runCustomerBalanceEffects(ctx.context, {
									event: result.event,
								});
								if (!result.created) return;
								emitEvent(ctx.context, {
									type: "customer_balance_transaction.created",
									data: buildEventData({
										domain: "customer_balance_transaction",
										action: "created",
										resource: result.transaction,
										request: getBalanceTransactionRequestMeta(
											ctx,
											"/customers/:id/balance_transactions",
											startedAt,
											201,
										),
										related: { customerId: id },
									}),
								});
							},
						});

						return ctx.json(result.transaction, { status: 201 });
					},
				);
			} catch (error) {
				emitBalanceTransactionFailure(ctx, {
					route: "/customers/:id/balance_transactions",
					startedAt,
					error,
					customerId: id,
					input: {
						amount,
						description: description ?? null,
						metadata: metadata ?? null,
					},
				});
				if (claim) {
					throw await settleIdempotencyFailure(ctx.context, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						error,
						requestId: ctx.context.requestId,
					});
				}
				throw error;
			}
		},
	);

export const retrieveCustomerBalanceTransaction = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customer_balance_transactions/:id",
		{
			method: "GET",
			operationId: "retrieveCustomerBalanceTransaction",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerBalanceTransactionRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a balance transaction",
					tags: ["Customer Balance Transactions"],
					description: "Retrieve a customer balance transaction by its ID.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer balance transaction's identifier",
						},
					],
					responses: {
						"200": {
							description: "Balance transaction retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerBalanceTransactionOpenApiSchema,
									example: customerBalanceTransactionExample,
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Balance transaction not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_BALANCE_TRANSACTION_NOT_FOUND",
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
				const transaction = await findCustomerBalanceTransaction(
					ctx.context.internalAdapter,
					ctx.context.adapter,
					id,
				);

				if (!transaction) {
					throw new ApiError(
						`No customer balance transaction found with id: '${id}'`,
						"CUSTOMER_BALANCE_TRANSACTION_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "customer_balance_transaction.retrieved",
					data: buildEventData({
						domain: "customer_balance_transaction",
						action: "retrieved",
						resource: transaction,
						request: getBalanceTransactionRequestMeta(
							ctx,
							"/customer_balance_transactions/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(transaction, { status: 200 });
			} catch (error) {
				emitEvent(ctx.context, {
					type: "customer_balance_transaction.retrieve_failed",
					data: buildEventData({
						domain: "customer_balance_transaction",
						action: "retrieve_failed",
						outcome: "failed",
						resource: { id },
						request: getBalanceTransactionRequestMeta(
							ctx,
							"/customer_balance_transactions/:id",
							startedAt,
							getErrorMeta(error).statusCode,
						),
						error: getErrorMeta(error),
					}),
				});
				throw error;
			}
		},
	);
