import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerCreateInput,
	CustomerSummary,
	CustomerUpdateInput,
} from "../../../../src/lanes/domain/contract";

/** Field names follow the SDK body the callable receives, not the lane's read shape. */
export type CustomerFormValues = {
	first_name: string;
	last_name: string;
	email: string;
	phone_number: string;
	external_id: string;
	metadata: MetadataRow[];
};

/** Ordered rows, not a map, so half-finished input like a keyless value or a repeated key stays typeable. */
export type MetadataRow = { id: string; key: string; value: string };

export type CustomerTextField = Exclude<keyof CustomerFormValues, "metadata">;

export const EMPTY_CUSTOMER_FORM: CustomerFormValues = {
	first_name: "",
	last_name: "",
	email: "",
	phone_number: "",
	external_id: "",
	metadata: [],
};

/** Derived from the rows, not `crypto.randomUUID()`, so the module stays pure and hydrates. */
export const nextRowId = (rows: readonly { id: string }[]): string => {
	let highest = -1;
	for (const row of rows) {
		const seen = Number.parseInt(row.id, 10);
		if (Number.isFinite(seen) && seen > highest) highest = seen;
	}
	return String(highest + 1);
};

/** Metadata is a JSON bag, so text that parses as JSON is that value; anything else is a string. */
const metadataValue = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

/** Quotes a string when reparsing would change it, such as `"123"`, edge spaces or a line break. */
const metadataText = (value: unknown): string => {
	if (typeof value !== "string") return JSON.stringify(value) ?? "";
	const survivesRaw =
		value.trim() === value &&
		!/[\n\r]/u.test(value) &&
		metadataValue(value) === value;
	return survivesRaw ? value : JSON.stringify(value);
};

/** Anything but a plain object yields no rows; key order is the stored order. */
export const metadataRows = (value: unknown): MetadataRow[] => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return [];
	}
	// Values stay JSON text, so saving an untouched customer never turns numbers into strings.
	return Object.entries(value).map(([key, entry], index) => ({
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

/** `metadata` is optional because list rows carry none, and such a sheet saves no metadata. */
export const customerFormValues = (
	customer: CustomerSummary & { metadata?: unknown },
): CustomerFormValues => ({
	first_name: customer.firstName ?? "",
	last_name: customer.lastName ?? "",
	email: customer.email ?? "",
	phone_number: customer.phoneNumber ?? "",
	external_id: customer.externalId ?? "",
	metadata: metadataRows(customer.metadata),
});

/** Updates diff against `shown`, not the live row, so a refetch under the sheet never becomes a revert. */
export type CustomerEditForm = {
	shown: CustomerFormValues;
	values: CustomerFormValues;
};

export const customerEditForm = (
	customer: CustomerSummary & { metadata?: unknown },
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
	/** The metadata bag as a whole, when the schema rejects the assembled map. */
	metadata?: string;
	/** Row id to message: a key the row is missing, or one it shares. */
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

/** First issue per field; issues with no matching box are dropped rather than mislabelled. */
const fieldErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
): CustomerFormErrors => {
	const errors: CustomerFormErrors = {};
	for (const issue of issues) {
		const field = issue.path[0];
		if (typeof field !== "string") continue;
		if (!(field in EMPTY_CUSTOMER_FORM)) continue;
		const key = field as keyof CustomerFormValues;
		errors[key] ??= issue.message;
	}
	return errors;
};

type MetadataMap = Record<string, unknown>;

/** Rows as a map, plus the rows that could not become one. */
type MetadataDraft = { map: MetadataMap; rows: Record<string, string> };

/**
 * A row whose key still matches its `seeded` text keeps the stored key untrimmed.
 * Built through a `Map`, since a `__proto__` key on a literal sets the prototype.
 */
export const assembleMetadata = (
	rows: readonly MetadataRow[],
	seeded: Record<string, string>,
): MetadataDraft => {
	const entries = new Map<string, unknown>();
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
		if (entries.has(key)) {
			rowErrors[row.id] =
				`The key "${key}" is already set above. Rename it, or remove this row.`;
			continue;
		}
		entries.set(key, metadataValue(text));
	}
	return { map: Object.fromEntries(entries), rows: rowErrors };
};

/** A create has no storage behind it: every key in it is the reader's own. */
export const NO_SEEDED_KEYS: Record<string, string> = {};

/** Sorts object keys, so a reordered bag compares equal and never provokes a write. */
const canonicalJson = (value: unknown): string => {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value) ?? "null";
	}
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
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

/** The adapter replaces the column rather than merging, so the bag is sent whole or not at all. */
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

/** Uses the lane's schema, derived from the SDK's, so the form cannot accept what the callable rejects. */
export const validateCustomerCreate = (
	values: CustomerFormValues,
): CustomerCreateVerdict => {
	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	if (Object.keys(metadata.rows).length > 0) {
		return { state: "invalid", errors: { metadataRows: metadata.rows } };
	}

	const parsed = customerCreateInputSchema.safeParse({
		first_name: values.first_name.trim(),
		email: values.email.trim(),
		last_name: blankToUndefined(values.last_name),
		phone_number: blankToUndefined(values.phone_number),
		external_id: blankToUndefined(values.external_id),
		metadata: Object.keys(metadata.map).length === 0 ? undefined : metadata.map,
	});
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: fieldErrors(parsed.error.issues) };
};

