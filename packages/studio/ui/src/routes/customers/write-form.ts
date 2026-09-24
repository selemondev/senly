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
 * The whole of the customer form, and the whole of what is testable about it.
 *
 * Field names are the SDK's, not the lane's read shape: what the form builds
 * is the body a callable receives, and renaming it on the way through would
 * only give two vocabularies a chance to disagree.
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
 * Metadata as the form holds it: an ordered list of boxes rather than a map.
 *
 * A map cannot be typed into. Half-finished input — a value with no key yet,
 * two rows briefly sharing a key — is a state the reader passes through on
 * the way to a valid bag, so the form keeps rows and assembles the map only
 * when it is about to send one.
 *
 * `id` exists so a React key and a per-row error survive a removal. Keyed by
 * array position, deleting the first row would slide every later row's error
 * onto its neighbour.
 */
export type MetadataRow = { id: string; key: string; value: string };

/** Every box the reader types a single line of text into. */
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
 * The next row id, derived from the rows themselves rather than drawn from
 * `crypto.randomUUID()`: this module is pure, and a form that produced a
 * different value on every call could not be asserted against, diffed, or
 * rendered server-side and hydrated without a key mismatch.
 */
const nextRowId = (rows: readonly MetadataRow[]): string => {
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
 * The inverse of {@link metadataValue}: a stored value as text that reads
 * back as that same value.
 *
 * A string is shown raw where it can be, because quoting every string would
 * turn the common case into noise. It cannot be where the raw text means
 * something else on the way back: `"123"` is a string in the column but a
 * number once reparsed, and edge whitespace is trimmed off before the parse.
 * Those are shown quoted, which is also the honest rendering — the quotes are
 * what distinguish the string `123` from the number.
 *
 * A value with a line break in it is quoted for the same reason: the row is
 * a single-line `<input>`, which strips line breaks out of the text it is
 * shown, so a raw two-line value would read as one line and the reader's
 * first keystroke in the box would save it that way.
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
 * The detail route's metadata, which the lane types `unknown` because the
 * column is `jsonb` and nothing on the read path narrows it.
 *
 * Anything that is not a plain object is no bag at all: the form shows an
 * empty section rather than inventing rows for an array's indices or for the
 * characters of a string. Key order is the stored order, so the section reads
 * the way the writer wrote it.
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
 *
 * `metadata` is optional on the argument because the grid's row shape
 * (`CustomerSummary`) carries none — only the detail read does. Opening the
 * edit sheet from a list row therefore shows an empty metadata section, and
 * saving from it sends no metadata at all, which is the only honest thing to
 * do: see {@link customerUpdatePatch}.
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
 * The edit form as a single value: the boxes the reader is typing into, and
 * the values they were shown when the form opened.
 *
 * `shown` is the baseline an update diffs against, and it is deliberately not
 * the live row. The sheet stays mounted across refetches, so the row can
 * change underneath it — a focus refetch, another tab, this app's own write
 * traffic. Diffing against a fresh row would read every externally changed
 * field as a local edit and send a reversion for it, though the reader only
 * touched one box. Diffing against what was on screen sends exactly the
 * fields the reader typed, and there is no second source for the two sides of
 * the comparison to disagree about.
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
 * Rows collapsed into the bag the callable takes.
 *
 * An entirely empty row is not an error: pressing "Add" is how the reader
 * gets a box to type into, and a form that complained about the box it just
 * handed out would be unusable. A value with no key cannot be sent at all,
 * and a repeated key would quietly discard one of the two values the reader
 * entered, so both are named on the row that causes them — the later one, in
 * the duplicate case, since the first is the one that already works.
 *
 * `seeded` is the key text each row was opened with, by row id. A row whose
 * key box still holds that text holds storage's key and not the reader's, so
 * it is taken verbatim and cannot be a mistake to report: the column is
 * `z.record(z.string(), …)`, where `""` and `" tier "` are keys a writer may
 * legitimately have stored. Calling them errors would block every save from
 * the edit sheet on a row nobody touched, and deleting the offending row
 * would then make both bags agree — leaving the entry in the column while
 * the sheet says a removed key is removed. A key the reader has typed in is
 * theirs, and is trimmed and required as before.
 *
 * Assembled through a `Map`, not an object literal: a key of `__proto__`
 * assigned to a literal sets its prototype instead of a property, and
 * `Object.fromEntries` defines an own property for every key.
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
 * The metadata half of an update patch, shared by every edit sheet whose
 * adapter assigns the column rather than merging into it: a partial bag is a
 * deletion of everything it omits, so the bag is sent whole or not at all.
 *
 * `seeded` is the key text the sheet opened each row with, so a row the
 * reader never typed in keeps the key the column gave it rather than being
 * judged against rules that only apply to a key someone typed. Both sides of
 * the comparison get the same exemption: an untouched entry stays out of the
 * diff, and removing its row still rewrites the whole bag without it.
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
 * The form validates against the lane's own create schema, which is derived
 * from the SDK's `customerCreateSchema`. That is the point: if the form kept
 * its own rules they would drift, the callable would reject what the form
 * accepted, and the reader would get a failed write for a typo the dialog
 * could have caught. The assembled metadata bag goes through the same parse,
 * so its rules are `metadataSchema`'s and not this module's.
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
 * What the reader actually changed, in the SDK's vocabulary.
 *
 * Unchanged fields are omitted because `customerUpdateSchema` refuses a body
 * with nothing in it, and because sending everything would rewrite fields the
 * reader never touched — an update is a patch, not a replacement.
 *
 * Metadata is the exception, and the reason this function cannot be casual
 * about it: the adapter assigns the column (`patch.metadata = data.metadata`)
 * rather than merging into it, so a partial bag is a deletion of everything
 * it omits. Metadata is therefore sent whole or not at all — whole when the
 * assembled bag differs from the one the reader was shown, and not at all
 * when it does not, so an edit to a phone number cannot rewrite a bag the
 * sheet was never told about.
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
