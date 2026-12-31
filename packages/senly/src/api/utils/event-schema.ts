import { ApiError } from "@senly/errors";
import {
	NAME_KEYS,
	normalizeRedactionKey,
	PAYER_IDENTIFIER_KEYS,
	REDACTED,
	SECRET_KEYS,
} from "@senly/logger/redaction-keys";
import * as z from "zod";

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

const sqlDriverErrorSchema = z.object({
	code: z.string().optional(),
	table: z.string().optional(),
	constraint: z.string().optional(),
	cause: z.unknown().optional(),
});

const getSqlErrorMeta = (
	cause: unknown,
): Pick<SenlyErrorEventMeta, "sqlState" | "table" | "constraint"> => {
	const seen = new Set<unknown>();
	let current: unknown = cause;
	while (current instanceof Object && !seen.has(current)) {
		seen.add(current);
		const parsed = sqlDriverErrorSchema.safeParse(current);
		if (!parsed.success) {
			break;
		}
		if (
			parsed.data.code !== undefined &&
			SQLSTATE_PATTERN.test(parsed.data.code)
		) {
			const meta: Pick<
				SenlyErrorEventMeta,
				"sqlState" | "table" | "constraint"
			> = {
				sqlState: parsed.data.code,
			};
			if (parsed.data.table) {
				meta.table = parsed.data.table;
			}
			if (parsed.data.constraint) {
				meta.constraint = parsed.data.constraint;
			}
			return meta;
		}
		current = parsed.data.cause;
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

const PHONE_KEY_PARTS = ["phone", "msisdn"];
const PERSON_NAME_SUFFIXES = ["firstname", "middlename", "lastname"];
const EVENT_NAME_KEYS = new Set([
	...NAME_KEYS,
	normalizeRedactionKey("customer_name"),
	normalizeRedactionKey("payer_name"),
]);
const MIN_FULL_PHONE_DIGITS = 9;
const ACCOUNT_REFERENCE_KEYS = new Set(
	["bill_ref_number", "billreference", "account_reference"].map(
		normalizeRedactionKey,
	),
);
const PHONE_NUMBER_REFERENCE = /^\+?[\d\s-]+$/;

// STRUCTURAL: event data is whatever the emitter passed, including raw provider fields.
const redactEventPhone = (value: unknown): unknown => {
	const tag = Object.prototype.toString.call(value);
	if (value === null || value === undefined || tag === "[object Boolean]") {
		return value;
	}
	if (
		(tag === "[object String]" || tag === "[object Number]") &&
		String(value).replace(/\D/g, "").length < MIN_FULL_PHONE_DIGITS
	) {
		return value;
	}
	return REDACTED;
};

// STRUCTURAL: event data is whatever the emitter passed, including raw provider fields.
const redactEventEntry = (key: string, value: unknown): unknown => {
	const normalized = normalizeRedactionKey(key);
	if (
		SECRET_KEYS.has(normalized) ||
		EVENT_NAME_KEYS.has(normalized) ||
		PAYER_IDENTIFIER_KEYS.has(normalized) ||
		PERSON_NAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
	) {
		return REDACTED;
	}
	if (PHONE_KEY_PARTS.some((part) => normalized.includes(part))) {
		return redactEventPhone(value);
	}
	const valueTag = Object.prototype.toString.call(value);
	if (
		ACCOUNT_REFERENCE_KEYS.has(normalized) &&
		(valueTag === "[object String]" || valueTag === "[object Number]") &&
		PHONE_NUMBER_REFERENCE.test(String(value).trim()) &&
		String(value).replace(/\D/g, "").length >= MIN_FULL_PHONE_DIGITS
	) {
		return REDACTED;
	}
	return redactEventValue(value);
};

export const redactEventValue = <T = unknown>(value: T): T => {
	if (Array.isArray(value)) {
		// SAFETY: the copy keeps every element; only redacted leaves change type.
		return value.map((item) => redactEventValue(item)) as T;
	}

	if (!(value instanceof Object) || value instanceof Function) {
		return value;
	}

	const redacted = new Map<string, unknown>();
	let nameValue: unknown;
	let keyValue: unknown;
	let hasValueKey = false;
	let rawValue: unknown;
	for (const [key, entryValue] of Object.entries(value)) {
		redacted.set(key, redactEventEntry(key, entryValue));
		if (key === "Name") {
			nameValue = entryValue;
		} else if (key === "Key") {
			keyValue = entryValue;
		} else if (key === "Value") {
			hasValueKey = true;
			rawValue = entryValue;
		}
	}
	const parsedLabel = z.string().safeParse(nameValue ?? keyValue);
	if (hasValueKey && parsedLabel.success) {
		redacted.set("Value", redactEventEntry(parsedLabel.data, rawValue));
	}

	// SAFETY: the copy keeps every key; only redacted leaves change type.
	return Object.fromEntries(redacted) as T;
};
