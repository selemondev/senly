import { ApiError } from "@senly/errors";
import type { BenefitGrantStatus } from "@senly/shared";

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
import type { BenefitGrantListRequest } from "@/core/schemas";
import {
	benefitGrantListSchema,
	benefitGrantRetrieveRequestSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const listBenefitGrants = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefit_grants",
		{
			method: "GET",
			operationId: "listBenefitGrants",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: benefitGrantListSchema,
			metadata: {
				$Infer: { query: {} as BenefitGrantListRequest },
				openapi: openapi({
					summary: "List benefit grants",
					tags: ["Benefits"],
					description:
						"List benefit grants with their status, granted_at, revoked_at and " +
						"error, filtered by benefit, customer, subscription and status. " +
						"Newest first. FAILED and REVOKED grants are included.",
					responses: {
						"200": {
							description: "Benefit grants retrieved",
							headers: { ...commonHeaders },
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
				benefit_id,
				customer_id,
				subscription_id,
				status,
				limit,
				starting_after,
				ending_before,
			} = ctx.query;
			const result = await ctx.context.internalAdapter.listBenefitGrants(
				limit,
				starting_after,
				ending_before,
				{
					benefit_id,
					customer_id,
					subscription_id,
					status: status as BenefitGrantStatus | undefined,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const retrieveBenefitGrant = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefit_grants/:id",
		{
			method: "GET",
			operationId: "retrieveBenefitGrant",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: benefitGrantRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a benefit grant",
					tags: ["Benefits"],
					description:
						"Retrieve a benefit grant with its status, granted_at, revoked_at " +
						"and error.",
					responses: {
						"200": {
							description: "Benefit grant retrieved",
							headers: { ...commonHeaders },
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
							description: "Benefit grant not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_GRANT_NOT_FOUND",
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
			const grant = await ctx.context.internalAdapter.findBenefitGrantById(id);
			if (!grant) {
				throw new ApiError(
					`Benefit grant ${id} not found`,
					"BENEFIT_GRANT_NOT_FOUND",
					404,
				);
			}
			return ctx.json(grant, { status: 200 });
		},
	);
