import { EmailDeliveryStatus } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { stripPrefix } from "@/core/db/utils";
import type { EmailDeliveryListRequest } from "@/core/schemas";
import { emailDeliveryListRequestSchema } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const listEmailDeliveries = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/email_deliveries",
		{
			method: "GET",
			operationId: "listEmailDeliveries",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: emailDeliveryListRequestSchema,
			metadata: {
				$Infer: { query: {} as EmailDeliveryListRequest },
				openapi: openapi({
					summary: "List email deliveries",
					tags: ["Email Deliveries"],
					description:
						"List the customer emails that Senly sent, failed to send or held back for a test clock, newest first, with optional filters by customer, test clock, email type and status. A held email carries its data and the clock time at which it would have been sent.",
					parameters: [
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
							description: "Filter by customer",
						},
						{
							name: "test_clock_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("clock"),
							description: "Filter by test clock",
						},
						{
							name: "type",
							in: "query",
							required: false,
							schema: { type: "string", maxLength: 64 },
							description: "Filter by email type, such as invoice.finalized",
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: Object.values(EmailDeliveryStatus),
							},
							description: "Filter by delivery status",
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
							description: "Number of email deliveries to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("emd"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("emd"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Email deliveries listed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/EmailDeliveryList" },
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
				customer_id,
				test_clock_id,
				type,
				status,
			} = ctx.query;
			const result = await ctx.context.internalAdapter.listEmailDeliveries(
				limit,
				starting_after && stripPrefix(starting_after),
				ending_before && stripPrefix(ending_before),
				{
					customer_id: customer_id && stripPrefix(customer_id),
					test_clock_id: test_clock_id && stripPrefix(test_clock_id),
					type,
					status,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);
