import { describe, expect, it } from "vitest";

import type { ProductFull } from "../../src/lanes/domain/contract";
import {
	addMetadataRow,
	editMetadataRow,
} from "../src/routes/customers/write-form";
import {
	createFormDirty,
	deleteConfirmationTarget,
	editFormDirty,
	emptyProductForm,
	productFormFrom,
	productUpdatePatch,
	validateProductCreate,
} from "../src/routes/products/write-form";
import type { ProductFormValues } from "../src/routes/products/write-form";

const PRICE_ID = "price_40010000-000d-4000-8000-00000000a001";
const OTHER_PRICE_ID = "price_40010000-000d-4000-8000-00000000a002";

/** A shippable good with every optional field set, as the detail read has it. */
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

describe("validateProductCreate", () => {
	it("asks for a name rather than sending a nameless product", () => {
		expect(validateProductCreate(emptyProductForm())).toEqual({
			state: "invalid",
			errors: { name: "Enter a product name" },
		});
	});

	it("trims, and leaves every empty box out of the body", () => {
		// `Number("")` is 0, so an empty tax or dimension box that reached the
		// body would be a real, wrong value rather than an absent one.
		expect(validateProductCreate(named("  Shuka "))).toEqual({
			state: "ready",
			input: { name: "Shuka", type: "service", active: true },
		});
		expect(
			validateProductCreate({ ...named("Shuka"), tax: "   " }),
		).toMatchObject({ state: "ready", input: { name: "Shuka" } });
		expect(
			validateProductCreate({ ...named("Shuka"), tax: "   " }),
		).not.toHaveProperty("input.tax");
	});

	it("sends the tax rate as a number", () => {
		expect(
			validateProductCreate({ ...named("Shuka"), tax: " 16 " }),
		).toMatchObject({ state: "ready", input: { tax: 16 } });
	});

	it.each(["0", "-5", "abc", "16%"])("refuses a tax rate of %j", (tax) => {
		expect(validateProductCreate({ ...named("Shuka"), tax })).toEqual({
			state: "invalid",
			errors: { tax: "Enter a tax rate above 0" },
		});
	});

	it("builds package dimensions for a good with all four set", () => {
		expect(validateProductCreate(good(FULL_DIMENSIONS))).toEqual({
			state: "ready",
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
		expect(
			validateProductCreate(good({ ...FULL_DIMENSIONS, width: " " })),
		).toEqual({
			state: "invalid",
			errors: {
				packageDimensions: {
					width: "Enter a width, or clear the other dimensions",
				},
			},
		});
	});

	it("refuses a dimension that is not above 0", () => {
		expect(
			validateProductCreate(good({ ...FULL_DIMENSIONS, weight: "0" })),
		).toEqual({
			state: "invalid",
			errors: { packageDimensions: { weight: "Enter a weight above 0" } },
		});
	});

	it("sends no dimensions for a good whose four boxes are empty", () => {
		const verdict = validateProductCreate(good({}));
		expect(verdict).toMatchObject({ state: "ready" });
		expect(verdict).not.toHaveProperty("input.package_dimensions");
	});

	it("drops the shipping fields once a good becomes a service", () => {
		// The boxes keep what was typed, so switching back restores it, but a
		// service has nothing to ship and the body must not say otherwise.
		const verdict = validateProductCreate({
			...good(FULL_DIMENSIONS),
			type: "service",
		});
		expect(verdict).toEqual({
			state: "ready",
			input: { name: "Shuka", type: "service", active: true },
		});
	});

	it("does not ship a half-filled good once it becomes a service", () => {
		expect(
			validateProductCreate({
				...good({ height: "4" }),
				type: "service",
			}),
		).toMatchObject({ state: "ready" });
	});

	it("rejects a url that is not a full url", () => {
		expect(
			validateProductCreate({ ...named("Shuka"), url: "shop.test" }),
		).toEqual({
			state: "invalid",
			errors: { url: "Enter a full URL, starting with https://" },
		});
		expect(
			validateProductCreate({ ...named("Shuka"), url: " https://shop.test " }),
		).toMatchObject({ state: "ready", input: { url: "https://shop.test" } });
	});

	it("sends each marketing feature once typed, and skips empty ones", () => {
		expect(
			validateProductCreate({
				...named("Shuka"),
				marketingFeatures: [" Fair trade ", "", "  "],
			}),
		).toMatchObject({
			state: "ready",
			input: { marketing_features: [{ name: "Fair trade" }] },
		});
	});

	it("reports every problem at once, metadata rows included", () => {
		const rows = editMetadataRow(addMetadataRow([]), "0", { value: "x" });
		const verdict = validateProductCreate({
			...emptyProductForm(),
			tax: "0",
			metadata: rows,
		});
		expect(verdict).toMatchObject({
			state: "invalid",
			errors: {
				name: "Enter a product name",
				tax: "Enter a tax rate above 0",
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
			validateProductCreate({ ...named("Shuka"), metadata: rows }),
		).toMatchObject({ state: "ready", input: { metadata: { stock: 12 } } });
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
		// `default_price` is not nullable, so an empty choice cannot unset the
		// product's default and must not read as an edit.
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
