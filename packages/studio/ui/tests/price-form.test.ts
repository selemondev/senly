import { TaxBehavior } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { PriceDetail } from "../../src/lanes/domain/contract";
import { ConnectorError } from "../src/lib/connector";
import { DomainLaneError } from "../src/lib/domain-client";
import { toMinorUnits } from "../src/lib/money-input";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";
import {
	addTier,
	duplicatePriceForm,
	editTier,
	emptyPriceForm,
	PRICING_MODELS,
	priceCreateFailure,
	removeTier,
	tierErrorsAfterAdd,
	tierErrorsAfterRemove,
	tierRangeLabel,
	validatePriceCreate,
	validatePriceDraft,
	visibleFields,
} from "../src/routes/prices/price-form";
import type {
	PriceField,
	PriceFormValues,
	PriceTierRow,
} from "../src/routes/prices/price-form";

const PRODUCT_ID = "prod_40010000-000d-4000-8000-00000000b001";
const METER_ID = "mtr_40010000-000d-4000-8000-00000000c001";

const form = (patch: Partial<PriceFormValues>): PriceFormValues => ({
	...emptyPriceForm("KES"),
	...patch,
});

const tier = (
	upTo: string,
	unitAmount: string,
	flatAmount = "",
): PriceTierRow => ({
	upTo,
	unitAmount,
	flatAmount,
});

const GRADUATED_TIERS = [tier("100", "5"), tier("1,000", "3"), tier("", "1")];

const GRADUATED: PriceDetail = {
	price: {
		id: "price_40010000-000d-4000-8000-00000000a001",
		productId: PRODUCT_ID,
		unitAmount: null,
		currency: "KES",
		type: "RECURRING",
		model: "TIERED",
		billingInterval: "MONTH",
		billingIntervalCount: 1,
		active: true,
		archivedAt: null,
		isDefault: true,
		createdAt: "2026-09-01T09:00:00.000Z",
		meterId: null,
		trialPeriodDays: 14,
		taxBehavior: TaxBehavior.INCLUSIVE,
		usageAggregation: "MAX",
		transformQuantity: { divideBy: null, round: null },
		metadata: { plan: "usage" },
		updatedAt: null,
	},
	tiers: [
		{ upTo: 100, unitAmount: 500, flatAmount: 0 },
		{ upTo: 1000, unitAmount: 300, flatAmount: 2500 },
		{ upTo: null, unitAmount: 150, flatAmount: 0 },
	],
	product: {
		id: PRODUCT_ID,
		name: "Usage Credits",
		description: null,
		type: "service",
		active: true,
		defaultPrice: null,
		createdAt: "2026-09-01T09:00:00.000Z",
	},
	meter: null,
	events: [],
	subscriptions: [],
	subscriptionCount: 0,
	checkoutSessions: [],
	checkoutSessionCount: 0,
};

describe("PRICING_MODELS", () => {
	it("names each SDK model the way Stripe does, in picker order", () => {
		expect(PRICING_MODELS.map(({ model, label }) => [model, label])).toEqual([
			["FLAT", "Standard"],
			["PER_UNIT", "Per unit"],
			["PACKAGE", "Package"],
			["TIERED", "Graduated"],
			["VOLUME", "Volume"],
		]);
	});
});

describe("visibleFields", () => {
	const fields = (patch: Partial<PriceFormValues>): PriceField[] =>
		[...visibleFields(form(patch))].sort();

	it.each([
		["FLAT", ["amount"]],
		["PER_UNIT", ["aggregation", "amount"]],
		["PACKAGE", ["amount", "packageSize", "rounding"]],
		["TIERED", ["aggregation", "tiers"]],
		["VOLUME", ["aggregation", "tiers"]],
	] as const)("a one-time %s price shows %j", (model, expected) => {
		expect(fields({ model, billing: "ONE_TIME" })).toEqual(expected);
	});

	it("a recurring price adds its interval, count and trial", () => {
		expect(fields({ model: "FLAT", billing: "RECURRING" })).toEqual([
			"amount",
			"interval",
			"intervalCount",
			"trialDays",
		]);
	});

	it("a usage-based price adds its meter and the interval it bills on", () => {
		expect(fields({ model: "TIERED", billing: "METERED" })).toEqual([
			"aggregation",
			"interval",
			"intervalCount",
			"meterId",
			"tiers",
		]);
	});
});

