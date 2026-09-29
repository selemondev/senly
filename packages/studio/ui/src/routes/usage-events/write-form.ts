import type {
	MeterSummary,
	UsageEventCreateInput,
} from "../../../../src/lanes/domain/contract";
import type { MetadataRow } from "../customers/write-form";
import { localDateTimeMs } from "../discounts/write-form";

export type UsageEventFormValues = {
	customerId: string | null;
	eventName: string | null;
	properties: MetadataRow[];
	/** A `datetime-local` value; empty records the event at submit. */
	timestamp: string;
};

export type UsageEventFormErrors = {
	customer?: string;
	eventName?: string;
	/** Keyed by row id, so an error stays on its row across a removal. */
	properties?: Record<string, string>;
	timestamp?: string;
};

export type UsageEventCreateVerdict =
	| { state: "invalid"; errors: UsageEventFormErrors }
	| { state: "ready"; input: UsageEventCreateInput };

const CUSTOMER_REQUIRED = "Choose a customer with an external ID";
const EVENT_NAME_REQUIRED = "Choose an event name";
const KEY_REQUIRED = "Give this value a key, or clear it.";
const VALUE_REQUIRED = "Give this key a value, or remove it.";
const TIMESTAMP = "Enter a date and time, or leave it empty to record it now";

/** A number when the box holds one, so a SUM meter can add it; text otherwise. */
const NUMBER = /^-?\d+(?:\.\d+)?$/u;
const propertyValue = (text: string): string | number =>
	NUMBER.test(text) ? Number(text) : text;

/** An empty timestamp records the event at submit, not when the sheet opened. */
export const emptyUsageEventForm = (): UsageEventFormValues => ({
	customerId: null,
	eventName: null,
	properties: [],
	timestamp: "",
});

/** The rows an event name starts with: its meter's aggregation property, counted once. */
export const propertyPrefill = (
	meters: readonly MeterSummary[],
	eventName: string | null,
): MetadataRow[] => {
	const meter = meters.find(
		(candidate) =>
			candidate.eventName === eventName &&
			candidate.aggregationProperty !== null,
	);
	const property = meter?.aggregationProperty ?? null;
	return property === null ? [] : [{ id: "0", key: property, value: "1" }];
};

/** Rows as comparable text: blank rows and ids are not part of it. */
const rowsTrace = (rows: readonly MetadataRow[]): string =>
	JSON.stringify(
		rows.flatMap((row) => {
			const key = row.key.trim();
			const value = row.value.trim();
			return key === "" && value === "" ? [] : [[key, value]];
		}),
	);

/** Rows still showing the previous name's prefill follow the new name; edited rows stay. */
export const withEventName = (
	values: UsageEventFormValues,
	eventName: string | null,
	meters: readonly MeterSummary[],
): UsageEventFormValues => ({
	...values,
	eventName,
	properties:
		rowsTrace(values.properties) ===
		rowsTrace(propertyPrefill(meters, values.eventName))
			? propertyPrefill(meters, eventName)
			: values.properties,
});

export const usageEventDirty = (values: UsageEventFormValues): boolean =>
	values.customerId !== null ||
	values.eventName !== null ||
	values.timestamp.trim() !== "" ||
	rowsTrace(values.properties) !== "[]";

/**
 * Properties go through a `Map`: a `__proto__` key assigned to a literal sets
 * its prototype instead of a property.
 */
export const validateUsageEventCreate = (
	values: UsageEventFormValues,
	idempotencyKey: string,
): UsageEventCreateVerdict => {
	const errors: UsageEventFormErrors = {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
	if (values.eventName === null) errors.eventName = EVENT_NAME_REQUIRED;
	const entries = new Map<string, string | number>();
	const rowErrors: Record<string, string> = {};
	for (const row of values.properties) {
		const key = row.key.trim();
		const text = row.value.trim();
		if (key === "" && text === "") continue;
		if (key === "") rowErrors[row.id] = KEY_REQUIRED;
		else if (text === "") rowErrors[row.id] = VALUE_REQUIRED;
		else if (entries.has(key)) {
			rowErrors[row.id] =
				`The key "${key}" is already set above. Rename it, or remove this row.`;
		} else entries.set(key, propertyValue(text));
	}
	if (Object.keys(rowErrors).length > 0) errors.properties = rowErrors;
	const timestamp = values.timestamp.trim();
	const ms = timestamp === "" ? null : localDateTimeMs(timestamp);
	if (timestamp !== "" && ms === null) errors.timestamp = TIMESTAMP;
	if (
		values.customerId === null ||
		values.eventName === null ||
		Object.keys(errors).length > 0
	) {
		return { state: "invalid", errors };
	}
	const input: UsageEventCreateInput = {
		customerId: values.customerId,
		eventName: values.eventName,
		properties: Object.fromEntries(entries),
		idempotencyKey,
	};
	if (ms !== null) input.timestamp = new Date(ms).toISOString();
	return { state: "ready", input };
};
