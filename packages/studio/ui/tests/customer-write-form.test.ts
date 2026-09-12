import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	addMetadataRow,
	confirmationMatches,
	createFormDirty,
	customerEditForm,
	customerFormValues,
	customerUpdatePatch,
	deleteConfirmationTarget,
	editCustomerField,
	editFormDirty,
	editMetadataRow,
	EMPTY_CUSTOMER_FORM,
	metadataRows,
	removeMetadataRow,
	validateCustomerCreate,
} from "../src/routes/customers/write-form";
import type {
	CustomerEditForm,
	CustomerTextField,
	MetadataRow,
} from "../src/routes/customers/write-form";

const EMAIL = "ruth.tumbo37@mailbox.test";

const CUSTOMER: CustomerSummary = {
	id: "cus_40010000-000d-4000-8000-0000000f424d",
	email: EMAIL,
	phoneNumber: "+254715343819",
	firstName: "Ruth",
	lastName: "Tumbo",
	externalId: "crm-4417",
	createdAt: "2026-09-01T09:00:00.000Z",
};

/**
 * The detail read's customer: the only shape that carries metadata, and the
 * one the edit sheet is opened with.
 */
const DETAILED = {
	...CUSTOMER,
	metadata: { tier: "gold", visits: 3, vip: true },
};

describe("validateCustomerCreate", () => {
	it("names the fields the api requires instead of sending a blank customer", () => {
		const verdict = validateCustomerCreate(EMPTY_CUSTOMER_FORM);
		expect(verdict.state).toBe("invalid");
		expect(verdict).toMatchObject({
			errors: { first_name: expect.any(String), email: expect.any(String) },
		});
	});

	it("trims, and omits the optional fields the reader left empty", () => {
		expect(
			validateCustomerCreate({
				...EMPTY_CUSTOMER_FORM,
				first_name: "  Ruth ",
				email: " ruth@mailbox.test ",
			}),
		).toEqual({
			state: "ready",
			input: { first_name: "Ruth", email: "ruth@mailbox.test" },
		});
	});

	it("rejects a malformed email here rather than letting the callable do it", () => {
		// The form's idea of valid IS the SDK's: the schema it parses against
		// is derived from `customerCreateSchema`, so a value the form accepts
		// is a value the callable accepts.
		expect(
			validateCustomerCreate({
				...EMPTY_CUSTOMER_FORM,
				first_name: "Ruth",
				email: "ruth@",
			}),
		).toMatchObject({
			state: "invalid",
			errors: { email: expect.any(String) },
		});
	});
});

/** The form as it stands after the reader opens it and types in one box. */
const typed = (field: CustomerTextField, value: string): CustomerEditForm =>
	editCustomerField(customerEditForm(CUSTOMER), field, value);

describe("customerUpdatePatch", () => {
	it("has nothing to send when nothing was touched", () => {
		expect(customerUpdatePatch(customerEditForm(CUSTOMER))).toEqual({
			state: "unchanged",
		});
	});

	it("sends only the fields that changed", () => {
		expect(customerUpdatePatch(typed("last_name", "Tumbo-Odhiambo"))).toEqual({
			state: "ready",
			input: { last_name: "Tumbo-Odhiambo" },
		});
	});

	it("unsets external_id with null, the one field the api can clear", () => {
		expect(customerUpdatePatch(typed("external_id", "  "))).toEqual({
			state: "ready",
			input: { external_id: null },
		});
	});

	it("refuses to blank a field the api cannot unset", () => {
		// `customerUpdateSchema` declares email optional, not nullable — an
		// empty string would be rejected by the callable, and dropping it
		// silently would tell the reader a clear succeeded when it never ran.
		expect(customerUpdatePatch(typed("email", ""))).toMatchObject({
			state: "invalid",
			errors: { email: expect.any(String) },
		});
	});

	it("measures the patch against what the reader was shown, not the live row", () => {
		// The dialog stays mounted across refetches, so the row can change
		// underneath it. Typing moves the boxes and leaves the opening snapshot
		// alone, so an external write to last_name cannot come back as a
		// reversion attached to an edit of the email.
		const form = typed("email", "ruth.tumbo@work.test");
		expect(form.shown).toEqual(customerFormValues(CUSTOMER));
		expect(customerUpdatePatch(form)).toEqual({
			state: "ready",
			input: { email: "ruth.tumbo@work.test" },
		});
	});
});

