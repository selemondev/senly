import * as z from "zod";

import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerCreateInput,
	CustomerSummary,
	CustomerUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { parseWriteJson } from "../../../../src/lanes/write-json";
import { DomainLaneError } from "../../lib/domain-client";

export type EditableCustomer = CustomerSummary & {
	metadata?: unknown;
	timeZone?: string | null;
};

export type CustomerFormValues = {
	first_name: string;
	last_name: string;
	email: string;
	phone_number: string;
	external_id: string;
	time_zone: string;
	metadata: MetadataRow[];
};

export type MetadataRow = { id: string; key: string; value: string };

export type CustomerTextField = Exclude<keyof CustomerFormValues, "metadata">;

export const EMPTY_CUSTOMER_FORM: CustomerFormValues = {
	first_name: "",
	last_name: "",
	email: "",
	phone_number: "",
	external_id: "",
	time_zone: "",
	metadata: [],
};

export const nextRowId = (rows: readonly { id: string }[]): string => {
	let highest = -1;
	for (const row of rows) {
		const seen = Number.parseInt(row.id, 10);
		if (Number.isFinite(seen) && seen > highest) highest = seen;
	}
	return String(highest + 1);
};

const metadataValueSchema = z.json();
const metadataBagSchema = z.record(z.string(), metadataValueSchema.optional());

export type MetadataValue = z.infer<typeof metadataValueSchema>;
export type MetadataMap = Record<string, MetadataValue>;

type ParsedMetadata = { value: MetadataValue; error?: string };

const metadataValue = (text: string): ParsedMetadata => {
	const parsed = parseWriteJson(text);
	if (!parsed.ok)
		return parsed.reason === "syntax"
			? { value: text }
			: { value: text, error: parsed.message };
	const checked = metadataValueSchema.safeParse(parsed.value);
	return { value: checked.success ? checked.data : text };
};

const metadataText = (value: MetadataValue | undefined): string => {
	const parsed = z.string().safeParse(value);
	if (!parsed.success) return JSON.stringify(value) ?? "";
	const text = parsed.data;
	const raw = metadataValue(text);
	const survivesRaw =
		text.trim() === text &&
		!/[\n\r]/u.test(text) &&
		raw.value === text &&
		!raw.error;
	return survivesRaw ? text : JSON.stringify(text);
};

export const metadataRows = (value: unknown): MetadataRow[] => {
	const record = metadataBagSchema.safeParse(value);
	if (!record.success) return [];
	return Object.entries(record.data).map(([key, entry], index) => ({
		id: String(index),
		key,
		value: metadataText(entry),
	}));
};

export const addMetadataRow = (rows: MetadataRow[]): MetadataRow[] => [
	...rows,
	{ id: nextRowId(rows), key: "", value: "" },
];

export const editMetadataRow = (
	rows: MetadataRow[],
	id: string,
	patch: { key?: string; value?: string },
): MetadataRow[] =>
	rows.map((row) => (row.id === id ? { ...row, ...patch } : row));

export const removeMetadataRow = (
	rows: MetadataRow[],
	id: string,
): MetadataRow[] => rows.filter((row) => row.id !== id);

export const withoutRowError = (
	rows: Readonly<Record<string, string>> | undefined,
	id: string,
): Record<string, string> | undefined =>
	rows === undefined
		? undefined
		: Object.fromEntries(Object.entries(rows).filter(([row]) => row !== id));

export const withoutMetadataRowError = <
	TErrors extends { metadataRows?: Record<string, string> },
>(
	errors: TErrors,
	id: string,
): TErrors => ({
	...errors,
	metadataRows: withoutRowError(
		withoutRowError(errors.metadataRows, id),
		`${id}.value`,
	),
});

export const customerFormValues = (
	customer: EditableCustomer,
): CustomerFormValues => ({
	first_name: customer.firstName ?? "",
	last_name: customer.lastName ?? "",
	email: customer.email ?? "",
	phone_number: customer.phoneNumber ?? "",
	external_id: customer.externalId ?? "",
	time_zone: customer.timeZone ?? "",
	metadata: metadataRows(customer.metadata),
});

export type CustomerEditForm = {
	shown: CustomerFormValues;
	values: CustomerFormValues;
};

