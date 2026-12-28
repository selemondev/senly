import {
	API_ERROR_GUIDANCE,
	apiGuidanceForErrorCode,
	ApiError,
	EndpointError,
	type ProviderErrors,
} from "@senly/errors";
import type { DatabaseDriverError, ErrorContext } from "@senly/errors/types";
import type { Status } from "better-call";
import { APIError } from "better-call";
import * as z from "zod";

import { realClock } from "../context/clock";
import type { ApiErrorEnvelope } from "../errors";
import { PaymentPromptEnqueueError } from "../payments/prompt-enqueue-error";
import type { PaymentErrorRegistry } from "../payments/provider-errors";
import { isSenlyPluginError } from "../plugins/runtime";
import type { PaymentContext } from "../types/context";
import { apiErrorType } from "./utils/error-type";
import {
	readValidationErrors,
	validationErrorsSchema,
} from "./utils/validation-errors";

export interface ErrorResponse {
	status: number;
	body: ApiErrorEnvelope;
	headers?: Record<string, string> | undefined;
	unexpected?: Error | undefined;
	refusal?: ApiError | undefined;
}

export class StoredErrorResponse extends ApiError {
	readonly envelope: ApiErrorEnvelope;

	constructor(envelope: ApiErrorEnvelope, cause?: unknown) {
		super(
			envelope.error.message,
			envelope.error.code,
			// SAFETY: the envelope status was produced by `errorResponse`, which only emits HTTP statuses.
			envelope.error.status as Status,
			envelope.error.context,
			envelope.error.request_id,
			envelope.error.timestamp,
		);
		this.envelope = envelope;
		if (cause !== undefined) this.cause = cause;
	}
}

type DriverError = DatabaseDriverError & {
	readonly errno?: number;
	readonly sqlMessage?: string;
};

const DRIVER_VIOLATIONS = new Map<string, "unique" | "check" | "not_null">([
	["23505", "unique"],
	["ER_DUP_ENTRY", "unique"],
	["1062", "unique"],
	["23514", "check"],
	["ER_CHECK_CONSTRAINT_VIOLATED", "check"],
	["3819", "check"],
	["23502", "not_null"],
	["ER_BAD_NULL_ERROR", "not_null"],
	["1048", "not_null"],
]);

const REQUEST_INPUT_VIOLATIONS = new Map<string, "check">([
	["22001", "check"],
	["22003", "check"],
	["22021", "check"],
	["22P05", "check"],
	["ER_DATA_TOO_LONG", "check"],
	["1406", "check"],
	["ER_WARN_DATA_OUT_OF_RANGE", "check"],
	["1264", "check"],
	["ER_DATA_OUT_OF_RANGE", "check"],
	["1690", "check"],
]);

const driverErrorSchema = z.object({
	code: z
		.union([z.string(), z.number()])
		.transform(String)
		.optional()
		.catch(undefined),
	errno: z.number().optional().catch(undefined),
	constraint: z.string().optional().catch(undefined),
	detail: z.string().optional().catch(undefined),
	table: z.string().optional().catch(undefined),
	column: z.string().optional().catch(undefined),
	sqlMessage: z.string().optional().catch(undefined),
	cause: z.unknown().optional(),
});

const extractDatabaseDriverError = (
	cause: unknown,
): { driver: DriverError; rawCause: unknown } | null => {
	const seen = new Set<unknown>();
	let current: unknown = cause;

	while (current instanceof Object && !seen.has(current)) {
		seen.add(current);
		const parsed = driverErrorSchema.safeParse(current);
		if (!parsed.success) {
			break;
		}
		if (
			parsed.data.code ||
			parsed.data.errno ||
			parsed.data.constraint ||
			parsed.data.detail
		) {
			return { driver: parsed.data, rawCause: current };
		}

		current = parsed.data.cause;
	}

	return null;
};

const driverColumnName = z.string();

const driverColumn = (databaseError: DatabaseDriverError): string | undefined =>
	driverColumnName.safeParse(databaseError.column).data;

const extractConstraintField = (
	databaseError: DatabaseDriverError,
): string | undefined => {
	const detailMatch = databaseError.detail?.match(/Key \(([^)]+)\)=/);

	if (detailMatch?.[1]) {
		return detailMatch[1];
	}

	return driverColumn(databaseError);
};