describe("the delete confirmation", () => {
	it("asks for the email, and falls back to the id when there is none", () => {
		expect(deleteConfirmationTarget(CUSTOMER)).toBe(EMAIL);
		expect(deleteConfirmationTarget({ ...CUSTOMER, email: null })).toBe(
			CUSTOMER.id,
		);
	});

	it("accepts a trimmed, case-folded transcription and nothing near it", () => {
		expect(confirmationMatches("  Ruth.Tumbo37@Mailbox.test ", EMAIL)).toBe(
			true,
		);
		expect(confirmationMatches("ruth.tumbo3@mailbox.test", EMAIL)).toBe(false);
		expect(confirmationMatches("", EMAIL)).toBe(false);
	});
});

/** A create with the required boxes filled, and the metadata under test. */
const created = (metadata: MetadataRow[]) =>
	validateCustomerCreate({
		...EMPTY_CUSTOMER_FORM,
		first_name: "Ruth",
		email: "ruth@mailbox.test",
		metadata,
	});

/** The same sheet, with the metadata section as the reader left it. */
const withMetadata = (
	form: CustomerEditForm,
	rows: MetadataRow[],
): CustomerEditForm => ({
	shown: form.shown,
	values: { ...form.values, metadata: rows },
});

/** The edit sheet as opened on the detail read, with its rows replaced. */
const withRows = (rows: MetadataRow[]): CustomerEditForm =>
	withMetadata(customerEditForm(DETAILED), rows);

const OPENED_ROWS = customerEditForm(DETAILED).values.metadata;

/**
 * A customer whose column holds a key the form has no way to type: `""` is a
 * key `metadataSchema` accepts and jsonb stores.
 */
const UNLABELLED = {
	...CUSTOMER,
	metadata: { "": "unlabelled", tier: "gold" },
};

const UNLABELLED_ROWS = customerEditForm(UNLABELLED).values.metadata;

describe("metadata rows", () => {
	it("reads a bag into one row per entry, in stored order", () => {
		expect(metadataRows(DETAILED.metadata)).toEqual([
			{ id: "0", key: "tier", value: "gold" },
			{ id: "1", key: "visits", value: "3" },
			{ id: "2", key: "vip", value: "true" },
		]);
	});

	it("shows a value that is not a string as json, and reads that json back", () => {
		// Metadata is a real JSON bag, so a nested object, an array and null are
		// all legal values. Rendering them as JSON text is what lets the reader
		// save a customer they only glanced at without retyping their types.
		const rows = metadataRows({
			plan: { seats: 4 },
			tags: ["ussd"],
			ref: null,
		});
		expect(rows.map((row) => row.value)).toEqual([
			'{"seats":4}',
			'["ussd"]',
			"null",
		]);
		expect(created(rows)).toEqual({
			state: "ready",
			input: {
				first_name: "Ruth",
				email: "ruth@mailbox.test",
				metadata: { plan: { seats: 4 }, tags: ["ussd"], ref: null },
			},
		});
	});

	it("quotes a string the raw text would not read back as", () => {
		// A column holding the string "123" must not come back as the number
		// 123, and a value with edge whitespace must not come back trimmed:
		// both would rewrite a bag the reader never touched.
		const stored = { ref: "123", note: " hi ", tier: "gold", flag: "true" };
		const rows = metadataRows(stored);
		expect(rows.map((row) => row.value)).toEqual([
			'"123"',
			'" hi "',
			"gold",
			'"true"',
		]);
		expect(created(rows)).toMatchObject({
			state: "ready",
			input: { metadata: stored },
		});
	});

	it("quotes a value that is not one line, since the box holds one line", () => {
		// The row is a single-line input, which strips line breaks out of the
		// text it is given: shown raw, a two-line value would read as one line
		// and the reader's first keystroke in the box would save it that way.
		const stored = { note: "a\nb", wrapped: "a\r\nb" };
		const rows = metadataRows(stored);
		expect(rows.map((row) => row.value)).toEqual(['"a\\nb"', '"a\\r\\nb"']);
		expect(created(rows)).toMatchObject({
			state: "ready",
			input: { metadata: stored },
		});
		expect(
			customerUpdatePatch(customerEditForm({ ...CUSTOMER, metadata: stored })),
		).toEqual({ state: "unchanged" });
	});

	it("shows no rows for a column that is not a bag", () => {
		for (const value of [null, undefined, ["tier"], "tier", 3, true]) {
			expect(metadataRows(value)).toEqual([]);
		}
	});

	it("gives a new row an id no other row holds, and the same one every time", () => {
		const rows = addMetadataRow(metadataRows(DETAILED.metadata));
		expect(rows.map((row) => row.id)).toEqual(["0", "1", "2", "3"]);
		expect(addMetadataRow(metadataRows(DETAILED.metadata))).toEqual(rows);
		// The id is derived from the rows in hand, so a row added after a
		// removal still cannot collide with a surviving row's key or error.
		expect(addMetadataRow(removeMetadataRow(rows, "1"))).toEqual([
			{ id: "0", key: "tier", value: "gold" },
			{ id: "2", key: "vip", value: "true" },
			{ id: "3", key: "", value: "" },
			{ id: "4", key: "", value: "" },
		]);
	});

	it("keeps row identity across a removal, so an edit lands where the reader is", () => {
		const rows = removeMetadataRow(metadataRows(DETAILED.metadata), "0");
		expect(editMetadataRow(rows, "2", { key: "VIP" })).toEqual([
			{ id: "1", key: "visits", value: "3" },
			{ id: "2", key: "VIP", value: "true" },
		]);
	});
});

