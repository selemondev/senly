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
