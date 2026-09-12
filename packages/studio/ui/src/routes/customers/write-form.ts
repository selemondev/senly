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
 * only give two vocabularies a chance to disagree. `metadata` is absent on
 * purpose — the detail page renders it read-only, and a JSON editor is its
 * own screen; an update from here never touches it.
 */
export type CustomerFormValues = {
	first_name: string;
	last_name: string;
	email: string;
	phone_number: string;
	external_id: string;
};

export const EMPTY_CUSTOMER_FORM: CustomerFormValues = {
	first_name: "",
	last_name: "",
	email: "",
	phone_number: "",
	external_id: "",
};

/** A customer as the form holds it: every absent value is an empty box. */
export const customerFormValues = (
	customer: CustomerSummary,
): CustomerFormValues => ({
	first_name: customer.firstName ?? "",
	last_name: customer.lastName ?? "",
	email: customer.email ?? "",
	phone_number: customer.phoneNumber ?? "",
	external_id: customer.externalId ?? "",
});

/**
 * The edit form as a single value: the boxes the reader is typing into, and
 * the values they were shown when the form opened.
 *
 * `shown` is the baseline an update diffs against, and it is deliberately not
 * the live row. The dialog stays mounted across refetches, so the row can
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
	customer: CustomerSummary,
): CustomerEditForm => {
	const shown = customerFormValues(customer);
	return { shown, values: shown };
};

/** Typing moves the boxes and never the baseline they are measured against. */
export const editCustomerField = (
	form: CustomerEditForm,
	field: keyof CustomerFormValues,
	value: string,
): CustomerEditForm => ({
	shown: form.shown,
	values: { ...form.values, [field]: value },
});

export type CustomerFormErrors = Partial<
	Record<keyof CustomerFormValues, string>
>;

export type CustomerCreateVerdict =
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerCreateInput };

export type CustomerUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerUpdateInput };

const blankToUndefined = (value: string): string | undefined => {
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

/**
 * The form validates against the lane's own create schema, which is derived
 * from the SDK's `customerCreateSchema`. That is the point: if the form kept
 * its own rules they would drift, the callable would reject what the form
 * accepted, and the reader would get a failed write for a typo the dialog
 * could have caught.
 */
export const validateCustomerCreate = (
	values: CustomerFormValues,
): CustomerCreateVerdict => {
	const parsed = customerCreateInputSchema.safeParse({
		first_name: values.first_name.trim(),
		email: values.email.trim(),
		last_name: blankToUndefined(values.last_name),
		phone_number: blankToUndefined(values.phone_number),
		external_id: blankToUndefined(values.external_id),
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

/**
 * What the reader actually changed, in the SDK's vocabulary.
 *
 * Unchanged fields are omitted because `customerUpdateSchema` refuses a body
 * with nothing in it, and because sending everything would rewrite fields the
 * reader never touched — an update is a patch, not a replacement.
 */
export const customerUpdatePatch = (
	form: CustomerEditForm,
): CustomerUpdateVerdict => {
	const { shown: before, values } = form;
	const errors: CustomerFormErrors = {};
	const patch: Record<string, string | null> = {};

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

	if (Object.keys(errors).length > 0) return { state: "invalid", errors };
	if (Object.keys(patch).length === 0) return { state: "unchanged" };

	const parsed = customerUpdateInputSchema.safeParse(patch);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: fieldErrors(parsed.error.issues) };
};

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