describe("metadata a create sends", () => {
	it("drops the blank row the reader was handed instead of failing on it", () => {
		expect(created(addMetadataRow([]))).toEqual({
			state: "ready",
			input: { first_name: "Ruth", email: "ruth@mailbox.test" },
		});
	});

	it("names the row that has a value and no key", () => {
		expect(created([{ id: "7", key: "  ", value: "gold" }])).toEqual({
			state: "invalid",
			errors: { metadataRows: { "7": expect.any(String) } },
		});
	});

	it("names the later of two rows sharing a key, since one key holds one value", () => {
		expect(
			created([
				{ id: "0", key: "tier", value: "gold" },
				{ id: "1", key: " tier ", value: "silver" },
			]),
		).toEqual({
			state: "invalid",
			errors: { metadataRows: { "1": expect.any(String) } },
		});
	});
});

describe("metadata an update sends", () => {
	it("says nothing about metadata when the section was not touched", () => {
		// The adapter assigns the column rather than merging into it, so a patch
		// that mentions metadata is a rewrite of the whole bag. Renaming a
		// customer must not be one — and the round trip through the row boxes
		// must not read `visits: 3` back as the string "3" either, or an
		// untouched section would look changed and rewrite itself.
		expect(customerUpdatePatch(customerEditForm(DETAILED))).toEqual({
			state: "unchanged",
		});
		expect(
			customerUpdatePatch(
				editCustomerField(customerEditForm(DETAILED), "first_name", "Ruthie"),
			),
		).toEqual({ state: "ready", input: { first_name: "Ruthie" } });
		expect(
			customerUpdatePatch(
				customerEditForm({
					...CUSTOMER,
					metadata: { ref: "123", note: " hi ", plan: { seats: 4 } },
				}),
			),
		).toEqual({ state: "unchanged" });
	});

	it("sends the whole bag when one row goes, so the survivors survive", () => {
		expect(
			customerUpdatePatch(withRows(removeMetadataRow(OPENED_ROWS, "0"))),
		).toEqual({
			state: "ready",
			input: { metadata: { visits: 3, vip: true } },
		});
	});

	it("sends the whole bag when a row arrives, not just the new key", () => {
		expect(
			customerUpdatePatch(
				withRows(
					editMetadataRow(addMetadataRow(OPENED_ROWS), "3", {
						key: "channel",
						value: "ussd",
					}),
				),
			),
		).toEqual({
			state: "ready",
			input: {
				metadata: { tier: "gold", visits: 3, vip: true, channel: "ussd" },
			},
		});
	});

	it("empties the bag when the last row goes", () => {
		expect(customerUpdatePatch(withRows([]))).toEqual({
			state: "ready",
			input: { metadata: {} },
		});
	});

	it("does not rewrite a bag the reader only reordered", () => {
		expect(customerUpdatePatch(withRows([...OPENED_ROWS].reverse()))).toEqual({
			state: "unchanged",
		});
	});

	it("refuses a half-finished row rather than dropping it from the bag", () => {
		// Sending the bag without the row would replace the column with a map
		// missing the value the reader is in the middle of entering.
		expect(
			customerUpdatePatch(
				withRows(
					editMetadataRow(addMetadataRow(OPENED_ROWS), "3", { value: "ussd" }),
				),
			),
		).toEqual({
			state: "invalid",
			errors: { metadataRows: { "3": expect.any(String) } },
		});
	});

	it("saves another field when the column holds a key nobody could type", () => {
		// The row `""` opens is storage's, not a mistake the reader made, so it
		// cannot stand between them and the box they did type in — and renaming
		// a customer still must not rewrite their bag.
		expect(
			customerUpdatePatch(
				editCustomerField(customerEditForm(UNLABELLED), "first_name", "Ruthie"),
			),
		).toEqual({ state: "ready", input: { first_name: "Ruthie" } });
	});

	it("removes that key from the column when the reader removes its row", () => {
		// The sheet promises a key removed here is removed from the customer,
		// and the adapter assigns the column, so the patch carries the whole
		// bag without it rather than leaving the entry where it was.
		expect(
			customerUpdatePatch(
				withMetadata(
					customerEditForm(UNLABELLED),
					removeMetadataRow(UNLABELLED_ROWS, "0"),
				),
			),
		).toEqual({ state: "ready", input: { metadata: { tier: "gold" } } });
	});

	it("keeps that key when the bag is rewritten for another reason", () => {
		expect(
			customerUpdatePatch(
				withMetadata(
					customerEditForm(UNLABELLED),
					editMetadataRow(addMetadataRow(UNLABELLED_ROWS), "2", {
						key: "channel",
						value: "ussd",
					}),
				),
			),
		).toEqual({
			state: "ready",
			input: {
				metadata: { "": "unlabelled", tier: "gold", channel: "ussd" },
			},
		});
	});

	it("still names a new row with a value and no key, empty key or not", () => {
		// The exemption belongs to the row storage opened, at the id it opened
		// it at. A row the reader added is theirs, and a value with no key
		// cannot be sent whatever the column already holds.
		expect(
			customerUpdatePatch(
				withMetadata(
					customerEditForm(UNLABELLED),
					editMetadataRow(addMetadataRow(UNLABELLED_ROWS), "2", {
						value: "ussd",
					}),
				),
			),
		).toEqual({
			state: "invalid",
			errors: { metadataRows: { "2": expect.any(String) } },
		});
	});
});

