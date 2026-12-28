import { describe, expect, it } from "vitest";

import type {
	InvoiceLine,
	PriceSummary,
} from "../../src/lanes/domain/contract";
import {
	emptyInvoiceForm,
	emptyLineForm,
	invoiceCreateDirty,
	invoiceEditDirty,
	invoiceUpdatePatch,
	lineFormDirty,
	lineFormFrom,
	lineUpdatePatch,
	validateInvoiceCreate,
	validateLineCreate,
	withPickedPrice,
} from "../src/routes/invoices/write-form";
import type { InvoiceEditValues } from "../src/routes/invoices/write-form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const PRICE = "price_40030000-0005-4000-8000-0000002dc6c5";

const HARDWARE_PRICE: PriceSummary = {
	id: PRICE,
	productId: "prod_40020000-0005-4000-8000-000000000005",
	unitAmount: 850_000,
	currency: "KES",
	type: "ONE_TIME",
	model: "FLAT",
	billingInterval: null,
	billingIntervalCount: null,
	active: true,
	archivedAt: null,
	isDefault: true,
	createdAt: "2026-06-01T00:00:00.000Z",
};

const HARDWARE_LINE: InvoiceLine = {
	id: "il_18000003",
	description: "Hardware Reader",
	quantity: 1,
	unitAmount: 850_000,
	amount: 850_000,
	taxAmount: 136_000,
	discountAmount: 0,
	priceId: PRICE,
	periodStart: null,
	periodEnd: null,
};

const DUE_ON_RECEIPT: InvoiceEditValues = {
	daysUntilDue: "",
	description: "",
};

const SEND: InvoiceEditValues = {
	daysUntilDue: "14",
	description: "September",
};

const DAYS = "Enter a whole number of days from 1 to 3,650";

describe("validateInvoiceCreate", () => {
	it("asks for a customer and currency before anything is sent", () => {
		expect(validateInvoiceCreate(emptyInvoiceForm())).toEqual({
			state: "invalid",
			errors: { customer: "Choose a customer", currency: "Choose a currency" },
		});
	});

	it("omits days_until_due when left blank for due on receipt", () => {
		expect(
			validateInvoiceCreate({
				...emptyInvoiceForm("KES"),
				customerId: CUSTOMER,
				daysUntilDue: "  ",
				description: "  ",
			}),
		).toEqual({
			state: "ready",
			input: {
				customer_id: CUSTOMER,
				currency: "KES",
				collection_method: "SEND_INVOICE",
			},
		});
	});

	it("sends whole days when provided and refuses invalid values", () => {
		const values = {
			...emptyInvoiceForm("KES"),
			customerId: CUSTOMER,
			description: " September ",
		};
		expect(validateInvoiceCreate({ ...values, daysUntilDue: "14" })).toEqual({
			state: "ready",
			input: {
				customer_id: CUSTOMER,
				currency: "KES",
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
				description: "September",
			},
		});
		for (const days of ["1.5", "0", "3651"]) {
			expect(validateInvoiceCreate({ ...values, daysUntilDue: days })).toEqual({
				state: "invalid",
				errors: { daysUntilDue: DAYS },
			});
		}
	});
});

describe("invoiceUpdatePatch", () => {
	it("sets days_until_due when moving from due on receipt to a due date", () => {
		expect(
			invoiceUpdatePatch(DUE_ON_RECEIPT, {
				...DUE_ON_RECEIPT,
				daysUntilDue: "30",
			}),
		).toEqual({
			state: "ready",
			input: { days_until_due: 30 },
		});
	});

	it("sends only what changed on an invoice draft", () => {
		expect(invoiceUpdatePatch(SEND, { ...SEND, daysUntilDue: "21" })).toEqual({
			state: "ready",
			input: { days_until_due: 21 },
		});
		expect(
			invoiceUpdatePatch(SEND, { ...SEND, description: "October" }),
		).toEqual({ state: "ready", input: { description: "October" } });
	});

	it("clears days_until_due to null when blanked out", () => {
		expect(
			invoiceUpdatePatch(SEND, {
				...SEND,
				daysUntilDue: " ",
			}),
		).toEqual({
			state: "ready",
			input: { days_until_due: null },
		});
	});

	it("sends nothing when nothing changed", () => {
		expect(invoiceUpdatePatch(SEND, { ...SEND, daysUntilDue: "014" })).toEqual({
			state: "unchanged",
		});
		expect(
			invoiceUpdatePatch(SEND, { ...SEND, description: " September " }),
		).toEqual({ state: "unchanged" });
	});

	it("refuses changed days that are not a whole number", () => {
		expect(invoiceUpdatePatch(SEND, { ...SEND, daysUntilDue: "2.5" })).toEqual({
			state: "invalid",
			errors: { daysUntilDue: DAYS },
		});
	});
});

