import { ApiError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { buildCustomerState } from "@/core/benefits/customer-state";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	LimitUsageChangeRequest,
	LimitUsageResponse,
} from "@/core/schemas";
import {
	limitUsageChangeRequestSchema,
	limitUsageParamsSchema,
	MAX_ENTITLEMENT_LIMIT,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const limitUsageOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["limit_usage"] },
		customer_id: publicIdOpenApi("cus"),
		key: { type: "string", example: "seats" },
		used: { type: "integer", minimum: 0, example: 4 },
		limit: {
			type: "integer",
			nullable: true,
			description: "The customer's limit for the key, null when none applies",
			example: 5,
		},
		remaining: {
			type: "integer",
			nullable: true,
			description:
				"limit minus used, negative when used passes the limit, null when no limit applies",
			example: 1,
		},
		updated_at: { type: "integer", description: "Unix timestamp" },
	},
	required: [
		"object",
		"customer_id",
		"key",
		"used",
		"limit",
		"remaining",
		"updated_at",
	],
};

export const changeLimitUsage = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/limit_usage",
		{
			method: "POST",
			operationId: "changeLimitUsage",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: limitUsageParamsSchema,
			body: limitUsageChangeRequestSchema,
			metadata: {
				$Infer: { body: {} as LimitUsageChangeRequest },
				openapi: openapi({
					summary: "Change a customer's limit usage",
					tags: ["Customers"],
					description:
						"Adds to or sets the count Senly keeps for one customer and key. " +
						"`add` takes a negative integer to lower the count; `set` takes a count of 0 or more. " +
						"The customer state shows the count as `used` and `remaining` next to the limit with the same key. " +
						"An `add` above 0 that would take the count past that limit answers 409 LIMIT_REACHED and leaves the count as it is. " +
						"A resend with the same `idempotency_key` and the same change leaves the count as it is; " +
						"the same `idempotency_key` with another change answers 422 IDEMPOTENCY_KEY_REUSE. " +
						"`customer.state_changed` fires when `used` reaches the limit and when it falls back under it.",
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
									required: ["key", "idempotency_key"],
									properties: {
										key: {
											type: "string",
											maxLength: 255,
											example: "seats",
											description:
												"The limit key, in lowercase letters, digits, hyphens and underscores.",
										},
										add: {
											type: "integer",
											example: 1,
											description:
												"The amount to add to the count. Send exactly one of add and set.",
										},
										set: {
											type: "integer",
											minimum: 0,
											maximum: MAX_ENTITLEMENT_LIMIT,
											example: 4,
											description:
												"The count to store. Send exactly one of add and set.",
										},
										idempotency_key: {
											type: "string",
											minLength: 1,
											maxLength: 255,
											example: "seat-added-7f3a",
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Count changed, or the change was already applied",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: limitUsageOpenApiSchema },
							},
						},
						"400": {
							description: "Invalid path parameter or request body",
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
								"The change would take the count below 0 or above 2147483647, or an add would take it past the customer's limit; nothing changes",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LIMIT_USAGE_OUT_OF_RANGE",
										"LIMIT_REACHED",
									]),
								},
							},
						},
						"422": {
							description:
								"The idempotency key was already used with a different change",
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
			const { id } = ctx.params;
			const { key, add, set, idempotency_key } = ctx.body;
			const { internalAdapter } = ctx.context;

			const customer = await internalAdapter.findCustomerById(id);
			if (!customer) {
				throw new ApiError(
					`No customer found with id: '${id}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			const { result } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: async () => {
						await internalAdapter.lockCustomer(stripPrefix(id));
						const state = await buildCustomerState(internalAdapter, id);
						const limit = state?.limits.find((entry) => entry.key === key);
						const change = await internalAdapter.applyLimitUsageChange({
							customer_id: id,
							key,
							idempotency_key,
							operation: add === undefined ? "set" : "add",
							amount: add ?? set ?? 0,
							limit: limit?.limit ?? null,
						});
						const reached = limit !== undefined && change.used >= limit.limit;
						const wasReached =
							limit !== undefined && change.used_before >= limit.limit;
						if (!change.replayed && reached !== wasReached) {
							await emitCustomerStateChanged(ctx.context, id);
						}
						return { change, limit: limit?.limit ?? null };
					},
					event: () => null,
				},
			);

			const response: LimitUsageResponse = {
				object: "limit_usage",
				customer_id: addPrefix("customers", stripPrefix(id)),
				key,
				used: result.change.used,
				limit: result.limit,
				remaining:
					result.limit === null ? null : result.limit - result.change.used,
				updated_at: result.change.updated_at,
			};
			return ctx.json(response, { status: 200 });
		},
	);