describe("discarding a sheet", () => {
	it("does not ask about whitespace, or about a box that was only opened", () => {
		expect(createFormDirty(EMPTY_CUSTOMER_FORM)).toBe(false);
		expect(createFormDirty({ ...EMPTY_CUSTOMER_FORM, first_name: "   " })).toBe(
			false,
		);
		expect(
			createFormDirty({
				...EMPTY_CUSTOMER_FORM,
				metadata: addMetadataRow(addMetadataRow([])),
			}),
		).toBe(false);
		expect(editFormDirty(customerEditForm(DETAILED))).toBe(false);
		expect(editFormDirty(typed("last_name", " Tumbo "))).toBe(false);
	});

	it("asks about anything typed, including a row with no key yet", () => {
		expect(
			createFormDirty({ ...EMPTY_CUSTOMER_FORM, email: "r@mailbox.test" }),
		).toBe(true);
		expect(
			createFormDirty({
				...EMPTY_CUSTOMER_FORM,
				metadata: [{ id: "0", key: "", value: "gold" }],
			}),
		).toBe(true);
		expect(editFormDirty(typed("last_name", "Tumbo-Odhiambo"))).toBe(true);
		expect(
			editFormDirty(
				withRows(editMetadataRow(OPENED_ROWS, "1", { value: "4" })),
			),
		).toBe(true);
		expect(editFormDirty(withRows(removeMetadataRow(OPENED_ROWS, "1")))).toBe(
			true,
		);
	});
});
