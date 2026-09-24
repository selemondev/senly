import { describe, expect, it } from "vitest";

import type {
	DiscountFull,
	DiscountSummary,
} from "../../src/lanes/domain/contract";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";
import {
	createFormDirty,
	deleteConfirmationTarget,
	discountEditForm,
	discountUpdatePatch,
	discountValueLabel,
	durationLabel,
	editFormDirty,
	emptyDiscountForm,
	validateDiscountCreate,
} from "../src/routes/discounts/write-form";
import type {
	DiscountFormErrors,
	DiscountFormValues,
} from "../src/routes/discounts/write-form";

const PRODUCT_ID = "prod_40010000-000d-4000-8000-00000000b001";
const PRICE_ID = "price_40010000-000d-4000-8000-00000000a001";
const CUSTOMER_ID = "cus_40010000-000d-4000-8000-00000000c001";

/** A percentage discount on everything: the smallest form that is ready. */
const coded = (
	patch: Partial<DiscountFormValues> = {},
): DiscountFormValues => ({
	...emptyDiscountForm(),
	code: "KARIBU20",
	value: "20",
	...patch,
});

/** What the SDK schema fills in for a body that names only code and value. */
const DEFAULTS = {
	type: "PERCENTAGE",
	minimum_amount: 0,
	maximum_discount_amount: 0,
	max_uses_per_customer: 1,
	duration: "ONCE",
	applies_to_all_products: true,
	applies_to_all_prices: true,
	applies_to_all_customers: true,
	first_time_customer_only: false,
} as const;

/** Unix seconds for a `datetime-local` value, read in local time as the input is. */
const unix = (local: string): number =>
	Math.floor(new Date(local).getTime() / 1000);

const errorsOf = (values: DiscountFormValues): DiscountFormErrors => {
	const verdict = validateDiscountCreate(values);
	if (verdict.state !== "invalid") {
		throw new Error(`expected invalid, got ${verdict.state}`);
	}
	return verdict.errors;
};