export const customerEditForm = (
	customer: EditableCustomer,
): CustomerEditForm => {
	const shown = customerFormValues(customer);
	return { shown, values: shown };
};

export const editCustomerField = (
	form: CustomerEditForm,
	field: CustomerTextField,
	value: string,
): CustomerEditForm => ({
	shown: form.shown,
	values: { ...form.values, [field]: value },
});

export type CustomerFormErrors = {
	first_name?: string;
	last_name?: string;
	email?: string;
	phone_number?: string;
	external_id?: string;
	time_zone?: string;
	metadata?: string;
	metadataRows?: Record<string, string>;
};

export type CustomerCreateVerdict =
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerCreateInput };

export type CustomerUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerUpdateInput };

export const blankToUndefined = (value: string): string | undefined => {
	const text = value.trim();
	return text === "" ? undefined : text;
};

const customerFormFieldSchema = z.enum([
	"first_name",
	"last_name",
	"email",
	"phone_number",
	"external_id",
	"time_zone",
	"metadata",
]);

const fieldErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
): CustomerFormErrors => {
	const errors: CustomerFormErrors = {};
	for (const issue of issues) {
		const field = customerFormFieldSchema.safeParse(issue.path[0]);
		if (!field.success) continue;
		const name = field.data;
		if (name === "first_name" || name === "last_name") {
			const label = name === "first_name" ? "first name" : "last name";
			errors[name] ??=
				issue.message === "First name is required"
					? "Enter a first name."
					: `Use 50 characters or fewer for the ${label}.`;
		} else {
			errors[name] ??= issue.message;
		}
	}
	return errors;
};

type MetadataDraft = { map: MetadataMap; rows: Record<string, string> };

export const assembleMetadata = (
	rows: readonly MetadataRow[],
	seeded: Record<string, string>,
): MetadataDraft => {
	const entries = new Map<string, MetadataValue>();
	const rowErrors: Record<string, string> = {};
	for (const row of rows) {
		const text = row.value.trim();
		if (row.key.trim() === "" && text === "") continue;
		const stored = seeded[row.id] === row.key;
		const key = stored ? row.key : row.key.trim();
		if (!stored && key === "") {
			rowErrors[row.id] = "Give this value a key, or clear it.";
			continue;
		}
		if (key === "__proto__") {
			rowErrors[row.id] =
				"Choose a different metadata key. This one is reserved.";
			continue;
		}
		if (entries.has(key)) {
			rowErrors[row.id] =
				`The key "${key}" is already set above. Rename it, or remove this row.`;
			continue;
		}
		const parsed = metadataValue(text);
		if (parsed.error) {
			rowErrors[`${row.id}.value`] = parsed.error;
			continue;
		}
		entries.set(key, parsed.value);
	}
	return { map: Object.fromEntries(entries), rows: rowErrors };
};

export const NO_SEEDED_KEYS: Record<string, string> = {};

const isMetadataRecord = (
	value: MetadataValue | undefined,
): value is Record<string, MetadataValue> =>
	Object.prototype.toString.call(value) === "[object Object]";

const canonicalJson = (value: MetadataValue | undefined): string => {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (!isMetadataRecord(value)) {
		return JSON.stringify(value) ?? "null";
	}
	return `{${Object.entries(value)
		.filter(([, entry]) => entry !== undefined)
		.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
		.sort()
		.join(",")}}`;
};

export type MetadataPatch =
	| { state: "invalid"; rows: Record<string, string> }
	| { state: "unchanged" }
	| { state: "changed"; map: MetadataMap };

export const metadataPatch = (
	shownRows: readonly MetadataRow[],
	rows: readonly MetadataRow[],
): MetadataPatch => {
	const seeded: Record<string, string> = Object.fromEntries(
		shownRows.map((row): [string, string] => [row.id, row.key]),
	);
	const metadata = assembleMetadata(rows, seeded);
	if (Object.keys(metadata.rows).length > 0) {
		return { state: "invalid", rows: metadata.rows };
	}
	return canonicalJson(metadata.map) ===
		canonicalJson(assembleMetadata(shownRows, seeded).map)
		? { state: "unchanged" }
		: { state: "changed", map: metadata.map };
};