const normalizeRequestFieldName = (
	field: string,
	body?: ErrorContext,
): string => {
	if (field === "email" && body && "email" in body) {
		return "email";
	}

	return field;
};

const formatResourceName = (table?: string): string => {
	if (!table) return "Resource";

	const singularName = table.endsWith("ies")
		? `${table.slice(0, -3)}y`
		: table.endsWith("s")
			? table.slice(0, -1)
			: table;

	return singularName
		.replace(/_/g, " ")
		.replace(/\b\w/g, (character) => character.toUpperCase());
};

const formatErrorCodePrefix = (resource: string): string => {
	return resource.toUpperCase().replace(/\s+/g, "_");
};

const getEndpointErrorDetails = (cause: unknown) => {
	if (cause instanceof EndpointError) {
		return {
			originalError: cause.cause,
			requestContext: cause.requestContext,
		};
	}

	return {
		originalError: cause,
		requestContext: undefined,
	};
};

const formatFieldName = (field: string): string => {
	return field.replace(/_/g, " ");
};

export const createPersistenceApiError = (cause: unknown): ApiError | null => {
	const { originalError, requestContext } = getEndpointErrorDetails(cause);
	const extracted = extractDatabaseDriverError(originalError);

	if (!extracted) {
		return null;
	}
	const { driver: databaseError, rawCause } = extracted;

	const rawField = extractConstraintField(databaseError);

	const field = rawField
		? normalizeRequestFieldName(rawField, requestContext?.body)
		: undefined;
	const requestId = requestContext?.requestId;
	const withDriverCause = (error: ApiError) =>
		Object.defineProperty(error, "cause", {
			value: rawCause,
			enumerable: false,
			writable: true,
			configurable: true,
		});

	const driverCode = String(databaseError.code ?? "");
	const driverErrno = String(databaseError.errno ?? "");
	const violation =
		DRIVER_VIOLATIONS.get(driverCode) ??
		DRIVER_VIOLATIONS.get(driverErrno) ??
		(requestContext
			? (REQUEST_INPUT_VIOLATIONS.get(driverCode) ??
				REQUEST_INPUT_VIOLATIONS.get(driverErrno))
			: undefined);
	const resource = formatResourceName(
		databaseError.table ??
			(violation === "unique"
				? databaseError.sqlMessage?.match(/ for key '([^'.]+)\./)?.[1]
				: undefined),
	);
	const errorCodePrefix = formatErrorCodePrefix(resource);

	if (violation === "unique") {
		return withDriverCause(
			new ApiError(
				field
					? `${resource} with this ${formatFieldName(field)} already exists`
					: `${resource} already exists`,
				`${errorCodePrefix}_ALREADY_EXISTS`,
				409,
				field ? { field } : undefined,
				requestId,
			),
		);
	}

	if (violation === "check") {
		return withDriverCause(
			new ApiError(
				field
					? `Invalid value for '${field}'`
					: "The request violates a database constraint",
				"DATABASE_CONSTRAINT_VIOLATION",
				400,
				field ? { field } : undefined,
				requestId,
			),
		);
	}

	if (violation === "not_null") {
		const missingField =
			driverColumn(databaseError) ??
			databaseError.sqlMessage?.match(/^Column '([^']+)' cannot be null/)?.[1];

		return withDriverCause(
			new ApiError(
				missingField
					? `Missing required field '${missingField}'`
					: "A required field is missing",
				"REQUIRED_FIELD_MISSING",
				400,
				missingField ? { field: missingField } : undefined,
				requestId,
			),
		);
	}

	return null;
};

const UNAVAILABLE_SQLSTATES = new Set<string>([
	"08000",
	"08001",
	"08003",
	"08004",
	"08006",
	"57P01",
	"57P02",
	"57P03",
	"53300",
]);

const UNAVAILABLE_MYSQL_CODES = new Set<string>([
	"PROTOCOL_CONNECTION_LOST",
	"ER_CON_COUNT_ERROR",
]);

const UNAVAILABLE_SOCKET_CODES = new Set<string>([
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
	"EPIPE",
	"ENOTFOUND",
	"EAI_AGAIN",
]);