describe("toMinorUnits", () => {
	it.each([
		["1,500.50", 150050],
		["1500", 150000],
		["1500.5", 150050],
		["0.05", 5],
		["0", 0],
		[" 20 ", 2000],
		["1,000,000", 100000000],
	] as const)("reads %j as %i", (text, minor) => {
		expect(toMinorUnits(text, "KES")).toBe(minor);
	});

	it.each([
		"",
		"  ",
		"12.345",
		"-5",
		"1,50",
		"15,00.00",
		"1.",
		".5",
		"KES 5",
		"1e3",
		"99999999999999999999",
	])("refuses %j", (text) => {
		expect(toMinorUnits(text, "KES")).toBeNull();
	});
});

describe("tier table", () => {
	it("starts with the one row that runs to infinity", () => {
		expect(emptyPriceForm().tiers).toEqual([tier("", "")]);
	});

	it("adds a row above the final one, which keeps its amounts", () => {
		const tiers = addTier([tier("", "1", "2")]);
		expect(tiers).toEqual([tier("", ""), tier("", "1", "2")]);
	});

	it("moves the final row's errors with it when a row is added above it", () => {
		const errors = { tierRows: { 0: { upTo: "a" }, 1: { unitAmount: "b" } } };
		expect(tierErrorsAfterAdd(errors, 2)).toEqual({
			tierRows: { 0: { upTo: "a" }, 2: { unitAmount: "b" } },
		});
	});

	it("drops a removed row's errors and moves the rows below it up", () => {
		const errors = {
			amount: "c",
			tierRows: { 0: { upTo: "a" }, 1: { upTo: "b" }, 2: { unitAmount: "d" } },
		};
		expect(tierErrorsAfterRemove(errors, 3, 1)).toEqual({
			amount: "c",
			tierRows: { 0: { upTo: "a" }, 1: { unitAmount: "d" } },
		});
		expect(
			tierErrorsAfterRemove({ tierRows: { 0: { upTo: "a" } } }, 1, 0),
		).toEqual({ tierRows: { 0: { upTo: "a" } } });
	});

	it("never removes the only row", () => {
		const only = [tier("", "1")];
		expect(removeTier(only, 0)).toEqual(only);
	});

	it("removing the final row makes the one above it unbounded", () => {
		expect(removeTier(GRADUATED_TIERS, 2)).toEqual([
			tier("100", "5"),
			tier("", "3"),
		]);
	});

	it("removing a middle row leaves the bounds around it alone", () => {
		expect(removeTier(GRADUATED_TIERS, 1)).toEqual([
			tier("100", "5"),
			tier("", "1"),
		]);
	});

	it("keeps the final row's bound empty whatever is typed into it", () => {
		expect(editTier(GRADUATED_TIERS, 2, { upTo: "5000" })[2]).toEqual(
			tier("", "1"),
		);
		expect(editTier(GRADUATED_TIERS, 1, { upTo: "900" })[1]).toEqual(
			tier("900", "3"),
		);
	});

	it("labels each row with the units it covers", () => {
		expect(
			GRADUATED_TIERS.map((_, index) => tierRangeLabel(GRADUATED_TIERS, index)),
		).toEqual(["1–100", "101–1,000", "1,001 and above"]);
	});

	it("labels a lone row as covering every unit", () => {
		expect(tierRangeLabel([tier("", "1")], 0)).toBe("1 and above");
	});
});