describe("validateDiscountCreate", () => {
	it("asks for a code and a value rather than sending an empty discount", () => {
		expect(validateDiscountCreate(emptyDiscountForm())).toEqual({
			state: "invalid",
			errors: {
				code: "Enter a code",
				value: "Enter a whole percentage from 1 to 100",
			},
		});
	});

	it("trims, and sends the flags and defaults with empty boxes left out", () => {
		expect(
			validateDiscountCreate(coded({ code: " KARIBU20 ", name: "  " })),
		).toEqual({
			state: "ready",
			input: { code: "KARIBU20", value: 20, ...DEFAULTS },
		});
	});

	it("rejects a code longer than the SDK stores", () => {
		expect(errorsOf(coded({ code: "X".repeat(51) }))).toEqual({
			code: "Shorten the code to 50 characters or fewer",
		});
	});

	it("takes whole percentages from 1 to 100 and nothing else", () => {
		expect(validateDiscountCreate(coded({ value: "1" }))).toMatchObject({
			state: "ready",
			input: { value: 1 },
		});
		expect(validateDiscountCreate(coded({ value: "100" }))).toMatchObject({
			state: "ready",
			input: { value: 100 },
		});
		for (const value of ["0", "101", "12.5", "-5", "ten"]) {
			expect(errorsOf(coded({ value }))).toEqual({
				value: "Enter a whole percentage from 1 to 100",
			});
		}
	});

	it("converts a fixed amount from major to minor units", () => {
		expect(
			validateDiscountCreate(coded({ type: "FIXED_AMOUNT", value: "1,500.5" })),
		).toMatchObject({
			state: "ready",
			input: { type: "FIXED_AMOUNT", value: 150050 },
		});
	});

	it("names what is wrong with a fixed amount", () => {
		const fixed = (value: string): DiscountFormErrors =>
			errorsOf(coded({ type: "FIXED_AMOUNT", value }));
		expect(fixed("")).toEqual({ value: "Enter an amount" });
		expect(fixed("0")).toEqual({ value: "Enter an amount above 0" });
		expect(fixed("-5")).toEqual({ value: "Enter an amount above 0" });
		expect(fixed("1.005")).toEqual({
			value: "Enter an amount with at most two decimals, like 1,500.50",
		});
	});

	it("converts minimum spend and the discount cap, an empty box being 0", () => {
		expect(
			validateDiscountCreate(
				coded({ minimumAmount: "1,000", maximumDiscountAmount: "250.75" }),
			),
		).toMatchObject({
			state: "ready",
			input: { minimum_amount: 100000, maximum_discount_amount: 25075 },
		});
		expect(
			errorsOf(coded({ minimumAmount: "-1", maximumDiscountAmount: "1.001" })),
		).toEqual({
			minimumAmount: "Enter an amount of 0 or more",
			maximumDiscountAmount:
				"Enter an amount with at most two decimals, like 1,500.50",
		});
	});

	it("takes use limits as whole numbers of 1 or more", () => {
		expect(
			validateDiscountCreate(
				coded({ maxUses: "1,000", maxUsesPerCustomer: "3" }),
			),
		).toMatchObject({
			state: "ready",
			input: { max_uses: 1000, max_uses_per_customer: 3 },
		});
		// An empty per-customer box falls back to the SDK's own default of 1.
		expect(
			validateDiscountCreate(coded({ maxUsesPerCustomer: "" })),
		).toMatchObject({ state: "ready", input: { max_uses_per_customer: 1 } });
		expect(
			errorsOf(coded({ maxUses: "0", maxUsesPerCustomer: "1.5" })),
		).toEqual({
			maxUses: "Enter a whole number of 1 or more, or leave it empty",
			maxUsesPerCustomer: "Enter a whole number of 1 or more",
		});
	});

	it("requires the months for a repeating discount, and only then", () => {
		expect(errorsOf(coded({ duration: "REPEATING" }))).toEqual({
			durationInMonths: "Enter how many months the discount repeats",
		});
		expect(
			errorsOf(coded({ duration: "REPEATING", durationInMonths: "0" })),
		).toEqual({
			durationInMonths: "Enter a whole number of months, 1 or more",
		});
		expect(
			validateDiscountCreate(
				coded({ duration: "REPEATING", durationInMonths: "3" }),
			),
		).toMatchObject({
			state: "ready",
			input: { duration: "REPEATING", duration_in_months: 3 },
		});
		// Months typed before switching to Forever are not sent with it.
		const forever = validateDiscountCreate(
			coded({ duration: "FOREVER", durationInMonths: "3" }),
		);
		expect(forever).toMatchObject({
			state: "ready",
			input: { duration: "FOREVER" },
		});
		expect(forever).not.toHaveProperty("input.duration_in_months");
	});

	it("sends the window as unix seconds", () => {
		expect(
			validateDiscountCreate(
				coded({ startsAt: "2026-10-01T09:00", expiresAt: "2026-12-31T23:59" }),
			),
		).toMatchObject({
			state: "ready",
			input: {
				starts_at: unix("2026-10-01T09:00"),
				expires_at: unix("2026-12-31T23:59"),
			},
		});
		expect(
			validateDiscountCreate(coded({ expiresAt: "2026-12-31T23:59" })),
		).toMatchObject({
			state: "ready",
			input: { expires_at: unix("2026-12-31T23:59") },
		});
	});

	it("requires the start to come before the expiry", () => {
		const expected = { expiresAt: "Choose an expiry after the start" };
		expect(
			errorsOf(
				coded({ startsAt: "2026-12-31T09:00", expiresAt: "2026-10-01T09:00" }),
			),
		).toEqual(expected);
		expect(
			errorsOf(
				coded({ startsAt: "2026-10-01T09:00", expiresAt: "2026-10-01T09:00" }),
			),
		).toEqual(expected);
	});

	it("rejects a date it cannot read", () => {
		expect(
			errorsOf(coded({ startsAt: "tomorrow", expiresAt: "2026-13-45T09:00" })),
		).toEqual({
			startsAt: "Enter a date and time",
			expiresAt: "Enter a date and time",
		});
	});

	it("asks for a target when a list is scoped but empty", () => {
		expect(
			errorsOf(
				coded({
					appliesToAllProducts: false,
					appliesToAllPrices: false,
					appliesToAllCustomers: false,
				}),
			),
		).toEqual({
			productIds: "Choose at least one product, or apply to all products",
			priceIds: "Choose at least one price, or apply to all prices",
			customerIds: "Choose at least one customer, or apply to all customers",
		});
	});

	it("sends chosen targets only for a list that is scoped", () => {
		expect(
			validateDiscountCreate(
				coded({
					appliesToAllProducts: false,
					productIds: [PRODUCT_ID],
					appliesToAllPrices: false,
					priceIds: [PRICE_ID],
					appliesToAllCustomers: false,
					customerIds: [CUSTOMER_ID],
				}),
			),
		).toMatchObject({
			state: "ready",
			input: {
				applies_to_all_products: false,
				product_ids: [PRODUCT_ID],
				applies_to_all_prices: false,
				price_ids: [PRICE_ID],
				applies_to_all_customers: false,
				customer_ids: [CUSTOMER_ID],
			},
		});
		// Picks left behind by switching "all" back on are not sent with it.
		const all = validateDiscountCreate(coded({ productIds: [PRODUCT_ID] }));
		expect(all).toMatchObject({
			state: "ready",
			input: { applies_to_all_products: true },
		});
		expect(all).not.toHaveProperty("input.product_ids");
	});

	it("sends first-time-only, description and metadata when set", () => {
		const metadata = editMetadataRow(addMetadataRow([]), "0", {
			key: "campaign",
			value: "launch",
		});
		expect(
			validateDiscountCreate(
				coded({
					name: "Karibu",
					description: "Launch week",
					firstTimeCustomerOnly: true,
					metadata,
				}),
			),
		).toMatchObject({
			state: "ready",
			input: {
				name: "Karibu",
				description: "Launch week",
				first_time_customer_only: true,
				metadata: { campaign: "launch" },
			},
		});
	});

	it("names a metadata row that cannot be sent", () => {
		const metadata = editMetadataRow(addMetadataRow([]), "0", {
			value: "launch",
		});
		expect(errorsOf(coded({ metadata }))).toEqual({
			metadataRows: { "0": "Give this value a key, or clear it." },
		});
	});
});