const unavailableErrorSchema = z.object({
	code: z.string().optional().catch(undefined),
	name: z.string().optional().catch(undefined),
	message: z.string().optional().catch(undefined),
	cause: z.unknown().optional(),
	fatal: z.boolean().optional().catch(undefined),
	query: z.string().optional().catch(undefined),
	params: z.array(z.unknown()).optional().catch(undefined),
});

export const createUnavailableApiError = (cause: unknown): ApiError | null => {
	const { originalError } = getEndpointErrorDetails(cause);
	if (originalError instanceof ApiError || originalError instanceof APIError) {
		return null;
	}
	const seen = new Set<unknown>();
	let current = originalError;
	let underDatabaseQuery = false;
	while (current instanceof Object && !seen.has(current)) {
		if (current instanceof PaymentPromptEnqueueError) return null;
		seen.add(current);
		const parsed = unavailableErrorSchema.safeParse(current);
		if (!parsed.success) break;
		const record = parsed.data;
		const code = record.code ?? "";
		if (
			UNAVAILABLE_SQLSTATES.has(code) ||
			UNAVAILABLE_MYSQL_CODES.has(code) ||
			(UNAVAILABLE_SOCKET_CODES.has(code) &&
				(underDatabaseQuery || record.fatal === true)) ||
			record.name === "MaxRetriesPerRequestError" ||
			record.message === "timeout exceeded when trying to connect" ||
			record.message === "Connection is closed."
		) {
			return Object.defineProperty(
				new ApiError(
					"The database or Redis is unreachable. Send the request again in 30 seconds.",
					"DATABASE_UNAVAILABLE",
					503,
				),
				"cause",
				{
					value: current,
					enumerable: false,
					writable: true,
					configurable: true,
				},
			);
		}
		if (record.query !== undefined && record.params !== undefined) {
			underDatabaseQuery = true;
		}
		current = record.cause;
	}
	return null;
};

const LOCK_CONFLICT_CODES = new Set<string>([
	"40P01",
	"55P03",
	"ER_LOCK_DEADLOCK",
	"ER_LOCK_WAIT_TIMEOUT",
]);

const lockConflictErrorSchema = z.object({
	code: z.string().optional().catch(undefined),
	cause: z.unknown().optional(),
});

const createLockConflictApiError = (cause: unknown): ApiError | null => {
	const { originalError } = getEndpointErrorDetails(cause);
	if (originalError instanceof ApiError || originalError instanceof APIError) {
		return null;
	}
	const seen = new Set<unknown>();
	let current = originalError;
	while (current instanceof Object && !seen.has(current)) {
		seen.add(current);
		const parsed = lockConflictErrorSchema.safeParse(current);
		if (!parsed.success) break;
		const record = parsed.data;
		if (record.code !== undefined && LOCK_CONFLICT_CODES.has(record.code)) {
			return Object.defineProperty(
				new ApiError(
					"Another request held a lock on the same rows. Send the request again in 5 seconds with the same Idempotency-Key.",
					"DATABASE_LOCK_CONFLICT",
					503,
				),
				"cause",
				{
					value: current,
					enumerable: false,
					writable: true,
					configurable: true,
				},
			);
		}
		current = record.cause;
	}
	return null;
};

const MISSING_SCHEMA_DRIVER_CODES = new Set<unknown>([
	"42P01",
	"42703",
	"ER_NO_SUCH_TABLE",
	"ER_BAD_FIELD_ERROR",
	1146,
	1054,
]);

export const createMissingSchemaApiError = (
	cause: unknown,
): ApiError | null => {
	const { originalError } = getEndpointErrorDetails(cause);
	if (originalError instanceof ApiError || originalError instanceof APIError) {
		return null;
	}
	const seen = new Set<unknown>();
	let current = originalError;
	while (current instanceof Object && !seen.has(current)) {
		seen.add(current);
		// SAFETY: pg, PGlite, mysql2 and Drizzle errors are objects whose `code`, `errno` and `cause` are optional.
		const record = current as {
			code?: unknown;
			errno?: unknown;
			cause?: unknown;
		};
		if (
			MISSING_SCHEMA_DRIVER_CODES.has(record.code) ||
			MISSING_SCHEMA_DRIVER_CODES.has(record.errno)
		) {
			return Object.defineProperty(
				new ApiError(
					"The database is missing a table or column this build needs. Run npx @senly/cli migrate against this database, then send the request again.",
					"SCHEMA_NOT_MIGRATED",
					503,
				),
				"cause",
				{
					value: current,
					enumerable: false,
					writable: true,
					configurable: true,
				},
			);
		}
		current = record.cause;
	}
	return null;
};

