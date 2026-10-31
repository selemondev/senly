import { ENVELOPE_ERROR_TYPES } from "@senly/errors/types";

import { commonHeaders, rateLimitHeaders, retryHeaders } from "../constant";
import type { BetterCallOpenAPISchema, SenlyOpenAPI } from "./openapi";

type SenlyOpenAPIResponse = NonNullable<SenlyOpenAPI["responses"]>[string];

export const errorSchema = (
	type: string,
	codes: string[],
	opts?: { includeParam?: boolean; includeRequestIdRequired?: boolean },
): BetterCallOpenAPISchema => ({
	type: "object",
	properties: {
		error: {
			type: "object",
			properties: {
				type: { type: "string", enum: [type] },
				code: { type: "string", enum: codes },
				message: { type: "string" },
				...(opts?.includeParam
					? {
							param: {
								type: "string",
								description: "The field that failed validation",
							},
						}
					: {}),
				request_id: {
					type: "string",
					...(opts?.includeRequestIdRequired
						? { description: "Use this when contacting support" }
						: {}),
				},
			},
			required: [
				"type",
				"code",
				"message",
				...(opts?.includeRequestIdRequired ? ["request_id"] : []),
			],
		},
	},
});

export const rateLimitResponse: SenlyOpenAPIResponse = {
	description: "Rate limit exceeded",
	headers: { ...commonHeaders, ...rateLimitHeaders, ...retryHeaders },
	content: {
		"application/json": {
			schema: errorSchema("rate_limit_error", ["RATE_LIMIT_EXCEEDED"]),
		},
	},
};

export const internalErrorResponse: SenlyOpenAPIResponse = {
	description: "Internal server error",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("api_error", ["INTERNAL_ERROR"], {
				includeRequestIdRequired: true,
			}),
		},
	},
};

export const serviceUnavailableResponse: SenlyOpenAPIResponse = {
	description: "Service temporarily unavailable",
	headers: { ...commonHeaders, ...retryHeaders },
	content: {
		"application/json": {
			schema: errorSchema("api_error", [
				"SERVICE_UNAVAILABLE",
				"DATABASE_UNAVAILABLE",
			]),
		},
	},
};

export const lastErrorOpenApi = (resource: "payment" | "refund") => ({
	type: "object" as const,
	nullable: true,
	description: `The most recent error on the ${resource}, or null`,
	properties: {
		type: {
			type: "string" as const,
			enum: [...ENVELOPE_ERROR_TYPES],
		},
		code: {
			type: "string" as const,
			description: "Senly error code, such as customer_unreachable",
		},
		message: {
			type: "string" as const,
			description: "What happened, in one sentence",
		},
		action: {
			type: "string" as const,
			description: "The next step that resolves the error",
		},
		url: {
			type: "string" as const,
			description: "Path of the error's docs page",
		},
		provider_code: {
			type: "string" as const,
			nullable: true,
			description:
				"Raw result code from the provider, such as Daraja's 1037, or null",
		},
		timestamp: { type: "string" as const, description: "ISO 8601 time" },
	},
	required: ["code", "message", "timestamp"],
});