/** The SDK makes these optional, not nullable, so they cannot be cleared; `external_id` can. */
const NOT_CLEARABLE = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
] as const;

const TEXT_FIELDS = [...NOT_CLEARABLE, "external_id"] as const;

/** Sends only changed fields, since `customerUpdateSchema` rejects an empty body. */
export const customerUpdatePatch = (
	form: CustomerEditForm,
): CustomerUpdateVerdict => {
	const { shown: before, values } = form;
	const errors: CustomerFormErrors = {};
	const patch: Record<string, unknown> = {};

	for (const field of NOT_CLEARABLE) {
		const next = values[field].trim();
		if (next === before[field].trim()) continue;
		if (next === "") {
			errors[field] =
				"The API cannot clear this field. Give it a value, or leave it as it was.";
			continue;
		}
		patch[field] = next;
	}

	const externalId = values.external_id.trim();
	if (externalId !== before.external_id.trim()) {
		patch.external_id = externalId === "" ? null : externalId;
	}

	const metadata = metadataPatch(before.metadata, values.metadata);
	if (metadata.state === "invalid") errors.metadataRows = metadata.rows;
	else if (metadata.state === "changed") patch.metadata = metadata.map;

	if (Object.keys(errors).length > 0) return { state: "invalid", errors };
	if (Object.keys(patch).length === 0) return { state: "unchanged" };

	const parsed = customerUpdateInputSchema.safeParse(patch);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: fieldErrors(parsed.error.issues) };
};

/** Keeps row order, unlike the patch, because reordering rows is work worth confirming before discarding. */
export const metadataTrace = (rows: readonly MetadataRow[]): string =>
	JSON.stringify(
		rows.flatMap((row) => {
			const key = row.key.trim();
			const value = row.value.trim();
			return key === "" && value === "" ? [] : [[key, value]];
		}),
	);

/** Trimmed, so a stray space in a box tabbed through never prompts a discard dialog. */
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

/** The email is what a person recognises; the id is the fallback that always exists. */
export const deleteConfirmationTarget = (customer: CustomerSummary): string =>
	customer.email === null || customer.email === ""
		? customer.id
		: customer.email;

/** Trimmed and case-folded: emails are case-insensitive and the lane's id regex is `/i`. */
export const confirmationMatches = (typed: string, target: string): boolean =>
	typed.trim().toLocaleLowerCase() === target.trim().toLocaleLowerCase();