export const logPersistenceRefusal = (
	logger: PaymentContext["logger"],
	route: string,
	requestId: string,
	refusal: ApiError,
) => {
	const parsedDriver = driverErrorSchema.safeParse(refusal.cause);
	const driver: DatabaseDriverError = parsedDriver.success
		? parsedDriver.data
		: {};
	try {
		logger.warn(
			`The database refused the write with ${driver.code}; answered ${refusal.statusCode} ${refusal.errorCode}.`,
			{
				request_id: requestId,
				route,
				outcome: "failed",
				error: { code: refusal.errorCode, statusCode: refusal.statusCode },
				details: {
					sql_state: driver.code,
					table: driver.table,
					constraint: driver.constraint,
					column: driverColumn(driver),
					key: extractConstraintField(driver),
				},
			},
		);
	} catch {
		// A failing logger costs this line, never the 4xx envelope.
	}
};

const responseHeaders = (
	status: number,
	headers: Record<string, string> | undefined,
	waitSeconds: number | undefined,
): Record<string, string> | undefined => {
	if (
		status !== 503 ||
		waitSeconds === undefined ||
		Object.keys(headers ?? {}).some(
			(key) => key.toLowerCase() === "retry-after",
		)
	) {
		return headers;
	}
	return {
		...headers,
		"Retry-After": String(Math.max(1, Math.ceil(waitSeconds))),
	};
};

export interface ErrorResponseOptions {
	omitGuidance?: boolean;
	paymentRegistry?: Pick<PaymentErrorRegistry, "errorWording">;
	inboundErrors?: ProviderErrors;
}

const stripGuidance = (envelope: ApiErrorEnvelope): ApiErrorEnvelope => {
	const { action: _action, agent: _agent, ...rest } = envelope.error;
	return { error: rest };
};

const apiErrorResponse = (
	apiError: ApiError,
	requestId: string,
	options?: ErrorResponseOptions,
): ErrorResponse => {
	const status = apiError.statusCode ?? 500;
	const { param, location, errors, ...context } = apiError.context ?? {};
	const parsedParam = z.string().safeParse(param);
	const parsedLocation = z.string().safeParse(location);
	const validationErrors = validationErrorsSchema.safeParse(errors);
	const guidance =
		apiError.guidance ??
		apiGuidanceForErrorCode(
			apiError.errorCode,
			apiError.providerId === undefined
				? options?.inboundErrors
				: options?.paymentRegistry?.errorWording(apiError.providerId)?.errors,
		);
	return {
		status,
		headers: responseHeaders(
			status,
			apiError.headers,
			guidance?.agent.wait_seconds,
		),
		body: {
			error: {
				type: apiErrorType(status, context.type),
				code: apiError.errorCode,
				status,
				message: apiError.message,
				...(parsedParam.success && { param: parsedParam.data }),
				...(parsedLocation.success && { location: parsedLocation.data }),
				...(validationErrors.success && { errors: validationErrors.data }),
				request_id: apiError.requestId ?? requestId,
				timestamp: apiError.timestamp ?? realClock.now().getTime(),
				...(Object.keys(context).length > 0 && { context }),
				...(options?.omitGuidance ? undefined : guidance),
			},
		},
	};
};

export const parseValidationError = (error: APIError) => {
	if (
		String(error.status) !== "VALIDATION_ERROR" &&
		error.body?.code !== "VALIDATION_ERROR"
	) {
		return null;
	}
	const errors = readValidationErrors(error.body, error.message);
	const [first] = errors;
	return {
		param: first?.param ?? "body",
		location: first?.location ?? "body",
		message: first?.message ?? "The request is not valid.",
		errors,
	};
};

