import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	confirmationMatches,
	customerEditForm,
	customerFormValues,
	customerUpdatePatch,
	deleteConfirmationTarget,
	editCustomerField,
	EMPTY_CUSTOMER_FORM,
	validateCustomerCreate,
} from "../src/routes/customers/write-form";
import type {
	CustomerEditForm,
	CustomerFormValues,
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
const typed = (
	field: keyof CustomerFormValues,
	value: string,
): CustomerEditForm =>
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
