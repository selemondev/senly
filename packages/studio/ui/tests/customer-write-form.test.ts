import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	markErrors,
	recheckErrors,
	verdictErrors,
} from "../src/components/field-errors";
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
	withoutMetadataRowError,
} from "../src/routes/customers/write-form";
import type {
	CustomerEditForm,
	CustomerFormErrors,
	CustomerFormValues,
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
		expect(customerUpdatePatch(typed("email", ""))).toMatchObject({
			state: "invalid",
			errors: { email: expect.any(String) },
		});
	});

	it("measures the patch against what the reader was shown, not the live row", () => {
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

const created = (metadata: MetadataRow[]) =>
	validateCustomerCreate({
		...EMPTY_CUSTOMER_FORM,
		first_name: "Ruth",
		email: "ruth@mailbox.test",
		metadata,
	});

const withMetadata = (
	form: CustomerEditForm,
	rows: MetadataRow[],
): CustomerEditForm => ({
	shown: form.shown,
	values: { ...form.values, metadata: rows },
});

const withRows = (rows: MetadataRow[]): CustomerEditForm =>
	withMetadata(customerEditForm(DETAILED), rows);

const OPENED_ROWS = customerEditForm(DETAILED).values.metadata;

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
		expect(addMetadataRow(removeMetadataRow(rows, "1"))).toEqual([
			{ id: "0", key: "tier", value: "gold" },
			{ id: "2", key: "vip", value: "true" },
			{ id: "3", key: "", value: "" },
			{ id: "4", key: "", value: "" },
		]);
	});

	it("keeps a removed row's shown error off the row added after it", () => {
		const keyless = (rows: MetadataRow[]): CustomerFormValues => ({
			...EMPTY_CUSTOMER_FORM,
			metadata: rows.map((row) => ({ ...row, value: "gold" })),
		});
		const first = keyless(addMetadataRow([]));
		const submitted = markErrors<CustomerFormErrors>(
			{ marked: {}, shown: {} },
			verdictErrors(validateCustomerCreate(first), {}),
		);
		expect(submitted.shown.metadataRows).toEqual({
			"0": "Give this value a key, or clear it.",
		});
		const removed = markErrors(submitted, (current) =>
			withoutMetadataRowError(current, "0"),
		);
		const replaced = keyless(
			addMetadataRow(removeMetadataRow(first.metadata, "0")),
		);
		expect(replaced.metadata.map((row) => row.id)).toEqual(["0"]);
		const shown = recheckErrors(removed, {}, () =>
			verdictErrors(validateCustomerCreate(replaced), {}),
		).shown;
		expect(shown.metadataRows).toEqual({});
	});

	it("keeps the remembered name and email errors while a metadata row is invalid", () => {
		const submitted = markErrors<CustomerFormErrors>(
			{ marked: {}, shown: {} },
			verdictErrors(validateCustomerCreate(EMPTY_CUSTOMER_FORM), {}),
		);
		expect(Object.keys(submitted.shown).sort()).toEqual([
			"email",
			"first_name",
		]);
		const row = addMetadataRow([])[0];
		if (row === undefined) throw new Error("no row added");
		const typed = {
			...EMPTY_CUSTOMER_FORM,
			metadata: [{ ...row, value: "gold" }],
		};
		expect(
			recheckErrors(submitted, {}, () =>
				verdictErrors(validateCustomerCreate(typed), {}),
			).shown,
		).toEqual(submitted.shown);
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
		expect(
			customerUpdatePatch(
				editCustomerField(customerEditForm(UNLABELLED), "first_name", "Ruthie"),
			),
		).toEqual({ state: "ready", input: { first_name: "Ruthie" } });
	});

	it("removes that key from the column when the reader removes its row", () => {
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
