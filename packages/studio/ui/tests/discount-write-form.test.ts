import { describe, expect, it } from "vitest";

import type {
	DiscountFull,
	DiscountSummary,
} from "../../src/lanes/domain/contract";
import { DomainLaneError } from "../src/lib/domain-client";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";
import {
	CODE_FALLBACK_WORDS,
	CODE_STEM_MAX,
	CODE_SUFFIX_LENGTH,
	codeStemFromName,
	createFormDirty,
	DISCOUNT_CODE_ALPHABET,
	deleteConfirmationTarget,
	discountCodeRefusal,
	discountEditForm,
	discountUpdatePatch,
	discountValueLabel,
	durationLabel,
	editFormDirty,
	emptyDiscountForm,
	generateDiscountCode,
	validateDiscountCreate,
} from "../src/routes/discounts/write-form";
import type {
	DiscountFormErrors,
	DiscountFormValues,
} from "../src/routes/discounts/write-form";

const PRODUCT_ID = "prod_40010000-000d-4000-8000-00000000b001";
const PRICE_ID = "price_40010000-000d-4000-8000-00000000a001";
const CUSTOMER_ID = "cus_40010000-000d-4000-8000-00000000c001";

const coded = (
	patch: Partial<DiscountFormValues> = {},
): DiscountFormValues => ({
	...emptyDiscountForm(),
	code: "KARIBU20",
	value: "20",
	...patch,
});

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
	it("accepts explicit zero limits without assigning currency to a percentage", () => {
		const verdict = validateDiscountCreate(
			coded({ minimumAmount: "0", maximumDiscountAmount: "0.00" }),
		);
		expect(verdict).toMatchObject({
			state: "ready",
			input: { minimum_amount: 0, maximum_discount_amount: 0 },
		});
		expect(verdict).not.toHaveProperty("input.currency");
		expect(errorsOf(coded({ minimumAmount: "1" })).currency).toBe(
			"Choose a currency",
		);
	});

	it("asks for a code and a value rather than sending an empty discount", () => {
		expect(validateDiscountCreate(emptyDiscountForm())).toEqual({
			state: "invalid",
			errors: {
				code: "Enter a code",
				value:
					"Enter a percentage from 0.01 to 100 with at most two decimals, like 12.5",
			},
		});
	});

	it("trims, and sends the flags and defaults with empty boxes left out", () => {
		expect(
			validateDiscountCreate(coded({ code: " KARIBU20 ", name: "  " })),
		).toEqual({
			state: "ready",
			input: { code: "KARIBU20", percent_off: 20, ...DEFAULTS },
		});
	});

	it("rejects a code longer than the SDK stores", () => {
		expect(errorsOf(coded({ code: "X".repeat(51) }))).toEqual({
			code: "Shorten the code to 50 characters or fewer",
		});
	});

	it("takes percentages from 0.01 to 100 with at most two decimals and nothing else", () => {
		expect(validateDiscountCreate(coded({ value: "1" }))).toMatchObject({
			state: "ready",
			input: { percent_off: 1 },
		});
		expect(validateDiscountCreate(coded({ value: "100" }))).toMatchObject({
			state: "ready",
			input: { percent_off: 100 },
		});
		expect(validateDiscountCreate(coded({ value: "12.5" }))).toMatchObject({
			state: "ready",
			input: { percent_off: 12.5 },
		});
		expect(validateDiscountCreate(coded({ value: "0.01" }))).toMatchObject({
			state: "ready",
			input: { percent_off: 0.01 },
		});
		for (const value of ["0", "0.001", "101", "12.555", "-5", "ten"]) {
			expect(errorsOf(coded({ value }))).toEqual({
				value:
					"Enter a percentage from 0.01 to 100 with at most two decimals, like 12.5",
			});
		}
	});

	it("converts a fixed amount from major to minor units", () => {
		expect(
			validateDiscountCreate(
				coded({ type: "FIXED_AMOUNT", currency: "KES", value: "1,500.5" }),
			),
		).toMatchObject({
			state: "ready",
			input: { type: "FIXED_AMOUNT", amount_off: 150050, currency: "KES" },
		});
	});

	it("keeps each discount and threshold in its own currency's minor units", () => {
		expect(
			validateDiscountCreate(
				coded({
					type: "FIXED_AMOUNT",
					currency: "JPY",
					value: "25",
					minimumAmount: "500",
					currencyOptions: [
						{
							id: "0",
							currency: "KWD",
							amountOff: "1.005",
							minimumAmount: "3",
							maximumDiscountAmount: "",
						},
					],
				}),
			),
		).toMatchObject({
			state: "ready",
			input: {
				amount_off: 25,
				minimum_amount: 500,
				currency_options: { KWD: { amount_off: 1005, minimum_amount: 3000 } },
			},
		});
	});

	it("names what is wrong with a fixed amount", () => {
		const fixed = (value: string): DiscountFormErrors =>
			errorsOf(coded({ type: "FIXED_AMOUNT", currency: "KES", value }));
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
				coded({
					currency: "KES",
					minimumAmount: "1,000",
					maximumDiscountAmount: "250.75",
				}),
			),
		).toMatchObject({
			state: "ready",
			input: {
				currency: "KES",
				minimum_amount: 100000,
				maximum_discount_amount: 25075,
			},
		});
		expect(
			errorsOf(
				coded({
					currency: "KES",
					minimumAmount: "-1",
					maximumDiscountAmount: "1.001",
				}),
			),
		).toEqual({
			minimumAmount: "Enter an amount of 0 or more",
			maximumDiscountAmount:
				"Enter an amount with at most two decimals, like 1,500.50",
		});
	});

	it("keeps thresholds in each currency and only sends fixed amounts on fixed discounts", () => {
		const row = {
			id: "0",
			currency: "USD",
			amountOff: "4.25",
			minimumAmount: "25",
			maximumDiscountAmount: "10",
		};
		const discount = coded({ currency: "KES", currencyOptions: [row] });
		const percent = validateDiscountCreate(discount);
		expect(percent).toMatchObject({
			state: "ready",
			input: {
				currency_options: {
					USD: { minimum_amount: 2500, maximum_discount_amount: 1000 },
				},
			},
		});
		expect(percent).not.toHaveProperty("input.currency_options.USD.amount_off");
		expect(
			validateDiscountCreate({ ...discount, type: "FIXED_AMOUNT" }),
		).toMatchObject({
			state: "ready",
			input: {
				currency: "KES",
				amount_off: 2000,
				currency_options: { USD: { amount_off: 425 } },
			},
		});
	});

	it("returns errors on missing amounts, duplicate currencies and unsupported codes", () => {
		const row = {
			id: "0",
			currency: "USD",
			amountOff: "",
			minimumAmount: "",
			maximumDiscountAmount: "",
		};
		const errors = errorsOf(
			coded({
				currency: "KES",
				type: "FIXED_AMOUNT",
				currencyOptions: [
					row,
					{ ...row, id: "1", currency: "KES", amountOff: "1" },
					{ ...row, id: "2", currency: "usd", amountOff: "1" },
					{ ...row, id: "3", currency: "XYZ", amountOff: "1" },
				],
			}),
		);
		expect(errors.currencyOptions).toEqual({
			"0": { amountOff: "Enter an amount" },
			"1": { currency: "Choose a different currency" },
			"2": { currency: "Choose a different currency" },
			"3": { currency: "Choose a currency" },
		});
	});

	it("shows the limit on each count that exceeds the stored range", () => {
		const value = "2147483648";
		expect(
			errorsOf(
				coded({
					maxUses: value,
					maxUsesPerCustomer: value,
					duration: "REPEATING",
					durationInMonths: value,
				}),
			),
		).toEqual({
			maxUses: "Enter a number up to 2,147,483,647",
			maxUsesPerCustomer: "Enter a number up to 2,147,483,647",
			durationInMonths: "Enter a number up to 2,147,483,647",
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

const DISCOUNT: DiscountFull = {
	id: "di_40010000-000d-4000-8000-00000000d001",
	code: "KARIBU20",
	name: "Karibu",
	type: "PERCENTAGE",
	value: 20,
	percentOff: 20,
	amountOff: null,
	currency: null,
	currencyOptions: {},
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
		expect(createFormDirty(emptyDiscountForm("KES"), "KES")).toBe(false);
		expect(createFormDirty(emptyDiscountForm("USD"), "KES")).toBe(true);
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
	| "type"
	| "value"
	| "percentOff"
	| "amountOff"
	| "currency"
	| "currencyOptions"
	| "duration"
	| "durationInMonths"
> => ({
	type: "PERCENTAGE",
	value: 20,
	percentOff: 20,
	amountOff: null,
	currency: null,
	currencyOptions: {},
	duration: "ONCE",
	durationInMonths: null,
	...patch,
});

describe("discountValueLabel", () => {
	it("gives a percentage its sign and a fixed amount its currency", () => {
		expect(discountValueLabel(summary({}))).toBe("20%");
		expect(
			discountValueLabel(
				summary({
					type: "FIXED_AMOUNT",
					value: 150050,
					percentOff: null,
					amountOff: 150050,
					currency: "KES",
				}),
			),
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

const SUFFIX = /-[2-9A-HJ-NP-Z]{4}$/u;

const accepted = (code: string): void => {
	expect(code.length).toBeLessThanOrEqual(50);
	expect(validateDiscountCreate(coded({ code }))).toMatchObject({
		state: "ready",
		input: { code },
	});
};

describe("generateDiscountCode", () => {
	it("joins the name's first two words to a 4-symbol unambiguous suffix", () => {
		const codes = new Set<string>();
		for (let run = 0; run < 200; run += 1) {
			const code = generateDiscountCode("Summer sale");
			codes.add(code);
			expect(code).toMatch(/^SUMMERSALE-[2-9A-HJ-NP-Z]{4}$/u);
			accepted(code);
		}
		expect(DISCOUNT_CODE_ALPHABET).toHaveLength(32);
		expect(DISCOUNT_CODE_ALPHABET).not.toMatch(/[01IO]/u);
		expect(codes.size).toBeGreaterThan(150);
	});

	it("caps the readable part at 10 capitals and digits, accents folded", () => {
		expect(codeStemFromName("Black Friday 2026")).toBe("BLACKFRIDA");
		expect(codeStemFromName("  crème brûlée week ")).toBe("CREMEBRULE");
		expect(codeStemFromName("50% off!")).toBe("50OFF");
		expect(codeStemFromName("Launch")).toBe("LAUNCH");
		const code = generateDiscountCode("Black Friday 2026");
		expect(code).toMatch(/^BLACKFRIDA-/u);
		expect(code).toMatch(SUFFIX);
		expect(code).toHaveLength(CODE_STEM_MAX + 1 + CODE_SUFFIX_LENGTH);
		accepted(code);
	});

	it("falls back to a promo word when the name gives no letters or digits", () => {
		const stems = new Set<string>();
		for (const name of ["", "   ", "—!?"]) {
			for (let run = 0; run < 100; run += 1) {
				const code = generateDiscountCode(name);
				expect(code).toMatch(SUFFIX);
				const stem = code.slice(0, -(CODE_SUFFIX_LENGTH + 1));
				expect(CODE_FALLBACK_WORDS).toContain(stem);
				stems.add(stem);
				accepted(code);
			}
		}
		expect(stems.size).toBeGreaterThan(1);
	});
});

describe("discountCodeRefusal", () => {
	it("puts only the taken-code refusal under the code box", () => {
		expect(
			discountCodeRefusal(
				new DomainLaneError(
					"invalid_input",
					"A discount with code 'SUMMER-7KQ4' already exists",
					400,
				),
			),
		).toBe("Another discount uses this code. Generate or enter a new one.");
		expect(
			discountCodeRefusal(
				new DomainLaneError("invalid_input", "value: too big", 400),
			),
		).toBeUndefined();
		expect(discountCodeRefusal(null)).toBeUndefined();
	});
});
