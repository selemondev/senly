import { describe, expect, it } from "vitest";

import type { ProductFull } from "../../src/lanes/domain/contract";
import { DomainLaneError } from "../src/lib/domain-client";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";
import { emptyPriceForm } from "../src/routes/prices/price-form";
import type { PriceFormValues } from "../src/routes/prices/price-form";
import {
	createFormDirty,
	deleteConfirmationTarget,
	editFormDirty,
	emptyProductForm,
	firstPriceFailure,
	productCreatePlan,
	productDeleteBlock,
	productFormFrom,
	productUpdatePatch,
} from "../src/routes/products/write-form";
import type { ProductFormValues } from "../src/routes/products/write-form";

const PRICE_ID = "price_40010000-000d-4000-8000-00000000a001";
const OTHER_PRICE_ID = "price_40010000-000d-4000-8000-00000000a002";

const PRODUCT: ProductFull = {
	id: "prod_40010000-000d-4000-8000-00000000b001",
	name: "Maasai shuka",
	description: "Hand-woven, 1.5 m",
	type: "good",
	active: true,
	defaultPrice: null,
	createdAt: "2026-09-01T09:00:00.000Z",
	images: [],
	url: "https://shop.test/shuka",
	shippable: true,
	packageDimensions: { height: 4, length: 30, weight: 450, width: 20.5 },
	tax: 16,
	marketingFeatures: [{ name: "Fair trade" }, { name: "Machine washable" }],
	metadata: { sku: "SHK-01", stock: 12 },
	updatedAt: null,
};

const named = (name: string): ProductFormValues => ({
	...emptyProductForm(),
	name,
});

const good = (
	dimensions: Partial<ProductFormValues["packageDimensions"]>,
): ProductFormValues => ({
	...named("Shuka"),
	type: "good",
	shippable: true,
	packageDimensions: {
		...emptyProductForm().packageDimensions,
		...dimensions,
	},
});

const FULL_DIMENSIONS = {
	height: "4",
	length: "30",
	weight: "450",
	width: "20.5",
};

