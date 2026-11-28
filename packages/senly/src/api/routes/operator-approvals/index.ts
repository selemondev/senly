import { ApiError } from "@senly/errors";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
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
import { realClock } from "@/core/context/clock";
import {
	approveOperatorApproval as runApproveOperatorApproval,
	cancelOperatorApproval as runCancelOperatorApproval,
	operatorWriterOf,
	toOperatorApprovalResponse,
} from "@/core/payments/operator-controls";
import type {
	OperatorApprovalDecisionRequest,
	OperatorApprovalListRequest,
} from "@/core/schemas";
import {
	operatorApprovalDecisionRequestSchema,
	operatorApprovalListRequestSchema,
	operatorApprovalRetrieveRequestSchema,
} from "@/core/schemas";
import { runSubscriptionRestoredEffects } from "@/core/subscriptions/dunning";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

type ApprovalRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const requestMeta = (
	ctx: ApprovalRouteContext,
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

export const operatorApprovalOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["operator_approval"] },
		action: {
			type: "string",
			enum: [
				"payment_intent.external_reversal",
				"payment_receipt.resolve",
				"refund.transfer",
			],
		},
		payload: {
			oneOf: [
				{
					type: "object",
					properties: {
						provider_reference: { type: "string" },
						amount: { type: "integer" },
						reversed_at: { type: "integer" },
						note: { type: "string" },
						reason: { type: "string", enum: ["TRANSFER_MISSING"] },
					},
					required: ["provider_reference"],
				},
				{
					type: "object",
					properties: {
						action: {
							type: "string",
							enum: ["apply_to_attempt", "credit_customer", "ignore"],
						},
						note: { type: "string" },
						payment_attempt: { type: "string" },
						customer: { type: "string" },
						apply_to_invoice: { type: "string" },
						override_screening: { type: "boolean" },
						confirm_competing_hints: { type: "boolean" },
						transfer_predates_attempt: { type: "boolean" },
					},
					required: ["action", "note"],
				},
				{
					type: "object",
					properties: {
						amount: { type: "integer" },
						destination: {
							type: "string",
							description: "The masked refund destination",
						},
						destination_override: { type: "boolean" },
					},
					required: ["amount", "destination", "destination_override"],
				},
			],
		},
		object_type: { type: "string" },
		object_id: { type: "string" },
		reasons: {
			type: "array",
			items: {
				type: "string",
				enum: [
					"override_screening",
					"confirm_competing_hints",
					"transfer_predates_attempt",
					"buyer_claim",
					"destination_override",
					"high_value",
					"screening_review",
					"screening_unavailable",
					"transfer_missing",
				],
			},
		},
		amount: { type: "integer", nullable: true },
		currency: { type: "string", nullable: true },
		status: { type: "string", enum: ["pending", "approved", "canceled"] },
		approval_kind: {
			type: "string",
			enum: ["second_actor", "timed_self"],
			nullable: true,
		},
		requested_by: { type: "string" },
		requested_at: { type: "integer" },
		self_approve_after: { type: "integer" },
		decided_by: { type: "string", nullable: true },
		decided_at: { type: "integer", nullable: true },
		result: {
			type: "object",
			nullable: true,
			properties: { object: { type: "string" }, id: { type: "string" } },
			required: ["object", "id"],
		},
		created_at: { type: "integer" },
		updated_at: { type: "integer" },
	},
	required: [
		"id",
		"object",
		"action",
		"object_type",
		"object_id",
		"reasons",
		"payload",
		"amount",
		"currency",
		"status",
		"approval_kind",
		"requested_by",
		"requested_at",
		"self_approve_after",
		"decided_by",
		"decided_at",
		"result",
		"created_at",
		"updated_at",
	],
};

const approvalIdParameter = {
	name: "id",
	in: "path" as const,
	required: true,
	description: "The operator approval identifier",
};

export const listOperatorApprovals = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/operator_approvals",
		{
			method: "GET",
			operationId: "listOperatorApprovals",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: operatorApprovalListRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as OperatorApprovalListRequest },
				openapi: openapi({
					summary: "List operator approvals",
					tags: ["Operator Approvals"],
					description:
						"List pending and decided operator approvals, newest first.",
					parameters: [
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["pending", "approved", "canceled"],
							},
						},
						{
							name: "object_type",
							in: "query",
							required: false,
							schema: { type: "string" },
						},
						{
							name: "object_id",
							in: "query",
							required: false,
							schema: { type: "string" },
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
							description: "A paginated list of operator approvals",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: operatorApprovalOpenApiSchema,
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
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
			const page = await ctx.context.internalAdapter.listOperatorApprovals(
				ctx.query.limit,
				ctx.query.starting_after,
				ctx.query.ending_before,
				{
					status: ctx.query.status,
					object_type: ctx.query.object_type,
					object_id: ctx.query.object_id,
				},
			);
			return ctx.json(
				{
					object: "list" as const,
					data: page.data.map(toOperatorApprovalResponse),
					has_more: page.has_more,
					url: `${ctx.context.options.basePath ?? "/api/billing"}/operator_approvals`,
				},
				{ status: 200 },
			);
		},
	);

