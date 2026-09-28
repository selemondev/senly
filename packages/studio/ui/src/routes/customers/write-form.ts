import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerCreateInput,
	CustomerSummary,
	CustomerUpdateInput,
} from "../../../../src/lanes/domain/contract";

/**
 * Field names are the SDK's, not the lane's read shape: the form builds the
 * body a callable receives.
 */
export type CustomerFormValues = {
	first_name: string;
	last_name: string;
	email: string;
	phone_number: string;
	external_id: string;
	metadata: MetadataRow[];
};

/**
 * Metadata as ordered rows rather than a map, because half-finished input (a
 * value with no key yet, a briefly duplicated key) has to be typeable. `id`
 * keeps a React key and a per-row error on its row across a removal.
 */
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

/**
 * Derived from the rows rather than `crypto.randomUUID()`, so this module
 * stays pure and its output can be asserted against and hydrated.
 */
export const nextRowId = (rows: readonly { id: string }[]): string => {
	let highest = -1;
	for (const row of rows) {
		const seen = Number.parseInt(row.id, 10);
		if (Number.isFinite(seen) && seen > highest) highest = seen;
	}
	return String(highest + 1);
};

/**
 * The value a box holds. Text that is JSON is that JSON, because metadata is
 * a real JSON bag — `metadataSchema` is `z.record(z.string(),
 * jsonValueSchema)` — and anything else is the string it looks like.
 */
const metadataValue = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

/**
 * The inverse of {@link metadataValue}. A string shows raw unless reparsing
 * would change it (`"123"`, edge whitespace, or a line break the single-line
 * input would strip), in which case it is quoted.
 */
const metadataText = (value: unknown): string => {
	if (typeof value !== "string") return JSON.stringify(value) ?? "";
	const survivesRaw =
		value.trim() === value &&
		!/[\n\r]/u.test(value) &&
		metadataValue(value) === value;
	return survivesRaw ? value : JSON.stringify(value);
};

/**
 * The detail read's metadata (`unknown`, from a `jsonb` column) as rows.
 * Anything but a plain object yields no rows; key order is the stored order.
 */
export const metadataRows = (value: unknown): MetadataRow[] => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return [];
	}
	// A value may be a number, a boolean, null, an array or a nested object, so
	// a box holds JSON text and `metadataValue` reads it back: saving a customer
	// the reader only glanced at cannot retype their numbers as strings.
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

/**
 * A customer as the form holds it: every absent value is an empty box.
 * `metadata` is optional because list rows carry none; saving from such a
 * sheet sends no metadata (see {@link customerUpdatePatch}).
 */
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

/**
 * The edit form: the live boxes, plus `shown`, the values on screen when it
 * opened. Updates diff against `shown` rather than the live row, which can
 * change under a mounted sheet and would turn external edits into reversions.
 */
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

/** Typing moves the boxes and never the baseline they are measured against. */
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

/**
 * One message per field: zod reports every issue, the form shows the first on
 * each box, because the rest are consequences of it. Issues on a path the
 * form has no box for are dropped rather than shown against the wrong field —
 * they cannot happen while the form builds the body, and a mislabelled error
 * is worse than none.
 */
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
 * Rows collapsed into the bag the callable takes. An empty row is not an
 * error; a missing or repeated key is reported on the offending row. A row
 * whose key box still holds its `seeded` text keeps storage's key verbatim,
 * since `""` and `" tier "` are keys a writer may legitimately have stored.
 * Assembled through a `Map`: a `__proto__` key assigned to a literal sets its
 * prototype instead of a property.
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

/**
 * A JSON value as text that equal values always share: key order is not part
 * of an object's identity, so a reordered bag is not a changed bag and must
 * not provoke a write.
 */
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

/** What an edit sheet's metadata rows ask of the column. */
export type MetadataPatch =
	| { state: "invalid"; rows: Record<string, string> }
	| { state: "unchanged" }
	| { state: "changed"; map: MetadataMap };

/**
 * The metadata half of an update patch, for adapters that assign the column
 * rather than merge into it: a partial bag deletes everything it omits, so
 * the bag is sent whole or not at all. Rows still holding their `seeded` key
 * are exempt from the key rules on both sides of the comparison.
 */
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

/**
 * Validates against the lane's create schema, derived from the SDK's
 * `customerCreateSchema`, so the form cannot accept what the callable rejects.
 */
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

/**
 * Fields the callable cannot unset: `customerUpdateSchema` declares them
 * optional, not nullable. `external_id` is the one exception, because an
 * application really does need to detach a customer from an external system.
 */
const NOT_CLEARABLE = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
] as const;

/** Every single-line box, in the order the sheet shows them. */
const TEXT_FIELDS = [...NOT_CLEARABLE, "external_id"] as const;

/**
 * What the reader actually changed, in the SDK's vocabulary. Unchanged fields
 * are omitted: `customerUpdateSchema` refuses an empty body, and an update is
 * a patch. The adapter assigns the metadata column rather than merging, so the
 * bag is sent whole, and only when it differs from the one the reader saw.
 */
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

/**
 * Metadata as a comparable trace of what was typed: an untouched empty row
 * is not input, and whitespace around a key or a value is not a change.
 * Unlike the patch's map this keeps row order, because a reader who shuffled
 * their rows did do something and should be asked before it is thrown away.
 */
export const metadataTrace = (rows: readonly MetadataRow[]): string =>
	JSON.stringify(
		rows.flatMap((row) => {
			const key = row.key.trim();
			const value = row.value.trim();
			return key === "" && value === "" ? [] : [[key, value]];
		}),
	);

/**
 * Whether closing the sheet would throw work away.
 *
 * Trimmed on both sides, so a stray space in a box the reader tabbed through
 * does not earn them a confirmation dialog. Row errors are irrelevant here:
 * half-finished input is exactly the input worth protecting.
 */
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

/**
 * What the delete dialog makes the reader type. The email is the handle a
 * person recognises; the id is the handle that always exists.
 */
export const deleteConfirmationTarget = (customer: CustomerSummary): string =>
	customer.email === null || customer.email === ""
		? customer.id
		: customer.email;

/**
 * Trimmed and case-folded on both sides: the point is a deliberate
 * transcription, not a spelling test. An email is case-insensitive anyway,
 * and the lane's own id regex is `/i`.
 */
export const confirmationMatches = (typed: string, target: string): boolean =>
	typed.trim().toLocaleLowerCase() === target.trim().toLocaleLowerCase();