describe("productCreatePlan without a price", () => {
	it("asks for a name rather than sending a nameless product", () => {
		expect(productCreatePlan(emptyProductForm())).toEqual({
			kind: "invalid",
			errors: { name: "Enter a product name" },
			priceErrors: {},
		});
	});

	it("trims, and leaves every empty box out of the body", () => {
		expect(productCreatePlan(named("  Shuka "))).toEqual({
			kind: "single",
			input: { name: "Shuka", type: "service", active: true },
		});
		expect(productCreatePlan({ ...named("Shuka"), tax: "   " })).toMatchObject({
			kind: "single",
			input: { name: "Shuka" },
		});
		expect(
			productCreatePlan({ ...named("Shuka"), tax: "   " }),
		).not.toHaveProperty("input.tax");
	});

	it("sends the tax rate as a number", () => {
		expect(productCreatePlan({ ...named("Shuka"), tax: " 16 " })).toMatchObject(
			{ kind: "single", input: { tax: 16 } },
		);
	});

	it("sends a fractional tax rate as a number", () => {
		expect(productCreatePlan({ ...named("Shuka"), tax: "7.5" })).toMatchObject({
			kind: "single",
			input: { tax: 7.5 },
		});
	});

	it.each(["-5", "101", "16.555", "abc", "16%", "1e1", "+16", "0x10"])(
		"refuses a tax rate of %j",
		(tax) => {
			expect(productCreatePlan({ ...named("Shuka"), tax })).toEqual({
				kind: "invalid",
				errors: {
					tax: "Enter a rate from 0 to 100 with at most two decimals, like 7.5",
				},
				priceErrors: {},
			});
		},
	);

	it("builds package dimensions for a good with all four set", () => {
		expect(productCreatePlan(good(FULL_DIMENSIONS))).toEqual({
			kind: "single",
			input: {
				name: "Shuka",
				type: "good",
				active: true,
				shippable: true,
				package_dimensions: {
					height: 4,
					length: 30,
					weight: 450,
					width: 20.5,
				},
			},
		});
	});

	it("names the one dimension missing from the other three", () => {
		expect(productCreatePlan(good({ ...FULL_DIMENSIONS, width: " " }))).toEqual(
			{
				kind: "invalid",
				errors: {
					packageDimensions: {
						width: "Enter a width, or clear the other dimensions",
					},
				},
				priceErrors: {},
			},
		);
	});

	it("refuses a dimension that is not above 0", () => {
		expect(
			productCreatePlan(good({ ...FULL_DIMENSIONS, weight: "0" })),
		).toEqual({
			kind: "invalid",
			errors: { packageDimensions: { weight: "Enter a weight above 0" } },
			priceErrors: {},
		});
	});

	it("sends no dimensions for a good whose four boxes are empty", () => {
		const verdict = productCreatePlan(good({}));
		expect(verdict).toMatchObject({ kind: "single" });
		expect(verdict).not.toHaveProperty("input.package_dimensions");
	});

	it("drops the shipping fields once a good becomes a service", () => {
		const verdict = productCreatePlan({
			...good(FULL_DIMENSIONS),
			type: "service",
		});
		expect(verdict).toEqual({
			kind: "single",
			input: { name: "Shuka", type: "service", active: true },
		});
	});

	it("does not ship a half-filled good once it becomes a service", () => {
		expect(
			productCreatePlan({
				...good({ height: "4" }),
				type: "service",
			}),
		).toMatchObject({ kind: "single" });
	});

	it("rejects a url that is not a full url", () => {
		expect(productCreatePlan({ ...named("Shuka"), url: "shop.test" })).toEqual({
			kind: "invalid",
			errors: { url: "Enter a full URL, starting with https://" },
			priceErrors: {},
		});
		expect(
			productCreatePlan({ ...named("Shuka"), url: " https://shop.test " }),
		).toMatchObject({ kind: "single", input: { url: "https://shop.test" } });
	});

	it("sends each marketing feature once typed, and skips empty ones", () => {
		expect(
			productCreatePlan({
				...named("Shuka"),
				marketingFeatures: [" Fair trade ", "", "  "],
			}),
		).toMatchObject({
			kind: "single",
			input: { marketing_features: [{ name: "Fair trade" }] },
		});
	});

	it("reports every problem at once, metadata rows included", () => {
		const rows = editMetadataRow(addMetadataRow([]), "0", { value: "x" });
		const verdict = productCreatePlan({
			...emptyProductForm(),
			tax: "-5",
			metadata: rows,
		});
		expect(verdict).toMatchObject({
			kind: "invalid",
			errors: {
				name: "Enter a product name",
				tax: "Enter a rate from 0 to 100 with at most two decimals, like 7.5",
				metadataRows: { "0": expect.any(String) },
			},
		});
	});

	it("sends metadata as the assembled bag", () => {
		const rows = editMetadataRow(addMetadataRow([]), "0", {
			key: "stock",
			value: "12",
		});
		expect(
			productCreatePlan({ ...named("Shuka"), metadata: rows }),
		).toMatchObject({ kind: "single", input: { metadata: { stock: 12 } } });
	});
});