export const validateCustomerCreate = (
	values: CustomerFormValues,
): CustomerCreateVerdict => {
	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	const parsed = customerCreateInputSchema.safeParse({
		first_name: values.first_name.trim(),
		email: values.email.trim(),
		last_name: blankToUndefined(values.last_name),
		phone_number: blankToUndefined(values.phone_number),
		external_id: blankToUndefined(values.external_id),
		time_zone: blankToUndefined(values.time_zone),
		metadata: Object.keys(metadata.map).length === 0 ? undefined : metadata.map,
	});
	const errors: CustomerFormErrors = parsed.success
		? {}
		: fieldErrors(parsed.error.issues);
	if (!values.email.trim()) errors.email = "Enter an email address.";
	if (Object.keys(metadata.rows).length > 0)
		errors.metadataRows = metadata.rows;
	return parsed.success && errors.metadataRows === undefined
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors };
};

const NOT_CLEARABLE = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
] as const;

const TEXT_FIELDS = [...NOT_CLEARABLE, "external_id", "time_zone"] as const;

type CustomerUpdateDraft = {
	first_name?: string;
	last_name?: string;
	email?: string;
	phone_number?: string;
	external_id?: string | null;
	time_zone?: string | null;
	metadata?: MetadataMap;
};

export const customerUpdatePatch = (
	form: CustomerEditForm,
): CustomerUpdateVerdict => {
	const { shown: before, values } = form;
	const errors: CustomerFormErrors = {};
	const patch: CustomerUpdateDraft = {};

	for (const field of NOT_CLEARABLE) {
		const next = values[field].trim();
		if (next === before[field].trim()) continue;
		if (next === "") {
			errors[field] =
				"You can change this value, but you can’t leave it blank.";
			continue;
		}
		patch[field] = next;
	}

	const externalId = values.external_id.trim();
	if (externalId !== before.external_id.trim()) {
		patch.external_id = externalId === "" ? null : externalId;
	}

	const timeZone = values.time_zone.trim();
	if (timeZone !== before.time_zone.trim()) {
		patch.time_zone = timeZone === "" ? null : timeZone;
	}

	const metadata = metadataPatch(before.metadata, values.metadata);
	if (metadata.state === "invalid") errors.metadataRows = metadata.rows;
	else if (metadata.state === "changed") patch.metadata = metadata.map;

	const parsed =
		Object.keys(patch).length > 0
			? customerUpdateInputSchema.safeParse(patch)
			: null;
	if (parsed !== null && !parsed.success) {
		return {
			state: "invalid",
			errors: { ...fieldErrors(parsed.error.issues), ...errors },
		};
	}
	if (Object.keys(errors).length > 0) return { state: "invalid", errors };
	return parsed === null
		? { state: "unchanged" }
		: { state: "ready", input: parsed.data };
};

const TIME_ZONES: readonly string[] = [
	...new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]),
];

export const timeZoneOptions = (current: string): readonly string[] =>
	current === "" || TIME_ZONES.includes(current)
		? TIME_ZONES
		: [current, ...TIME_ZONES];

export const timeZoneRefusal = (error: Error | null): string | undefined =>
	error instanceof DomainLaneError && error.code === "invalid_time_zone"
		? error.message
		: undefined;

export const metadataTrace = (rows: readonly MetadataRow[]): string =>
	JSON.stringify(
		rows.flatMap((row) => {
			const key = row.key.trim();
			const value = row.value.trim();
			return key === "" && value === "" ? [] : [[key, value]];
		}),
	);

export const createFormDirty = (values: CustomerFormValues): boolean =>
	TEXT_FIELDS.some((field) => values[field].trim() !== "") ||
	values.metadata.some(
		(row) => row.key.trim() !== "" || row.value.trim() !== "",
	);

export const editFormDirty = (form: CustomerEditForm): boolean =>
	TEXT_FIELDS.some(
		(field) => form.values[field].trim() !== form.shown[field].trim(),
	) ||
	metadataTrace(form.values.metadata) !== metadataTrace(form.shown.metadata);

export const deleteConfirmationTarget = (customer: CustomerSummary): string =>
	customer.email === null || customer.email === ""
		? customer.id
		: customer.email;

export const confirmationMatches = (typed: string, target: string): boolean =>
	typed.trim().toLocaleLowerCase() === target.trim().toLocaleLowerCase();
