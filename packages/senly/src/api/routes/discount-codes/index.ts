import { ApiError } from "@senly/errors";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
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
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { stripPrefix } from "@/core/db/utils";
import {
	discountCodeBatchCreateRequestSchema,
	discountCodeBatchParamsSchema,
	discountCodeListRequestSchema,
	discountRedemptionListRequestSchema,
} from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const errorContent = (
	description: string,
	codes: string[],
	includeParam = false,
) => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", codes, { includeParam }),
		},
	},
});

const discountCodeSchemaOpenApi: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("dc"),
		object: { type: "string", enum: ["discount_code"] },
		discount_id: publicIdOpenApi("di"),
		code: { type: "string" },
		max_uses: { type: "integer" },
		times_used: { type: "integer" },
		customer_id: publicIdOpenApi("cus", { nullable: true }),
		created_at: { type: "integer" },
	},
	required: [
		"id",
		"object",
		"discount_id",
		"code",
		"max_uses",
		"times_used",
		"customer_id",
		"created_at",
	],
};

const listOf = (items: BetterCallOpenAPISchema): BetterCallOpenAPISchema => ({
	type: "object",
	properties: {
		object: { type: "string", enum: ["list"] },
		data: { type: "array", items },
		has_more: { type: "boolean" },
		url: { type: "string" },
	},
	required: ["object", "data", "has_more", "url"],
});

const requireDiscount = async (
	internalAdapter: InternalAdapter,
	id: string,
) => {
	const discount = await internalAdapter.findDiscountById(id);
	if (!discount) {
		throw new ApiError(
			`No discount found with id: '${id}'`,
			"DISCOUNT_NOT_FOUND",
			404,
		);
	}
	return discount;
};

export const createDiscountCodes = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id/codes",
		{
			method: "POST",
			operationId: "createDiscountCodes",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: discountCodeBatchParamsSchema,
			body: discountCodeBatchCreateRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Create a batch of discount codes",
					tags: ["Discounts"],
					description:
						"Create up to 1,000 random codes for one discount and return them. Each code has its own max_uses, 1 by default, and an optional customer. A buyer who types a code gets the discount's rules; each use records the code.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										count: { type: "integer", minimum: 1, maximum: 1000 },
										max_uses: {
											type: "integer",
											minimum: 1,
											default: 1,
											description: "Uses allowed for each code.",
										},
										customer_id: publicIdOpenApi("cus", {
											description:
												"Limits every code in the batch to this customer.",
										}),
										prefix: {
											type: "string",
											pattern: "^[A-Za-z0-9]{1,16}$",
											description:
												"Letters or digits placed before the random part, as PREFIX-XXXXXXXXXX.",
										},
									},
									required: ["count"],
								},
								example: { count: 500, max_uses: 1, prefix: "LAUNCH" },
							},
						},
					},
					responses: {
						"201": {
							description: "Codes created",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: listOf(discountCodeSchemaOpenApi),
								},
							},
						},
						"400": errorContent(
							"Invalid request body",
							["VALIDATION_ERROR", "INVALID_JSON"],
							true,
						),
						"403": originForbiddenResponse,
						"404": errorContent("Discount or customer not found", [
							"DISCOUNT_NOT_FOUND",
							"CUSTOMER_NOT_FOUND",
						]),
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { internalAdapter } = ctx.context;
			const { id } = ctx.params;
			await requireDiscount(internalAdapter, id);
			const { count, max_uses, customer_id, prefix } = ctx.body;
			if (
				customer_id &&
				!(await internalAdapter.findCustomerById(customer_id))
			) {
				throw new ApiError(
					`No customer found with id: '${customer_id}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const data = await internalAdapter.createDiscountCodes({
				discount_id: stripPrefix(id),
				count,
				max_uses,
				customer_id: customer_id ?? null,
				prefix: prefix ?? null,
			});
			return ctx.json(
				{
					object: "list" as const,
					data,
					has_more: false as const,
					url: `/v1/discounts/${id}/codes`,
				},
				{ status: 201 },
			);
		},
	);

export const listDiscountCodes = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id/codes",
		{
			method: "GET",
			operationId: "listDiscountCodes",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: discountCodeBatchParamsSchema,
			query: discountCodeListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List the codes of a discount",
					tags: ["Discounts"],
					description:
						"List the codes of one discount, newest first, each with its max_uses and times_used.",
					parameters: [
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
							schema: publicIdOpenApi("dc"),
							description: startingAfterDescription,
						},
					],
					responses: {
						"200": {
							description: "A paginated list of discount codes",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: listOf(discountCodeSchemaOpenApi),
								},
							},
						},
						"400": errorContent(
							"Invalid query parameter",
							["VALIDATION_ERROR"],
							true,
						),
						"403": originForbiddenResponse,
						"404": errorContent("Discount not found", ["DISCOUNT_NOT_FOUND"]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			await requireDiscount(ctx.context.internalAdapter, id);
			const { limit, starting_after } = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listDiscountCodes({
					discount_id: stripPrefix(id),
					limit,
					starting_after,
				}),
				{ status: 200 },
			);
		},
	);

export const listDiscountRedemptions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id/redemptions",
		{
			method: "GET",
			operationId: "listDiscountRedemptions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: discountCodeBatchParamsSchema,
			query: discountRedemptionListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List the uses of a discount",
					tags: ["Discounts"],
					description:
						"List the redemptions of one discount, newest first. Each row shows the customer, the amount taken off and the discount_code_id the buyer typed, when the discount has codes. Filters narrow the list by code, customer, invoice or subscription.",
					parameters: [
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
							schema: publicIdOpenApi("dr"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("dr"),
							description: endingBeforeDescription,
						},
						{
							name: "discount_code_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("dc"),
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
						},
					],
					responses: {
						"200": {
							description: "A paginated list of discount redemptions",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: listOf({
										type: "object",
										properties: {
											id: publicIdOpenApi("dr"),
											object: {
												type: "string",
												enum: ["discount_redemption"],
											},
											discount_id: publicIdOpenApi("di"),
											customer_id: publicIdOpenApi("cus"),
											invoice_id: publicIdOpenApi("in", { nullable: true }),
											subscription_id: publicIdOpenApi("sub", {
												nullable: true,
											}),
											discount_code_id: publicIdOpenApi("dc", {
												nullable: true,
											}),
											discount_amount: { type: "integer" },
											created_at: { type: "integer" },
										},
									}),
								},
							},
						},
						"400": errorContent(
							"Invalid query parameter",
							["VALIDATION_ERROR", "INVALID_CURSOR"],
							true,
						),
						"403": originForbiddenResponse,
						"404": errorContent("Discount not found", ["DISCOUNT_NOT_FOUND"]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			await requireDiscount(ctx.context.internalAdapter, id);
			const {
				limit,
				starting_after,
				ending_before,
				discount_code_id,
				customer_id,
				invoice_id,
				subscription_id,
			} = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listDiscountRedemptions(
					limit,
					starting_after && stripPrefix(starting_after),
					ending_before && stripPrefix(ending_before),
					{
						discount_id: stripPrefix(id),
						discount_code_id: discount_code_id && stripPrefix(discount_code_id),
						customer_id: customer_id && stripPrefix(customer_id),
						invoice_id: invoice_id && stripPrefix(invoice_id),
						subscription_id: subscription_id && stripPrefix(subscription_id),
					},
				),
				{ status: 200 },
			);
		},
	);