describe("productCreatePlan with a first price", () => {
	const price = (patch: Partial<PriceFormValues>): PriceFormValues => ({
		...emptyPriceForm("KES"),
		...patch,
	});

	it("folds a Standard price into default_price_data, one call", () => {
		expect(
			productCreatePlan(named("Shuka"), price({ amount: "1,500.50" })),
		).toEqual({
			kind: "single",
			input: {
				name: "Shuka",
				type: "service",
				active: true,
				default_price_data: {
					unit_amount: 150_050,
					currency: "KES",
					type: "ONE_TIME",
					pricing_model: "FLAT",
					tax_behavior: "exclusive",
				},
			},
		});
	});

	it("carries a package price's quantity rule into default_price_data", () => {
		expect(
			productCreatePlan(
				named("Shuka"),
				price({ model: "PACKAGE", amount: "500", packageSize: "10" }),
			),
		).toMatchObject({
			kind: "single",
			input: {
				default_price_data: {
					unit_amount: 50_000,
					pricing_model: "PACKAGE",
					transform_quantity: { divide_by: 10, round: "UP" },
				},
			},
		});
	});

	it("creates a Graduated price after the product, as its live default", () => {
		const plan = productCreatePlan(
			named("Shuka"),
			price({
				model: "TIERED",
				active: false,
				makeDefault: false,
				tiers: [
					{ upTo: "100", unitAmount: "5", flatAmount: "" },
					{ upTo: "", unitAmount: "4", flatAmount: "" },
				],
			}),
		);
		expect(plan).toEqual({
			kind: "two-step",
			product: { name: "Shuka", type: "service", active: true },
			price: {
				currency: "KES",
				type: "ONE_TIME",
				pricing_model: "TIERED",
				tax_behavior: "exclusive",
				usage_aggregation: "SUM",
				tiers: [
					{ up_to: 100, unit_amount: 500, flat_amount: 0 },
					{ up_to: null, unit_amount: 400, flat_amount: 0 },
				],
				active: true,
				makeDefault: true,
			},
		});
	});

	it("creates nothing while the price is invalid, however valid the product", () => {
		expect(productCreatePlan(named("Shuka"), price({}))).toEqual({
			kind: "invalid",
			errors: {},
			priceErrors: { amount: "Enter an amount" },
		});
	});

	it("reports the product's and the price's problems together", () => {
		expect(productCreatePlan(emptyProductForm(), price({}))).toEqual({
			kind: "invalid",
			errors: { name: "Enter a product name" },
			priceErrors: { amount: "Enter an amount" },
		});
	});
});

describe("firstPriceFailure", () => {
	it("passes on the API's own sentence for a rejected price", () => {
		expect(
			firstPriceFailure(
				new DomainLaneError(
					"invalid_input",
					"tiers: up_to must increase from tier to tier.",
					400,
				),
			),
		).toBe("tiers: up_to must increase from tier to tier.");
	});

	it("speaks of the price alone when the instance refused the write", () => {
		const reason = firstPriceFailure(
			new DomainLaneError(
				"write_failed",
				"The instance refused this write.",
				502,
			),
		);
		expect(reason).toBe(
			"The instance refused the price. The connector's output has the reason.",
		);
		expect(reason).not.toMatch(/nothing was saved/iu);
	});

	it("says a refused tier table left the price archived, in the lane's words", () => {
		const reason = firstPriceFailure(
			new DomainLaneError(
				"write_failed",
				"the connector could not complete this write against the instance; the failure is in the connector's output. The new price was archived, so nothing is live.",
				500,
			),
		);
		expect(reason).toBe(
			"The connector could not complete this write against the instance; the failure is in the connector's output. The new price was archived, so nothing is live.",
		);
	});

	it("names the price to archive when archiving it after refused tiers failed too", () => {
		const reason = firstPriceFailure(
			new DomainLaneError(
				"write_failed",
				`the connector could not complete this write against the instance; the failure is in the connector's output. The half-created price ${PRICE_ID} could not be archived; archive it from its page.`,
				500,
			),
		);
		expect(reason).toBe(
			`The connector could not complete this write against the instance; the failure is in the connector's output. The half-created price ${PRICE_ID} could not be archived; archive it from its page.`,
		);
	});
});

describe("productFormFrom", () => {
	it("shows every stored value as the text of its box", () => {
		expect(productFormFrom(PRODUCT)).toEqual({
			name: "Maasai shuka",
			description: "Hand-woven, 1.5 m",
			type: "good",
			url: "https://shop.test/shuka",
			tax: "16",
			shippable: true,
			packageDimensions: {
				height: "4",
				length: "30",
				weight: "450",
				width: "20.5",
			},
			marketingFeatures: ["Fair trade", "Machine washable"],
			metadata: [
				{ id: "0", key: "sku", value: "SHK-01" },
				{ id: "1", key: "stock", value: "12" },
			],
		});
	});

	it("shows every absent value as an empty box", () => {
		expect(
			productFormFrom({
				...PRODUCT,
				description: null,
				type: null,
				url: null,
				shippable: null,
				packageDimensions: null,
				tax: null,
				marketingFeatures: [],
				metadata: null,
			}),
		).toEqual(named("Maasai shuka"));
	});
});