describe("line form", () => {
	it("fills the description and unit amount from a picked price", () => {
		expect(
			withPickedPrice(
				emptyLineForm(),
				{
					price: HARDWARE_PRICE,
					productName: "Hardware Reader",
				},
				"KES",
			),
		).toEqual({
			priceId: PRICE,
			description: "Hardware Reader",
			quantity: "1",
			unitAmount: "8500",
		});
	});

	it("keeps the typed values when the price is unlinked", () => {
		expect(
			withPickedPrice(lineFormFrom(HARDWARE_LINE, "KES"), null, "KES"),
		).toEqual({
			priceId: null,
			description: "Hardware Reader",
			quantity: "1",
			unitAmount: "8500",
		});
	});

	it("builds a free-text line without a price id", () => {
		expect(
			validateLineCreate(
				{
					priceId: null,
					description: " Setup fee ",
					quantity: "1",
					unitAmount: "1,500.50",
				},
				"KES",
			),
		).toEqual({
			state: "ready",
			input: {
				description: "Setup fee",
				quantity: 1,
				unit_amount: 150_050,
				currency: "KES",
			},
		});
	});

	it("sends the price id with a priced line", () => {
		expect(
			validateLineCreate(
				withPickedPrice(
					emptyLineForm(),
					{
						price: HARDWARE_PRICE,
						productName: "Hardware Reader",
					},
					"KES",
				),
				"KES",
			),
		).toEqual({
			state: "ready",
			input: {
				description: "Hardware Reader",
				quantity: 1,
				unit_amount: 850_000,
				currency: "KES",
				price_id: PRICE,
			},
		});
	});

	it("keeps yen in whole units up to the invoice line limit", () => {
		const line = {
			...emptyLineForm(),
			description: "Hardware",
			unitAmount: "2,147,483,647",
		};
		expect(validateLineCreate(line, "JPY")).toMatchObject({
			state: "ready",
			input: { unit_amount: 2_147_483_647, currency: "JPY" },
		});
		expect(validateLineCreate({ ...line, quantity: "2" }, "JPY")).toMatchObject(
			{
				state: "invalid",
				errors: { quantity: expect.stringContaining("2,147,483,647") },
			},
		);
		expect(
			validateLineCreate({ ...line, unitAmount: "1.50" }, "JPY"),
		).toMatchObject({
			state: "invalid",
			errors: { unitAmount: expect.any(String) },
		});
	});

	it("uses the invoice currency for picked prices, changes and saved amounts", () => {
		const price = { ...HARDWARE_PRICE, currency: "KWD", unitAmount: 1_234_567 };
		const pick = { price, productName: "Hardware Reader" };
		const shown = lineFormFrom(
			{ ...HARDWARE_LINE, unitAmount: 1_234_567 },
			"KWD",
		);
		expect(shown.unitAmount).toBe("1234.567");
		expect(withPickedPrice(emptyLineForm(), pick, "KWD")).toEqual(shown);
		expect(withPickedPrice(emptyLineForm(), pick, "JPY").priceId).toBeNull();
		const grouped = { ...shown, unitAmount: "1,234.567" };
		expect(lineFormDirty(shown, grouped, "KWD")).toBe(false);
		expect(lineUpdatePatch(shown, grouped, "KWD")).toEqual({
			state: "unchanged",
		});
		expect(
			lineUpdatePatch(shown, { ...shown, unitAmount: "1234.568" }, "KWD"),
		).toEqual({
			state: "ready",
			input: { unit_amount: 1_234_568 },
		});
	});

	it("puts each refusal on the box that causes it", () => {
		expect(
			validateLineCreate(
				{
					priceId: null,
					description: "  ",
					quantity: "1.5",
					unitAmount: "12.345",
				},
				"KES",
			),
		).toEqual({
			state: "invalid",
			errors: {
				description: "Enter a description",
				quantity: "Enter a whole quantity, 1 or more",
				unitAmount: "Enter an amount with at most two decimals, like 1,500.50",
			},
		});
	});

	it("refuses a line whose amount would overflow its integer column", () => {
		expect(
			validateLineCreate(
				{
					priceId: null,
					description: "Servers",
					quantity: "3",
					unitAmount: "10,000,000",
				},
				"KES",
			),
		).toMatchObject({
			state: "invalid",
			errors: { quantity: expect.any(String) },
		});
	});

	it("rejects signed and exponent amounts and quantities", () => {
		for (const text of ["+1", "-5", "1e3"]) {
			expect(
				validateLineCreate(
					{
						...emptyLineForm(),
						description: "Work",
						quantity: text,
						unitAmount: text,
					},
					"KES",
				),
			).toMatchObject({
				state: "invalid",
				errors: {
					quantity: expect.any(String),
					unitAmount: expect.any(String),
				},
			});
		}
	});

	it("reports a reserved invoice line description before submitting", () => {
		expect(
			validateLineCreate(
				{ ...emptyLineForm(), description: " Rounding ", unitAmount: "3" },
				"KES",
			),
		).toMatchObject({
			state: "invalid",
			errors: { description: expect.stringContaining("reserved") },
		});
	});
});

