import { ApiError } from "@senly/errors";

/**
 * Refactor notes:
 * - Collapsed the structured event-data builder to a single-expression return.
 * - Kept event payload construction and redaction behavior unchanged.
 */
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

const REDACTED_EVENT_KEYS = new Set([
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

export const getErrorMeta = (error: unknown): SenlyErrorEventMeta => {
	if (error instanceof ApiError) {
		return {
			name: error.name,
			message: error.message,
			code: error.errorCode,
			statusCode: Number(error.statusCode),
		};
	}

	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			code: "INTERNAL_SERVER_ERROR",
			statusCode: 500,
		};
	}

	return {
		name: "Error",
		message: String(error),
		code: "INTERNAL_SERVER_ERROR",
		statusCode: 500,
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