describe("productUpdatePatch", () => {
	const shown = productFormFrom(PRODUCT);

	it("is unchanged when nothing moved", () => {
		expect(productUpdatePatch(shown, shown, PRICE_ID, PRICE_ID)).toEqual({
			state: "unchanged",
		});
		expect(
			productUpdatePatch(
				shown,
				{ ...shown, name: " Maasai shuka " },
				null,
				null,
			),
		).toEqual({ state: "unchanged" });
	});

	it("sends only the fields the reader changed", () => {
		expect(
			productUpdatePatch(
				shown,
				{ ...shown, name: "Shuka", description: "Wool" },
				null,
				null,
			),
		).toEqual({
			state: "ready",
			input: { name: "Shuka", description: "Wool" },
		});
	});

	it("clears a url with null", () => {
		expect(
			productUpdatePatch(shown, { ...shown, url: " " }, null, null),
		).toEqual({ state: "ready", input: { url: null } });
	});

	it("clears a description with an empty string", () => {
		expect(
			productUpdatePatch(shown, { ...shown, description: "" }, null, null),
		).toEqual({ state: "ready", input: { description: "" } });
	});

	it("refuses to clear the name", () => {
		expect(
			productUpdatePatch(shown, { ...shown, name: "  " }, null, null),
		).toEqual({ state: "invalid", errors: { name: "Enter a product name" } });
	});

	it("clears package dimensions with null once all four are empty", () => {
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					packageDimensions: { height: "", length: "", weight: "", width: "" },
				},
				null,
				null,
			),
		).toEqual({ state: "ready", input: { package_dimensions: null } });
	});

	it("sends all four dimensions when one of them changed", () => {
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					packageDimensions: { ...shown.packageDimensions, weight: "500" },
				},
				null,
				null,
			),
		).toEqual({
			state: "ready",
			input: {
				package_dimensions: { height: 4, length: 30, weight: 500, width: 20.5 },
			},
		});
	});

	it("names a dimension the reader emptied while the others stay", () => {
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					packageDimensions: { ...shown.packageDimensions, height: "" },
				},
				null,
				null,
			),
		).toEqual({
			state: "invalid",
			errors: {
				packageDimensions: {
					height: "Enter a height, or clear the other dimensions",
				},
			},
		});
	});

	it("reports an empty dimension and a non-numeric one together", () => {
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					packageDimensions: {
						...shown.packageDimensions,
						height: "",
						width: "wide",
					},
				},
				null,
				null,
			),
		).toEqual({
			state: "invalid",
			errors: {
				packageDimensions: {
					height: "Enter a height, or clear the other dimensions",
					width: "Enter a width above 0",
				},
			},
		});
	});

	it("sends no shipping fields once a good becomes a service", () => {
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					type: "service",
					shippable: false,
					packageDimensions: { ...shown.packageDimensions, height: "" },
				},
				null,
				null,
			),
		).toEqual({ state: "ready", input: { type: "service" } });
	});

	it("sends the shipping fields once a service becomes a good", () => {
		const service = productFormFrom({
			...PRODUCT,
			type: "service",
			shippable: false,
			packageDimensions: null,
		});
		expect(
			productUpdatePatch(
				service,
				{
					...service,
					type: "good",
					shippable: true,
					packageDimensions: FULL_DIMENSIONS,
				},
				null,
				null,
			),
		).toEqual({
			state: "ready",
			input: {
				type: "good",
				shippable: true,
				package_dimensions: {
					height: 4,
					length: 30,
					weight: 450,
					width: 20.5,
				},
			},
		});
	});

	it("never sends tax, which the update api does not take", () => {
		expect(
			productUpdatePatch(shown, { ...shown, tax: "8" }, null, null),
		).toEqual({ state: "unchanged" });
	});

	it("sends the default price only when a different one was chosen", () => {
		expect(productUpdatePatch(shown, shown, PRICE_ID, OTHER_PRICE_ID)).toEqual({
			state: "ready",
			input: { default_price: OTHER_PRICE_ID },
		});
		expect(productUpdatePatch(shown, shown, null, PRICE_ID)).toEqual({
			state: "ready",
			input: { default_price: PRICE_ID },
		});
	});

	it("sends no default price when none was chosen", () => {
		expect(productUpdatePatch(shown, shown, PRICE_ID, null)).toEqual({
			state: "unchanged",
		});
	});

	it("sends the whole feature list when any feature changed", () => {
		expect(
			productUpdatePatch(
				shown,
				{ ...shown, marketingFeatures: ["Fair trade", ""] },
				null,
				null,
			),
		).toEqual({
			state: "ready",
			input: { marketing_features: [{ name: "Fair trade" }] },
		});
	});

	it("leaves an unchanged metadata bag out and sends a changed one whole", () => {
		expect(
			productUpdatePatch(
				shown,
				{ ...shown, metadata: [...shown.metadata].reverse() },
				null,
				null,
			),
		).toEqual({ state: "unchanged" });
		expect(
			productUpdatePatch(
				shown,
				{
					...shown,
					metadata: editMetadataRow(shown.metadata, "1", { value: "11" }),
				},
				null,
				null,
			),
		).toEqual({
			state: "ready",
			input: { metadata: { sku: "SHK-01", stock: 11 } },
		});
	});
});

