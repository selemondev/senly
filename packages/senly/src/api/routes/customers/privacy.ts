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
	transactionalInternalErrorResponse,
} from "@/core/api/utils/openapi-responses";
import {
	anonymizeCustomerData,
	exportCustomerData,
} from "@/core/customers/privacy";
import { customerRetrieveSchema } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const customerAnonymizeOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("cus"),
		object: { type: "string", enum: ["customer"] },
		anonymized: { type: "boolean", enum: [true] },
		anonymized_at: { type: "integer", description: "Unix timestamp" },
		removed: {
			type: "object",
			properties: {
				payment_attempts: { type: "integer", minimum: 0 },
				payment_receipts: { type: "integer", minimum: 0 },
				refund_parties: { type: "integer", minimum: 0 },
				payment_methods: { type: "integer", minimum: 0 },
				events: { type: "integer", minimum: 0 },
				webhook_deliveries: { type: "integer", minimum: 0 },
			},
			required: [
				"payment_attempts",
				"payment_receipts",
				"refund_parties",
				"payment_methods",
				"events",
				"webhook_deliveries",
			],
		},
	},
	required: ["id", "object", "anonymized", "anonymized_at", "removed"],
};

const customerExportOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["customer_export"] },
		exported_at: { type: "integer", description: "Unix timestamp" },
		customer: { type: "object" },
		payment_methods: { type: "array", items: { type: "object" } },
		payment_attempts: { type: "array", items: { type: "object" } },
		payment_receipts: { type: "array", items: { type: "object" } },
		transactions: { type: "array", items: { type: "object" } },
		refunds: { type: "array", items: { type: "object" } },
		refund_parties: { type: "array", items: { type: "object" } },
		payouts: { type: "array", items: { type: "object" } },
		meter_credits: { type: "array", items: { type: "object" } },
		limit_usage_counters: { type: "array", items: { type: "object" } },
	},
	required: [
		"object",
		"exported_at",
		"customer",
		"payment_methods",
		"payment_attempts",
		"payment_receipts",
		"transactions",
		"refunds",
		"refund_parties",
		"payouts",
		"meter_credits",
		"limit_usage_counters",
	],
};

export const anonymizeCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/anonymize",
		{
			method: "POST",
			operationId: "anonymizeCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: customerRetrieveSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Anonymize a customer",
					tags: ["Customers"],
					description:
						"Atomically removes customer personal data and stored payer addresses across customer records, payment attempts, payment receipts, refund parties, payment methods, events, and webhook deliveries. Refuses with 409 CUSTOMER_HAS_OPEN_PAYMENTS while any live attempt or open receipt, refund, or payout exists.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
					],
					responses: {
						"200": {
							description: "Customer anonymized successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerAnonymizeOpenApiSchema,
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
								"Customer has live attempts or open receipts, refunds, or payouts",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_HAS_OPEN_PAYMENTS",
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
			const result = await anonymizeCustomerData(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				ctx.params.id,
				{
					apiVersion: ctx.context.version,
					requestId: ctx.context.requestId,
					ipAddress: getAuditIpAddress(ctx.request, ctx.context.options),
					userAgent: ctx.request?.headers.get("user-agent") ?? undefined,
					instanceSecret: ctx.context.secret,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const exportCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/export",
		{
			method: "GET",
			operationId: "exportCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerRetrieveSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Export a customer's data",
					tags: ["Customers"],
					description:
						"Exports the customer record, stored payer identifiers (including full wallet addresses before anonymization or retention removal), transaction IDs, refund parties, meter credits with their adjustments and remainders, and usage-limit counters with their changes. Every export is recorded in the audit log.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
					],
					responses: {
						"200": {
							description: "Customer data exported successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerExportOpenApiSchema,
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
			const result = await exportCustomerData(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				ctx.params.id,
				{
					apiVersion: ctx.context.version,
					requestId: ctx.context.requestId,
					ipAddress: getAuditIpAddress(ctx.request, ctx.context.options),
					userAgent: ctx.request?.headers.get("user-agent") ?? undefined,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);