const apiErrorNameSchema = z.object({
	name: z.literal("API_ERROR"),
});

// STRUCTURAL: catch-block error normalizer accepts any thrown value from route handlers and middleware.
export const errorResponse = (
	thrown: unknown,
	requestId: string,
	options?: ErrorResponseOptions,
): ErrorResponse => {
	const error = thrown instanceof EndpointError ? thrown.cause : thrown;

	if (error instanceof StoredErrorResponse) {
		const unexpected =
			error.envelope.error.status >= 500 && error.cause !== undefined
				? error.cause instanceof Error
					? error.cause
					: new Error(String(error.cause))
				: undefined;
		return {
			status: error.envelope.error.status,
			body: options?.omitGuidance
				? stripGuidance(error.envelope)
				: error.envelope,
			unexpected,
			refusal:
				error.cause === undefined
					? undefined
					: (createPersistenceApiError(error.cause) ?? undefined),
		};
	}

	const persistenceError = createPersistenceApiError(thrown);

	if (persistenceError) {
		return {
			...apiErrorResponse(persistenceError, requestId, options),
			refusal: persistenceError,
		};
	}

	if (error instanceof APIError) {
		const validation = parseValidationError(error);
		if (validation) {
			return {
				status: 400,
				body: {
					error: {
						type: "invalid_request_error",
						code: "VALIDATION_ERROR",
						status: 400,
						message: validation.message,
						param: validation.param,
						location: validation.location,
						errors: validation.errors,
						request_id: requestId,
						timestamp: realClock.now().getTime(),
						...(options?.omitGuidance
							? undefined
							: API_ERROR_GUIDANCE.VALIDATION_ERROR),
					},
				},
			};
		}
		// better-call raises BAD_REQUEST only when the JSON body fails to parse.
		const invalidJson = error.body?.code === "BAD_REQUEST";
		const code = invalidJson
			? "INVALID_JSON"
			: String(error.body?.code ?? error.status);
		const guidance = apiGuidanceForErrorCode(code, options?.inboundErrors);
		return {
			status: error.statusCode,
			body: {
				error: {
					type: apiErrorType(error.statusCode),
					code,
					status: error.statusCode,
					message: invalidJson
						? "The request body is not valid JSON."
						: (error.body?.message ?? error.message),
					request_id: requestId,
					timestamp: realClock.now().getTime(),
					...(options?.omitGuidance ? undefined : guidance),
				},
			},
		};
	}

	if (
		error instanceof ApiError ||
		apiErrorNameSchema.safeParse(error).success
	) {
		// SAFETY: guarded by instanceof ApiError or the ApiError name tag directly above.
		return apiErrorResponse(error as ApiError, requestId, options);
	}
	if (isSenlyPluginError(error)) {
		return {
			status: error.statusCode,
			body: {
				error: {
					type: "plugin_error",
					code: error.code,
					status: error.statusCode,
					message: error.message,
					plugin_id: error.pluginId,
					request_id: requestId,
					timestamp: realClock.now().getTime(),
				},
			},
		};
	}
	const lockConflict = createLockConflictApiError(thrown);
	if (lockConflict) {
		return {
			...apiErrorResponse(lockConflict, requestId, options),
			unexpected: error instanceof Error ? error : new Error(String(error)),
		};
	}
	const unavailable = createUnavailableApiError(thrown);
	if (unavailable) {
		return {
			...apiErrorResponse(unavailable, requestId, options),
			unexpected: error instanceof Error ? error : new Error(String(error)),
		};
	}
	const missingSchema = createMissingSchemaApiError(thrown);
	if (missingSchema) {
		return {
			...apiErrorResponse(missingSchema, requestId, options),
			unexpected: error instanceof Error ? error : new Error(String(error)),
		};
	}
	return {
		status: 500,
		unexpected: error instanceof Error ? error : new Error(String(error)),
		body: {
			error: {
				type: "api_error",
				code: "INTERNAL_SERVER_ERROR",
				status: 500,
				message: "An unexpected error occurred",
				request_id: requestId,
				timestamp: realClock.now().getTime(),
				...(options?.omitGuidance
					? undefined
					: API_ERROR_GUIDANCE.INTERNAL_SERVER_ERROR),
			},
		},
	};
};