describe("createFormDirty", () => {
	it("is clean for an untouched form and for stray whitespace", () => {
		expect(createFormDirty(emptyProductForm())).toBe(false);
		expect(
			createFormDirty({
				...emptyProductForm(),
				name: "  ",
				marketingFeatures: [" "],
				metadata: addMetadataRow([]),
			}),
		).toBe(false);
	});

	it("is dirty once anything was typed or chosen", () => {
		expect(createFormDirty(named("Shuka"))).toBe(true);
		expect(createFormDirty({ ...emptyProductForm(), tax: "16" })).toBe(true);
		expect(createFormDirty({ ...emptyProductForm(), type: "good" })).toBe(true);
	});
});

describe("editFormDirty", () => {
	const shown = productFormFrom(PRODUCT);

	it("is clean while the form still says what it was opened with", () => {
		expect(editFormDirty(shown, shown, PRICE_ID, PRICE_ID)).toBe(false);
		expect(
			editFormDirty(shown, { ...shown, url: `${shown.url} ` }, null, null),
		).toBe(false);
	});

	it("is dirty after a field edit or a new default price", () => {
		expect(
			editFormDirty(shown, { ...shown, shippable: false }, null, null),
		).toBe(true);
		expect(editFormDirty(shown, shown, PRICE_ID, OTHER_PRICE_ID)).toBe(true);
	});
});

describe("deleteConfirmationTarget", () => {
	it("asks for the product name", () => {
		expect(deleteConfirmationTarget(PRODUCT)).toBe("Maasai shuka");
	});
});

describe("productDeleteBlock", () => {
	it("blocks an active product that still has an active price", () => {
		expect(
			productDeleteBlock({ active: true }, [
				{ active: false },
				{ active: true },
			]),
		).toBe("archive the product first");
	});

	it("allows an archived product whatever its prices", () => {
		expect(productDeleteBlock({ active: false }, [{ active: true }])).toBe(
			null,
		);
	});

	it("allows an active product with no active price", () => {
		expect(productDeleteBlock({ active: true }, [])).toBe(null);
		expect(productDeleteBlock({ active: true }, [{ active: false }])).toBe(
			null,
		);
	});
});
