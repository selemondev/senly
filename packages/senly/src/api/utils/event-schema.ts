import { ApiError } from "@senly/errors";
import type { DatabaseDriverError } from "@senly/errors/types";

export interface SenlyRequestEventMeta {
	requestId: string | null;
	method: string | null;
	route: string;
	statusCode: number;
	durationMs: number;
	userAgent: string | null;
	forwardedFor?: string | null;
	realIp?: string | null;
}

export interface SenlyApiEventMeta {
	id: string;
	type: string;
	objectType: string | null;
	objectId: string | null;
	apiVersion: string | null;
}

export interface SenlyErrorEventMeta {
	name: string;
	message: string;
	code: string;
	statusCode: number;
	sqlState?: string;
	table?: string;
	constraint?: string;
}

export interface SenlyStructuredEventData<
	TResource = unknown,
	TDetails = unknown,
	TRelated = unknown,
> {
	domain: string;
	action: string;
	outcome: "started" | "succeeded" | "failed" | "info";
	resource: TResource | null;
	request: SenlyRequestEventMeta | null;
	apiEvent: SenlyApiEventMeta | null;
	related: TRelated | null;
	details: TDetails | null;
	error: SenlyErrorEventMeta | null;
}

export const REDACTED_EVENT_KEYS = new Set([
	"authorization",
	"cookie",
	"set-cookie",
	"password",
	"secret",
	"token",
	"apiKey",
	"api_key",
	"accessToken",
	"access_token",
	"refreshToken",
	"refresh_token",
	"securityCredential",
	"security_credential",
	"signature",
	"x-signature",
	"x-daraja-signature",
	"webhookSecret",
	"webhook_secret",
	"msisdn",
	"normalized_msisdn",
	"phone_number",
	"first_name",
	"middle_name",
	"last_name",
]);

export const buildEventData = <
	TResource = unknown,
	TDetails = unknown,
	TRelated = unknown,
>(input: {
	domain: string;
	action: string;
	outcome?: "started" | "succeeded" | "failed" | "info";
	resource?: TResource | null;
	request?: SenlyRequestEventMeta | null;
	apiEvent?: SenlyApiEventMeta | null;
	related?: TRelated | null;
	details?: TDetails | null;
	error?: SenlyErrorEventMeta | null;
}): SenlyStructuredEventData<TResource, TDetails, TRelated> => ({
	domain: input.domain,
	action: input.action,
	outcome: input.outcome ?? "succeeded",
	resource: input.resource ?? null,
	request: input.request ?? null,
	apiEvent: input.apiEvent ?? null,
	related: input.related ?? null,
	details: input.details ?? null,
	error: input.error ?? null,
});

export const getApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type?: string | null;
		object_id?: string | null;
		api_version?: string | null;
	} | null,
): SenlyApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const UNEXPECTED_ERROR_MESSAGE = "An unexpected error occurred";
const SQLSTATE_PATTERN = /^[0-9A-DF-Z][0-9A-Z]{4}$/;

const getSqlErrorMeta = (
	cause: unknown,
): Pick<SenlyErrorEventMeta, "sqlState" | "table" | "constraint"> => {
	const seen = new Set<unknown>();
	let current = cause as DatabaseDriverError | undefined;
	while (current && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		if (
			typeof current.code === "string" &&
			SQLSTATE_PATTERN.test(current.code)
		) {
			return {
				sqlState: current.code,
				...(current.table && { table: current.table }),
				...(current.constraint && { constraint: current.constraint }),
			};
		}
		current = current.cause as DatabaseDriverError | undefined;
	}
	return {};
};

export const getErrorMeta = (cause: unknown): SenlyErrorEventMeta => {
	if (cause instanceof ApiError) {
		return {
			name: cause.name,
			message: cause.message,
			code: cause.errorCode,
			statusCode: Number(cause.statusCode),
		};
	}

	return {
		name: cause instanceof Error ? cause.name : "Error",
		message: UNEXPECTED_ERROR_MESSAGE,
		code: "INTERNAL_SERVER_ERROR",
		statusCode: 500,
		...getSqlErrorMeta(cause),
	};
};

export const redactEventValue = <T = unknown>(value: T): T => {
	if (Array.isArray(value)) {
		return value.map((item) => redactEventValue(item)) as T;
	}

	if (!value || typeof value !== "object") {
		return value;
	}

	const entries = Object.entries(value as Record<string, unknown>).map(
		([key, entryValue]) => [
			key,
			REDACTED_EVENT_KEYS.has(key)
				? "[redacted]"
				: redactEventValue(entryValue),
		],
	);

	return Object.fromEntries(entries) as T;
};
