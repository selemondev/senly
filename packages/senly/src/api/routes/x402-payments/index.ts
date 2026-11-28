import { IdempotencyKeyRequiredError } from "@senly/errors";
import { X402_PAYMENT_STATES } from "@senly/machines";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import {
	type BetterCallOpenAPISchema,
	idempotencyKeyParameter,
	openapi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runWithTransaction } from "@/core/context";
import { x402PaymentResponse } from "@/core/db/adapters/internal/responses/x402-payments";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import { validateOperatorActor } from "@/core/payments/operator-actor";
import { operatorWriterOf } from "@/core/payments/operator-controls";
import { keepX402Payment as keepPayment } from "@/core/payments/x402/keep";
import type {
	X402PaymentKeepRequest,
	X402PaymentResponse,
} from "@/core/schemas";
import {
	x402PaymentKeepRequestSchema,
	x402PaymentRetrieveRequestSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const x402PaymentOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: { type: "string", description: "The x402 payment's identifier" },
		object: { type: "string", enum: ["x402_payment"] },
		payment_intent_id: {
			type: "string",
			description: "The payment intent that holds the payment's money",
		},
		payment_attempt_id: { type: "string" },
		customer_id: { type: "string", nullable: true },
		status: {
			type: "string",
			enum: [...X402_PAYMENT_STATES],
			description:
				"UNDELIVERED: the transfer settled but the response was never delivered, so the capture is held in CREDITS_LIABILITY until it is refunded or kept",
		},
		network: { type: "string" },
		asset_id: { type: "string" },
		payer: { type: "string", description: "The address that paid" },
		resource_url: { type: "string" },
		method: { type: "string" },
		facilitator_transaction: { type: "string", nullable: true },
		delivered_at: { type: "integer", nullable: true },
		kept_at: {
			type: "integer",
			nullable: true,
			description: "When an operator kept the undelivered payment as revenue",
		},
		created_at: { type: "integer" },
		updated_at: { type: "integer" },
	},
	required: [
		"id",
		"object",
		"payment_intent_id",
		"payment_attempt_id",
		"customer_id",
		"status",
		"network",
		"asset_id",
		"payer",
		"resource_url",
		"method",
		"facilitator_transaction",
		"delivered_at",
		"kept_at",
		"created_at",
		"updated_at",
	],
};

export const keepX402Payment = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/x402_payments/:id/keep",
		{
			method: "POST",
			operationId: "keepX402Payment",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: x402PaymentRetrieveRequestSchema,
			body: x402PaymentKeepRequestSchema,
			metadata: {
				$Infer: {
					// SAFETY: better-call $Infer marker is never read at runtime and carries only the body request type.
					body: {} as X402PaymentKeepRequest,
				},
				openapi: openapi({
					summary: "Keep an undelivered x402 payment",
					tags: ["x402 Payments"],
					description:
						"Book an UNDELIVERED x402 payment as revenue instead of refunding it. The payment's capture was held in CREDITS_LIABILITY because its response was never delivered; keeping it posts one ledger group, DR CREDITS_LIABILITY and CR REVENUE, and sets kept_at. A payment with a refund that is not FAILED or CANCELED cannot be kept, and a kept payment cannot be refunded. Requires an Idempotency-Key header.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The x402 payment's identifier",
						},
						idempotencyKeyParameter(true),
					],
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
									},
									required: ["actor", "note"],
								},
								example: {
									actor: "ops@example.com",
									note: "The agent confirmed it received the quote.",
								},
							},
						},
					},
					responses: {
						"200": {
							description: "x402 payment kept",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: x402PaymentOpenApiSchema },
							},
						},
						"400": {
							description:
								"Invalid request body, invalid actor, or missing/invalid Idempotency-Key",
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
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "x402 payment not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"X402_PAYMENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment is not UNDELIVERED, was already kept, has a refund that is not FAILED or CANCELED, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"X402_PAYMENT_NOT_UNDELIVERED",
											"X402_PAYMENT_ALREADY_KEPT",
											"X402_PAYMENT_REFUNDED",
											"IDEMPOTENCY_IN_PROGRESS",
											"IDEMPOTENCY_OWNERSHIP_LOST",
											"IDEMPOTENCY_RECORD_EXPIRED",
										],
										{
											context: {
												type: "object",
												properties: {
													status: {
														type: "string",
														description:
															"The payment's status, with X402_PAYMENT_NOT_UNDELIVERED",
													},
													refund_id: {
														type: "string",
														description:
															"The refund that blocks the keep, with X402_PAYMENT_REFUNDED",
													},
													refund_status: { type: "string" },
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
			const { id } = ctx.params;
			const idempotencyScope = `x402_payment.keep:${id}`;
			let claim: { recordId: string; lockToken: number } | null = null;
			try {
				const actor = validateOperatorActor(ctx.body.actor);
				const { note } = ctx.body;
				const idempotencyKey = readIdempotencyKey(ctx);
				if (!idempotencyKey) {
					throw new IdempotencyKeyRequiredError(idempotencyScope);
				}
				const idempotency = await claimIdempotencyRecord(ctx.context, {
					scope: idempotencyScope,
					key: idempotencyKey,
					...idempotencyRequestHashes({ x402_payment_id: id, actor, note }),
				});
				if (idempotency.kind === "replay") {
					// SAFETY: idempotency records for x402_payment.keep store serialized X402PaymentResponse payloads.
					return ctx.json(idempotency.response as X402PaymentResponse, {
						status: idempotency.responseStatus ?? 200,
					});
				}
				const acquired = {
					recordId: idempotency.recordId,
					lockToken: idempotency.lockToken,
				};
				claim = acquired;
				const responseBody = await runWithTransaction(
					ctx.context.adapter,
					async () => {
						const kept = x402PaymentResponse(
							await keepPayment(
								ctx.context,
								{ paymentId: id, actor, note },
								operatorWriterOf(ctx),
							),
						);
						await completeIdempotencyRecord(ctx.context, {
							recordId: acquired.recordId,
							lockToken: acquired.lockToken,
							responseBody: kept,
							responseStatus: 200,
						});
						return kept;
					},
					{ requireTransaction: true },
				);
				claim = null;
				return ctx.json(responseBody, { status: 200 });
			} catch (error) {
				if (!claim) throw error;
				throw await settleIdempotencyFailure(ctx.context, {
					recordId: claim.recordId,
					lockToken: claim.lockToken,
					error,
					requestId: ctx.context.requestId,
				});
			}
		},
	);
