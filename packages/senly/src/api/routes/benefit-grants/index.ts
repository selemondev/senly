import { ApiError } from "@senly/errors";
import type { BenefitGrantStatus } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import {
	grantBenefitManually,
	revokeBenefitGrantManually,
} from "@/core/benefits/grant-service";
import type {
	BenefitGrantCreateRequest,
	BenefitGrantListRequest,
} from "@/core/schemas";
import {
	benefitGrantCreateSchema,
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
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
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
					// SAFETY: benefitGrantListSchema validates status against BenefitGrantStatus values.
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
						"404": errorResponseOpenApi(404, "Benefit grant not found", [
							"BENEFIT_GRANT_NOT_FOUND",
						]),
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

export const createBenefitGrant = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefit_grants",
		{
			method: "POST",
			operationId: "createBenefitGrant",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: benefitGrantCreateSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BenefitGrantCreateRequest },
				openapi: openapi({
					summary: "Grant a benefit by hand",
					tags: ["Benefits"],
					description:
						"Grant one benefit to one customer without a purchase, with an " +
						"optional expires_at after which the grant revokes itself. The " +
						"customer state, benefit_grant.granted and customer.state_changed " +
						"follow as for a purchase.",
					responses: {
						"201": {
							description: "Benefit granted",
							headers: { ...commonHeaders },
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid body or expires_at in the past",
							["BENEFIT_GRANT_EXPIRY_IN_PAST"],
						),
						"404": errorResponseOpenApi(404, "Benefit or customer not found", [
							"BENEFIT_NOT_FOUND",
							"CUSTOMER_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"Customer already holds the benefit by hand",
							["BENEFIT_GRANT_ALREADY_GRANTED"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const { benefit_id, customer_id, expires_at } = ctx.body;
			const grant = await grantBenefitManually(ctx.context, {
				benefitId: benefit_id,
				customerId: customer_id,
				expiresAt:
					expires_at === undefined ? null : new Date(expires_at * 1000),
			});
			return ctx.json(grant, { status: 201 });
		},
	);

export const revokeBenefitGrant = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefit_grants/:id/revoke",
		{
			method: "POST",
			operationId: "revokeBenefitGrant",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: benefitGrantRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Revoke a benefit grant",
					tags: ["Benefits"],
					description:
						"Revoke a granted benefit grant. The benefit leaves the customer " +
						"state, and benefit_grant.revoked and customer.state_changed are sent.",
					responses: {
						"200": {
							description: "Benefit grant revoked",
							headers: { ...commonHeaders },
						},
						"404": errorResponseOpenApi(404, "Benefit grant not found", [
							"BENEFIT_GRANT_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(409, "Benefit grant is not granted", [
							"BENEFIT_GRANT_ALREADY_REVOKED",
							"BENEFIT_GRANT_NOT_GRANTED",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const grant = await revokeBenefitGrantManually(
				ctx.context,
				ctx.params.id,
			);
			return ctx.json(grant, { status: 200 });
		},
	);
