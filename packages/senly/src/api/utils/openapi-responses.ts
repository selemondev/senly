import { ENVELOPE_ERROR_TYPES } from "@senly/errors/types";

import { commonHeaders, rateLimitHeaders, retryHeaders } from "../constant";
import { apiErrorType } from "./error-type";
import type {
	BetterCallOpenAPISchema,
	OpenApiJsonObject,
	SenlyOpenAPI,
} from "./openapi";

type SenlyOpenAPIResponse = NonNullable<SenlyOpenAPI["responses"]>[string];

const agentOpenApi = {
	type: "object" as const,
	description: "What an automated client does next",
	properties: {
		retry: {
			type: "string" as const,
			enum: [
				"same_request",
				"new_attempt",
				"new_request",
				"after_wait",
				"none",
			],
			description:
				"same_request: send it again; new_attempt: confirm a new attempt on the same payment intent; new_request: start a new request; after_wait: wait wait_seconds first; none: do not retry",
		},
		wait_seconds: {
			type: "integer" as const,
			description: "Seconds to wait before the retry, for after_wait",
		},
		needs_customer: {
			type: "boolean" as const,
			description:
				"True when the buyer must act on their own screen before a retry can succeed",
		},
		instruction: {
			type: "string" as const,
			description: "One sentence naming the next API step",
		},
	},
	required: ["retry", "needs_customer", "instruction"],
};

const locationOpenApi = {
	type: "string",
	enum: ["body", "query", "path"],
	description: "Where the field is in the request",
};

/** The `param`, `location` and `errors` fields a VALIDATION_ERROR body carries. */
export const validationErrorProperties = {
	param: {
		type: "string",
		description: "The first field that failed validation",
	},
	location: locationOpenApi,
	errors: {
		type: "array",
		description: "Every field that failed validation, in request order",
		items: {
			type: "object",
			properties: {
				param: { type: "string" },
				location: locationOpenApi,
				message: { type: "string" },
			},
			required: ["param", "location", "message"],
		},
	},
};

export const errorSchema = (
	type: string,
	codes: string[],
	opts?: { includeParam?: boolean; context?: BetterCallOpenAPISchema },
): BetterCallOpenAPISchema => {
	const properties: OpenApiJsonObject = {};
	properties.type = { type: "string", enum: [type] };
	properties.code = { type: "string", enum: codes };
	properties.status = {
		type: "integer",
		description: "The HTTP status of the response",
	};
	properties.message = { type: "string" };
	if (opts?.includeParam) {
		properties.param = validationErrorProperties.param;
		properties.location = validationErrorProperties.location;
		properties.errors = validationErrorProperties.errors;
	}
	properties.request_id = {
		type: "string",
		description: "Use this when contacting support",
	};
	properties.timestamp = {
		type: "integer",
		description: "When the error occurred, in Unix epoch milliseconds",
	};
	if (opts?.context) {
		properties.context = opts.context;
	}
	properties.action = {
		type: "string",
		description:
			"What the app's engineers do next, when the error has a next step",
	};
	properties.agent = agentOpenApi;

	return {
		type: "object",
		properties: {
			error: {
				type: "object",
				properties,
				required: [
					"type",
					"code",
					"status",
					"message",
					"request_id",
					"timestamp",
				],
			},
		},
	};
};

/** Documents one route-specific error status with the codes the route sends for it. */
export const errorResponseOpenApi = (
	status: number,
	description: string,
	codes: string[],
	opts?: { includeParam?: boolean; context?: BetterCallOpenAPISchema },
): SenlyOpenAPIResponse => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema(apiErrorType(status), codes, opts),
		},
	},
});

export const originForbiddenResponse: SenlyOpenAPIResponse = {
	description: "Request origin not in the trusted origins",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", [
				"REQUEST_ORIGIN_FORBIDDEN",
			]),
		},
	},
};

export const unsupportedMediaTypeResponse: SenlyOpenAPIResponse = {
	description: "Request body is not application/json",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", ["UNSUPPORTED_MEDIA_TYPE"]),
		},
	},
};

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
			schema: errorSchema("api_error", ["INTERNAL_SERVER_ERROR"]),
		},
	},
};

export const transactionalInternalErrorResponse: SenlyOpenAPIResponse = {
	description: "Internal server error, or database transactions are turned off",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("api_error", [
				"INTERNAL_SERVER_ERROR",
				"DATABASE_TRANSACTIONS_REQUIRED",
			]),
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
				"DATABASE_LOCK_CONFLICT",
				"SCHEMA_NOT_MIGRATED",
			]),
		},
	},
};

export const lastErrorOpenApi = (
	resource: "payment" | "refund" | "payout",
) => ({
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
		agent: agentOpenApi,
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