describe("lineUpdatePatch", () => {
	const shown = lineFormFrom(HARDWARE_LINE, "KES");

	it("sends null to unlink the price, so the SDK re-taxes the line", () => {
		expect(
			lineUpdatePatch(shown, withPickedPrice(shown, null, "KES"), "KES"),
		).toEqual({
			state: "ready",
			input: { price_id: null },
		});
	});

	it("sends only the quantity when only the quantity changed", () => {
		expect(lineUpdatePatch(shown, { ...shown, quantity: "2" }, "KES")).toEqual({
			state: "ready",
			input: { quantity: 2 },
		});
	});

	it("treats the same amount typed differently as unchanged", () => {
		expect(
			lineUpdatePatch(shown, { ...shown, unitAmount: "8,500.00" }, "KES"),
		).toEqual({ state: "unchanged" });
	});
});

describe("discarding an invoice or line sheet", () => {
	const shown = lineFormFrom(HARDWARE_LINE, "KES");

	it("does not ask when saving would send nothing", () => {
		expect(
			invoiceCreateDirty({ ...emptyInvoiceForm(), description: "  " }),
		).toBe(false);
		expect(
			invoiceEditDirty(SEND, { ...SEND, description: " September " }),
		).toBe(false);
		expect(
			invoiceEditDirty(DUE_ON_RECEIPT, {
				...DUE_ON_RECEIPT,
				daysUntilDue: " ",
			}),
		).toBe(false);
		expect(
			lineFormDirty(
				{ ...shown, unitAmount: "8500" },
				{ ...shown, unitAmount: "8,500.00" },
				"KES",
			),
		).toBe(false);
		expect(lineFormDirty(shown, { ...shown, quantity: " 1 " }, "KES")).toBe(
			false,
		);
		expect(
			lineFormDirty(
				emptyLineForm(),
				{ ...emptyLineForm(), description: " " },
				"KES",
			),
		).toBe(false);
	});

	it("asks once something saving would send was typed or picked", () => {
		expect(
			invoiceCreateDirty({ ...emptyInvoiceForm(), customerId: CUSTOMER }),
		).toBe(true);
		expect(
			invoiceCreateDirty({
				...emptyInvoiceForm(),
				daysUntilDue: "14",
			}),
		).toBe(true);
		expect(invoiceEditDirty(SEND, { ...SEND, daysUntilDue: "2.5" })).toBe(true);
		expect(
			lineFormDirty(shown, { ...shown, unitAmount: "8,500.01" }, "KES"),
		).toBe(true);
		expect(lineFormDirty(shown, { ...shown, quantity: "abc" }, "KES")).toBe(
			true,
		);
		expect(
			lineFormDirty(shown, withPickedPrice(shown, null, "KES"), "KES"),
		).toBe(true);
	});
});