/** A scoped fixed-amount discount, as the detail read has it. */
const DISCOUNT: DiscountFull = {
	id: "di_40010000-000d-4000-8000-00000000d001",
	code: "KARIBU20",
	name: "Karibu",
	type: "PERCENTAGE",
	value: 20,
	duration: "ONCE",
	durationInMonths: null,
	maxUses: 100,
	timesRedeemed: 4,
	state: "valid",
	active: true,
	startsAt: null,
	expiresAt: null,
	createdAt: "2026-09-01T09:00:00.000Z",
	description: "Launch week",
	minimumAmount: 0,
	maximumDiscountAmount: 0,
	maxUsesPerCustomer: 1,
	firstTimeCustomerOnly: false,
	appliesToAllProducts: true,
	appliesToAllPrices: true,
	appliesToAllCustomers: true,
	metadata: { campaign: "launch" },
	updatedAt: null,
};

describe("discountUpdatePatch", () => {
	const shown = discountEditForm(DISCOUNT);

	it("is unchanged when nothing was edited, whitespace included", () => {
		expect(discountUpdatePatch(shown, shown)).toEqual({ state: "unchanged" });
		expect(discountUpdatePatch(shown, { ...shown, name: " Karibu " })).toEqual({
			state: "unchanged",
		});
	});

	it("sends only the fields that changed", () => {
		expect(
			discountUpdatePatch(shown, { ...shown, name: "Karibu tena" }),
		).toEqual({ state: "ready", input: { name: "Karibu tena" } });
		expect(discountUpdatePatch(shown, { ...shown, active: false })).toEqual({
			state: "ready",
			input: { active: false },
		});
	});

	it("clears a description with null and a name with an empty string", () => {
		// `description` is nullable in the update schema; `name` is not.
		expect(
			discountUpdatePatch(shown, { ...shown, name: "", description: " " }),
		).toEqual({ state: "ready", input: { name: "", description: null } });
	});

	it("rejects a name longer than the SDK stores", () => {
		expect(
			discountUpdatePatch(shown, { ...shown, name: "N".repeat(256) }),
		).toEqual({
			state: "invalid",
			errors: { name: "Shorten the name to 255 characters or fewer" },
		});
	});

	it("leaves an unchanged metadata bag out and sends a changed one whole", () => {
		expect(
			discountUpdatePatch(shown, {
				...shown,
				metadata: addMetadataRow(shown.metadata),
			}),
		).toEqual({ state: "unchanged" });
		expect(
			discountUpdatePatch(shown, {
				...shown,
				metadata: editMetadataRow(shown.metadata, "0", { value: "relaunch" }),
			}),
		).toEqual({
			state: "ready",
			input: { metadata: { campaign: "relaunch" } },
		});
	});
});