export const retrieveOperatorApproval = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/operator_approvals/:id",
		{
			method: "GET",
			operationId: "retrieveOperatorApproval",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: operatorApprovalRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an operator approval",
					tags: ["Operator Approvals"],
					parameters: [approvalIdParameter],
					responses: {
						"200": {
							description: "Operator approval retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: operatorApprovalOpenApiSchema },
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Operator approval not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"OPERATOR_APPROVAL_NOT_FOUND",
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
			const record = await ctx.context.internalAdapter.findOperatorApprovalById(
				ctx.params.id,
			);
			if (!record) {
				throw new ApiError(
					`Operator approval ${ctx.params.id} not found`,
					"OPERATOR_APPROVAL_NOT_FOUND",
					404,
				);
			}
			return ctx.json(toOperatorApprovalResponse(record), { status: 200 });
		},
	);

export const approveOperatorApproval = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/operator_approvals/:id/approve",
		{
			method: "POST",
			operationId: "approveOperatorApproval",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: operatorApprovalRetrieveRequestSchema,
			body: operatorApprovalDecisionRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as OperatorApprovalDecisionRequest },
				openapi: openapi({
					summary: "Approve a pending operator approval",
					tags: ["Operator Approvals"],
					description:
						"Approves a pending operator approval and executes its deferred action. A second actor approves immediately (second_actor); the requesting actor may self-approve after 24 hours (timed_self), except a receipt resolution a buyer claimed (buyer_claim), which only a second actor can approve.",
					parameters: [approvalIdParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["actor"],
									properties: {
										actor: { type: "string", minLength: 3, maxLength: 64 },
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Operator approval approved and executed",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: operatorApprovalOpenApiSchema },
							},
						},
						"400": {
							description: "Invalid actor or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"INVALID_JSON",
											"VALIDATION_ERROR",
											"OPERATOR_ACTOR_INVALID",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Operator approval not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"OPERATOR_APPROVAL_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Approval is no longer pending, the requesting actor tried to self-approve before 24 hours or to self-approve a buyer_claim approval, the held receipt resolution can no longer run, or the held refund is no longer waiting for approval",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"OPERATOR_APPROVAL_NOT_PENDING",
										"OPERATOR_APPROVAL_SELF_TOO_EARLY",
										"OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED",
										"PAYMENT_RECEIPT_NOT_REVIEWABLE",
										"PAYMENT_ATTEMPT_NOT_APPLICABLE",
										"INVOICE_NOT_OPEN",
										"INVOICE_PAYMENT_IN_PROGRESS",
										"REFUND_NOT_AWAITING_APPROVAL",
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
			const approved = await runApproveOperatorApproval(
				ctx.context,
				{ approvalId: ctx.params.id, actor: ctx.body.actor },
				operatorWriterOf(ctx),
			);
			for (const event of approved.events) {
				await runPostCommitEffects(ctx, {
					event,
					scope: "operator_approval.approve",
				});
			}
			for (const application of approved.applications) {
				await runSubscriptionRestoredEffects(ctx.context, application.restored);
			}
			emitEvent(ctx.context, {
				type: "operator_approval.approved",
				data: buildEventData({
					domain: "operator_approval",
					action: "approved",
					resource: approved.approval,
					request: requestMeta(
						ctx,
						"/operator_approvals/:id/approve",
						startedAt,
						200,
					),
				}),
			});
			return ctx.json(approved.approval, { status: 200 });
		},
	);

export const cancelOperatorApproval = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/operator_approvals/:id/cancel",
		{
			method: "POST",
			operationId: "cancelOperatorApproval",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: operatorApprovalRetrieveRequestSchema,
			body: operatorApprovalDecisionRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as OperatorApprovalDecisionRequest },
				openapi: openapi({
					summary: "Cancel a pending operator approval",
					tags: ["Operator Approvals"],
					parameters: [approvalIdParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["actor"],
									properties: {
										actor: { type: "string", minLength: 3, maxLength: 64 },
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Operator approval canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: operatorApprovalOpenApiSchema },
							},
						},
						"400": {
							description: "Invalid actor or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"INVALID_JSON",
											"VALIDATION_ERROR",
											"OPERATOR_ACTOR_INVALID",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Operator approval not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"OPERATOR_APPROVAL_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Approval is no longer pending",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"OPERATOR_APPROVAL_NOT_PENDING",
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
			const canceled = await runCancelOperatorApproval(
				ctx.context.internalAdapter,
				ctx.context.adapter,
				{ approvalId: ctx.params.id, actor: ctx.body.actor },
				operatorWriterOf(ctx),
			);
			await runPostCommitEffects(ctx, {
				event: canceled.event,
				scope: "operator_approval.cancel",
				task: async () => {
					emitEvent(ctx.context, {
						type: "operator_approval.canceled",
						data: buildEventData({
							domain: "operator_approval",
							action: "canceled",
							resource: canceled.approval,
							request: requestMeta(
								ctx,
								"/operator_approvals/:id/cancel",
								startedAt,
								200,
							),
						}),
					});
				},
			});
			return ctx.json(canceled.approval, { status: 200 });
		},
	);
