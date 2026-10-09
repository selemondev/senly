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
	/** Value-box errors, keyed like `properties`. */
	propertyValues?: Record<string, string>;
	/** The meter counts a property no row names. */
	countedProperty?: string;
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
const WHOLE_NUMBER = "Enter a whole number, 0 or more";
/** The SDK meters only a non-negative whole number; anything else breaks the customer's usage read. */
const WHOLE = /^\d+$/u;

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

/** Whether the reader changed anything since `start`, the blank form unless the sheet opened prefilled. */
export const usageEventDirty = (
	values: UsageEventFormValues,
	start: UsageEventFormValues = emptyUsageEventForm(),
): boolean =>
	values.customerId !== start.customerId ||
	values.eventName !== start.eventName ||
	values.timestamp.trim() !== start.timestamp.trim() ||
	rowsTrace(values.properties) !== rowsTrace(start.properties);

/**
 * The SDK rejects anything but a whole number 0 or more on a property a meter counts.
 * Properties go through a `Map`, since a `__proto__` key on a literal sets the prototype.
 */
export const validateUsageEventCreate = (
	values: UsageEventFormValues,
	idempotencyKey: string,
	meters: readonly MeterSummary[],
): UsageEventCreateVerdict => {
	const errors: UsageEventFormErrors = {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
	if (values.eventName === null) errors.eventName = EVENT_NAME_REQUIRED;
	const counted = new Set(
		meters.flatMap((meter) =>
			meter.eventName === values.eventName && meter.aggregationProperty !== null
				? [meter.aggregationProperty]
				: [],
		),
	);
	const keys = new Set<string>();
	const entries = new Map<string, string | number>();
	const rowErrors: Record<string, string> = {};
	const valueErrors: Record<string, string> = {};
	for (const row of values.properties) {
		const key = row.key.trim();
		const text = row.value.trim();
		if (key === "" && text === "") continue;
		if (key === "") rowErrors[row.id] = KEY_REQUIRED;
		else if (text === "") rowErrors[row.id] = VALUE_REQUIRED;
		else if (keys.has(key)) {
			rowErrors[row.id] =
				`The key "${key}" is already set above. Rename it, or remove this row.`;
		} else if (counted.has(key) && !WHOLE.test(text)) {
			valueErrors[row.id] = WHOLE_NUMBER;
		} else entries.set(key, propertyValue(text));
		if (key !== "") keys.add(key);
	}
	const missing = [...counted].find((property) => !keys.has(property));
	if (missing !== undefined) {
		errors.countedProperty = `Add a ${missing} value — this meter counts it`;
	}
	if (Object.keys(rowErrors).length > 0) errors.properties = rowErrors;
	if (Object.keys(valueErrors).length > 0) errors.propertyValues = valueErrors;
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