describe("createFormDirty", () => {
	it("is clean for an untouched form and for stray whitespace", () => {
		expect(createFormDirty(emptyDiscountForm())).toBe(false);
		expect(
			createFormDirty({
				...emptyDiscountForm(),
				code: "  ",
				metadata: addMetadataRow([]),
			}),
		).toBe(false);
	});

	it("is dirty once anything was typed, switched or picked", () => {
		expect(createFormDirty(coded())).toBe(true);
		expect(
			createFormDirty({ ...emptyDiscountForm(), type: "FIXED_AMOUNT" }),
		).toBe(true);
		expect(
			createFormDirty({
				...emptyDiscountForm(),
				appliesToAllCustomers: false,
				customerIds: [CUSTOMER_ID],
			}),
		).toBe(true);
		// Picks under "applies to all" are hidden and never sent.
		expect(
			createFormDirty({ ...emptyDiscountForm(), customerIds: [CUSTOMER_ID] }),
		).toBe(false);
	});
});

describe("editFormDirty", () => {
	const shown = discountEditForm(DISCOUNT);

	it("is clean while the form still says what it was opened with", () => {
		expect(editFormDirty(shown, shown)).toBe(false);
		expect(editFormDirty(shown, { ...shown, name: "Karibu " })).toBe(false);
	});

	it("is dirty after an edit", () => {
		expect(editFormDirty(shown, { ...shown, active: false })).toBe(true);
	});
});

const summary = (
	patch: Partial<DiscountSummary>,
): Pick<
	DiscountSummary,
	"type" | "value" | "duration" | "durationInMonths"
> => ({
	type: "PERCENTAGE",
	value: 20,
	duration: "ONCE",
	durationInMonths: null,
	...patch,
});

describe("discountValueLabel", () => {
	it("gives a percentage its sign and a fixed amount its currency", () => {
		expect(discountValueLabel(summary({}))).toBe("20%");
		expect(
			discountValueLabel(summary({ type: "FIXED_AMOUNT", value: 150050 })),
		).toBe(
			new Intl.NumberFormat("en-US", {
				style: "currency",
				currency: "KES",
			}).format(1500.5),
		);
	});
});

describe("durationLabel", () => {
	it("names once and forever, and counts the months of a repeat", () => {
		expect(durationLabel(summary({}))).toBe("Once");
		expect(durationLabel(summary({ duration: "FOREVER" }))).toBe("Forever");
		expect(
			durationLabel(summary({ duration: "REPEATING", durationInMonths: 3 })),
		).toBe("3 months");
		expect(
			durationLabel(summary({ duration: "REPEATING", durationInMonths: 1 })),
		).toBe("1 month");
	});
});

describe("deleteConfirmationTarget", () => {
	it("asks for the code", () => {
		expect(deleteConfirmationTarget(DISCOUNT)).toBe("KARIBU20");
	});
});