describe("validatePriceCreate", () => {
	it.each([
		["JPY", "1,500", 1500],
		["KWD", "1.005", 1005],
		["UYW", "0.0001", 1],
	] as const)("submits exact %s minor units", (currency, amount, minor) => {
		expect(
			validatePriceCreate(form({ currency, amount }), PRODUCT_ID),
		).toMatchObject({
			state: "ready",
			input: { currency, unit_amount: minor },
		});
	});

	it("rejects fractional yen instead of changing the charge", () => {
		expect(
			validatePriceCreate(
				form({ currency: "JPY", amount: "1.50" }),
				PRODUCT_ID,
			),
		).toMatchObject({
			state: "invalid",
			errors: { amount: "Enter a whole amount, like 1,500" },
		});
	});

	it("sends a standard one-time price as the amount alone", () => {
		expect(
			validatePriceCreate(form({ amount: "1,500.50" }), PRODUCT_ID),
		).toEqual({
			state: "ready",
			input: {
				product_id: PRODUCT_ID,
				currency: "KES",
				type: "ONE_TIME",
				pricing_model: "FLAT",
				unit_amount: 150050,
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
				makeDefault: false,
			},
		});
	});

	it("asks for the amount a single-amount model charges", () => {
		const verdict = validatePriceCreate(form({ model: "PACKAGE" }), PRODUCT_ID);
		expect(verdict.state).toBe("invalid");
		if (verdict.state !== "invalid") return;
		expect(verdict.errors.amount).toBe("Enter an amount");
		expect(verdict.errors.packageSize).toBe(
			"Enter how many units make one package",
		);
	});

	it("refuses an amount with more than two decimals", () => {
		const verdict = validatePriceCreate(form({ amount: "1.005" }), PRODUCT_ID);
		expect(verdict).toEqual({
			state: "invalid",
			errors: {
				amount: "Enter an amount with at most two decimals, like 1,500.50",
			},
		});
	});

	it("asks for a non-negative amount, on the price and on a tier", () => {
		expect(validatePriceCreate(form({ amount: "-5" }), PRODUCT_ID)).toEqual({
			state: "invalid",
			errors: { amount: "Enter an amount of 0 or more" },
		});

		const verdict = validatePriceCreate(
			form({
				model: "TIERED",
				tiers: [tier("10", "-1,500.50"), tier("", "1", "-2")],
			}),
			PRODUCT_ID,
		);
		expect(verdict).toEqual({
			state: "invalid",
			errors: {
				tierRows: {
					0: { unitAmount: "Enter an amount of 0 or more" },
					1: { flatAmount: "Enter an amount of 0 or more" },
				},
			},
		});
	});

	it.each(["1.5", "0", "-3", "1e2", "+4", "0x10", "1,22"])(
		"asks for a whole package size, refusing %j",
		(packageSize) => {
			expect(
				validatePriceCreate(
					form({ model: "PACKAGE", amount: "500", packageSize }),
					PRODUCT_ID,
				),
			).toEqual({
				state: "invalid",
				errors: { packageSize: "Enter a whole number of units, 1 or more" },
			});
		},
	);

	it("sends only the fields the chosen model and billing show", () => {
		const values = form({
			billing: "ONE_TIME",
			model: "PACKAGE",
			amount: "500",
			packageSize: "10",
			rounding: "DOWN",
			trialDays: "7",
			meterId: METER_ID,
			tiers: GRADUATED_TIERS,
		});
		const verdict = validatePriceCreate(values, PRODUCT_ID);
		expect(verdict).toEqual({
			state: "ready",
			input: {
				product_id: PRODUCT_ID,
				currency: "KES",
				type: "ONE_TIME",
				pricing_model: "PACKAGE",
				unit_amount: 50000,
				transform_quantity: { divide_by: 10, round: "DOWN" },
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
				makeDefault: false,
			},
		});
	});

	it("sends a graduated table in minor units, the final bound as null", () => {
		const verdict = validatePriceCreate(
			form({
				billing: "RECURRING",
				model: "TIERED",
				amount: "99",
				tiers: [tier("100", "5"), tier("1,000", "3", "25"), tier("", "1.5")],
			}),
			PRODUCT_ID,
		);
		expect(verdict.state).toBe("ready");
		if (verdict.state !== "ready") return;
		expect(verdict.input.unit_amount).toBeUndefined();
		expect(verdict.input.usage_aggregation).toBe("SUM");
		expect(verdict.input.tiers).toEqual([
			{ up_to: 100, unit_amount: 500, flat_amount: 0 },
			{ up_to: 1000, unit_amount: 300, flat_amount: 2500 },
			{ up_to: null, unit_amount: 150, flat_amount: 0 },
		]);
	});

	it("requires each bound to exceed the one before it", () => {
		const verdict = validatePriceCreate(
			form({
				model: "VOLUME",
				tiers: [
					tier("100", "5"),
					tier("100", "4"),
					tier("50", "3"),
					tier("", "1"),
				],
			}),
			PRODUCT_ID,
		);
		expect(verdict.state).toBe("invalid");
		if (verdict.state !== "invalid") return;
		expect(verdict.errors.tierRows).toEqual({
			1: { upTo: "Must be more than 100" },
			2: { upTo: "Must be more than 100" },
		});
	});

	it("names the row whose bound or amount is missing", () => {
		const verdict = validatePriceCreate(
			form({
				model: "TIERED",
				tiers: [tier("", "5"), tier("0", ""), tier("", "1", "x")],
			}),
			PRODUCT_ID,
		);
		expect(verdict.state).toBe("invalid");
		if (verdict.state !== "invalid") return;
		expect(verdict.errors.tierRows).toEqual({
			0: { upTo: "Enter the last unit this tier covers" },
			1: { upTo: "Must be more than 0", unitAmount: "Enter an amount" },
			2: {
				flatAmount: "Enter an amount with at most two decimals, like 1,500.50",
			},
		});
	});

	it("asks for a meter on a usage-based price", () => {
		const verdict = validatePriceCreate(
			form({ billing: "METERED", model: "PER_UNIT", amount: "5" }),
			PRODUCT_ID,
		);
		expect(verdict).toEqual({
			state: "invalid",
			errors: { meterId: "Choose a meter" },
		});
	});

	it("sends a usage-based price with its meter, the meter's aggregation and interval", () => {
		const verdict = validatePriceCreate(
			form({
				billing: "METERED",
				model: "PER_UNIT",
				amount: "5",
				meterId: METER_ID,
				meterAggregation: "COUNT",
				interval: "WEEK",
				intervalCount: "2",
				aggregation: "MAX",
			}),
			PRODUCT_ID,
		);
		expect(verdict.state).toBe("ready");
		if (verdict.state !== "ready") return;
		expect(verdict.input).toMatchObject({
			type: "METERED",
			meter_id: METER_ID,
			billing_interval: "WEEK",
			billing_interval_count: 2,
			usage_aggregation: "COUNT",
			unit_amount: 500,
		});
		expect(verdict.input.trial_period_days).toBeUndefined();
	});

	it("asks for a listed meter when the chosen one's aggregation is unknown", () => {
		const verdict = validatePriceCreate(
			form({
				billing: "METERED",
				model: "PER_UNIT",
				amount: "5",
				meterId: METER_ID,
				meterAggregation: null,
			}),
			PRODUCT_ID,
		);
		expect(verdict).toEqual({
			state: "invalid",
			errors: { meterId: "Choose a meter from the list" },
		});
	});

	it("caps tier bounds and amounts at the integer column's range", () => {
		const at = validatePriceCreate(
			form({
				model: "TIERED",
				tiers: [
					tier("2,147,483,647", "21,474,836.47", "21,474,836.47"),
					tier("", "1"),
				],
			}),
			PRODUCT_ID,
		);
		expect(at.state).toBe("ready");

		const past = validatePriceCreate(
			form({
				model: "TIERED",
				tiers: [
					tier("2,147,483,648", "21,474,836.48", "30,000,000"),
					tier("", "1"),
				],
			}),
			PRODUCT_ID,
		);
		expect(past).toEqual({
			state: "invalid",
			errors: {
				tierRows: {
					0: {
						upTo: "Enter a number up to 2,147,483,647",
						unitAmount: "Enter an amount up to 21,474,836.47",
						flatAmount: "Enter an amount up to 21,474,836.47",
					},
				},
			},
		});
		expect(
			validatePriceCreate(form({ amount: "21,474,836.48" }), PRODUCT_ID),
		).toEqual({
			state: "invalid",
			errors: { amount: "Enter an amount up to 21,474,836.47" },
		});
	});

	it("caps package size and repeat count at the stored limit and trials at 730 days", () => {
		const tooMany = "3,000,000,000";
		expect(
			validatePriceCreate(
				form({ model: "PACKAGE", amount: "5", packageSize: tooMany }),
				PRODUCT_ID,
			),
		).toEqual({
			state: "invalid",
			errors: { packageSize: "Enter a number up to 2,147,483,647" },
		});
		expect(
			validatePriceCreate(
				form({
					billing: "RECURRING",
					amount: "5",
					intervalCount: tooMany,
					trialDays: tooMany,
				}),
				PRODUCT_ID,
			),
		).toEqual({
			state: "invalid",
			errors: {
				intervalCount: "Enter a number up to 2,147,483,647",
				trialDays: "Enter a trial of 730 days or fewer",
			},
		});
	});

	it("asks for a repeat count and a whole number of trial days", () => {
		const verdict = validatePriceCreate(
			form({
				billing: "RECURRING",
				amount: "10",
				intervalCount: "",
				trialDays: "1.5",
			}),
			PRODUCT_ID,
		);
		expect(verdict).toEqual({
			state: "invalid",
			errors: {
				intervalCount: "Enter a whole number of 1 or more",
				trialDays: "Enter a whole number of days, or leave it empty",
			},
		});
	});

	it("names the metadata row that has no key", () => {
		const rows = addMetadataRow([]);
		const values = form({
			amount: "1",
			metadata: editMetadataRow(rows, rows[0]!.id, { value: "orphan" }),
		});
		expect(validatePriceCreate(values, PRODUCT_ID)).toEqual({
			state: "invalid",
			errors: {
				metadataRows: { [rows[0]!.id]: "Give this value a key, or clear it." },
			},
		});
	});
});

