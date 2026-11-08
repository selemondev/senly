import { ProviderCallbackNotFoundError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { stripPrefix } from "@/core/db/utils";
import type { ProviderCallbackListRequest } from "@/core/schemas";
import {
	providerCallbackListRequestSchema,
	providerCallbackRetrieveRequestSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const base = (operationId: string, method: "GET") => ({
	method,
	operationId,
});

export const retrieveProviderCallback = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/provider_callbacks/:id",
		{
			...base("retrieveProviderCallback", "GET"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: providerCallbackRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a provider callback",
					tags: ["Provider Callbacks"],
					description:
						"Retrieve one stored M-PESA callback request with its headers, redacted body, outcome, and the payment intent, refund and payment receipt it touched.",
					responses: {
						"200": {
							description: "Provider callback retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/ProviderCallback" },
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
							description: "Provider callback not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PROVIDER_CALLBACK_NOT_FOUND",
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
			const callback =
				await ctx.context.internalAdapter.findProviderCallbackById(
					stripPrefix(ctx.params.id),
				);
			if (!callback) throw new ProviderCallbackNotFoundError(ctx.params.id);
			return ctx.json(callback, { status: 200 });
		},
	);

export const listProviderCallbacks = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/provider_callbacks",
		{
			...base("listProviderCallbacks", "GET"),
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: providerCallbackListRequestSchema,
			metadata: {
				$Infer: { query: {} as ProviderCallbackListRequest },
				openapi: openapi({
					summary: "List provider callbacks",
					tags: ["Provider Callbacks"],
					description:
						"List stored M-PESA callback requests newest first, with optional filters by outcome, kind, payment intent and creation time.",
					responses: {
						"200": {
							description: "Provider callbacks listed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/ProviderCallbackList",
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
			const {
				limit,
				starting_after,
				ending_before,
				outcome,
				kind,
				payment_intent,
				"created[gte]": createdGte,
				"created[lt]": createdLt,
			} = ctx.query;
			const result = await ctx.context.internalAdapter.listProviderCallbacks(
				limit,
				starting_after && stripPrefix(starting_after),
				ending_before && stripPrefix(ending_before),
				{
					outcome,
					kind,
					payment_intent_id: payment_intent && stripPrefix(payment_intent),
					created_gte:
						createdGte !== undefined ? new Date(createdGte * 1000) : undefined,
					created_lt:
						createdLt !== undefined ? new Date(createdLt * 1000) : undefined,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);