describe("validatePriceDraft", () => {
	it("is the create's body with no product in it", () => {
		const values = form({ billing: "RECURRING", amount: "10", trialDays: "7" });
		const created = validatePriceCreate(values, PRODUCT_ID);
		if (created.state !== "ready") throw new Error("expected a ready create");
		const { product_id: _, ...body } = created.input;
		expect(validatePriceDraft(values)).toEqual({ state: "ready", price: body });
	});

	it("rejects what the create rejects, in the same words", () => {
		const values = form({
			billing: "RECURRING",
			amount: "10",
			intervalCount: "0",
			trialDays: "1.5",
		});
		expect(validatePriceDraft(values)).toEqual(
			validatePriceCreate(values, PRODUCT_ID),
		);
		expect(validatePriceDraft(values).state).toBe("invalid");
	});
});

describe("duplicatePriceForm", () => {
	it("reproduces a graduated price's billing, VAT and tiers", () => {
		const values = duplicatePriceForm(GRADUATED);
		expect(values).toMatchObject({
			billing: "RECURRING",
			model: "TIERED",
			interval: "MONTH",
			intervalCount: "1",
			trialDays: "14",
			aggregation: "MAX",
			taxBehavior: TaxBehavior.INCLUSIVE,
			active: true,
			makeDefault: true,
		});
		expect(values.tiers).toEqual([
			tier("100", "5"),
			tier("1000", "3", "25"),
			tier("", "1.50"),
		]);

		const verdict = validatePriceCreate(values, PRODUCT_ID);
		expect(verdict.state).toBe("ready");
		if (verdict.state !== "ready") return;
		expect(verdict.input).toMatchObject({
			type: "RECURRING",
			pricing_model: "TIERED",
			billing_interval: "MONTH",
			billing_interval_count: 1,
			trial_period_days: 14,
			usage_aggregation: "MAX",
			tax_behavior: TaxBehavior.INCLUSIVE,
			metadata: { plan: "usage" },
			makeDefault: true,
		});
		expect(verdict.input.tiers).toEqual(
			GRADUATED.tiers.map((row) => ({
				up_to: row.upTo,
				unit_amount: row.unitAmount,
				flat_amount: row.flatAmount,
			})),
		);
	});

	it("duplicates a metered package without losing nearest rounding", () => {
		const source = {
			...GRADUATED,
			price: {
				...GRADUATED.price,
				type: "METERED" as const,
				model: "PACKAGE" as const,
				unitAmount: 50000,
				meterId: METER_ID,
				transformQuantity: { divideBy: 10, round: "NEAREST" },
			},
			tiers: [],
		};
		const values = duplicatePriceForm(source);
		expect(values.rounding).toBe("NEAREST");
		expect(validatePriceCreate(values, PRODUCT_ID)).toMatchObject({
			state: "ready",
			input: {
				pricing_model: "PACKAGE",
				transform_quantity: { divide_by: 10, round: "NEAREST" },
			},
		});
		expect(
			duplicatePriceForm({
				...source,
				price: { ...source.price, model: "PER_UNIT" },
			}),
		).toMatchObject({
			model: "PACKAGE",
			packageSize: "10",
			rounding: "NEAREST",
		});
		expect(source.price.transformQuantity.round).toBe("NEAREST");
	});

	it("reproduces a package price's amount and grouping", () => {
		const values = duplicatePriceForm({
			...GRADUATED,
			price: {
				...GRADUATED.price,
				model: "PACKAGE",
				unitAmount: 50000,
				usageAggregation: null,
				transformQuantity: { divideBy: 10, round: "NEAREST" },
			},
			tiers: [],
		});
		expect(values).toMatchObject({
			amount: "500",
			packageSize: "10",
			rounding: "NEAREST",
		});
		expect(values.tiers).toEqual([tier("", "")]);
	});

	it("carries a usage-based price's meter and sends the meter's aggregation", () => {
		const values = duplicatePriceForm({
			...GRADUATED,
			price: { ...GRADUATED.price, type: "METERED", meterId: METER_ID },
			meter: {
				id: METER_ID,
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "SUM",
				aggregationProperty: "quantity",
				active: true,
				createdAt: "2026-09-01T09:00:00.000Z",
			},
		});
		const verdict = validatePriceCreate(values, PRODUCT_ID);
		expect(verdict.state).toBe("ready");
		if (verdict.state !== "ready") return;
		expect(verdict.input).toMatchObject({
			type: "METERED",
			meter_id: METER_ID,
			usage_aggregation: "SUM",
		});
	});
});

describe("priceCreateFailure", () => {
	it("says a refused tier table left the price archived, in the lane's words", () => {
		const reason = priceCreateFailure(
			new DomainLaneError(
				"write_failed",
				"the connector could not complete this write against the instance; the failure is in the connector's output. The new price was archived, so nothing is live.",
				500,
			),
		);
		expect(reason).toBe(
			"The connector could not complete this write against the instance; the failure is in the connector's output. The new price was archived, so nothing is live.",
		);
		expect(reason).not.toMatch(/nothing was saved/iu);
	});

	it("passes on the API's own sentence for a rejected price", () => {
		expect(
			priceCreateFailure(
				new DomainLaneError(
					"invalid_input",
					"Tiers must be in strictly ascending order by up_to.",
					400,
				),
			),
		).toBe("Tiers must be in strictly ascending order by up_to.");
	});

	it("leaves failures that judge no price to the shared toast", () => {
		expect(
			priceCreateFailure(
				new DomainLaneError("read_only", "this connector is read-only.", 403),
			),
		).toBeNull();
		expect(
			priceCreateFailure(new ConnectorError("unreachable", "No connector.")),
		).toBeNull();
	});
});
