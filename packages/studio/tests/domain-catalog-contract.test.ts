/**
 * The catalog additions to the domain lane's wire contract, as pure zod:
 * the product id shape, the products and prices list queries' round-trips,
 * the SDK write schema the product form validates against, and the one
 * Studio-owned write input — the price create with its tier table. No
 * database sits behind these — they pin the shapes every route and page
 * compiles against.
 */
import { describe, expect, it } from "vitest";

import {
	decodePriceListQuery,
	decodeProductListQuery,
	encodePriceListQuery,
	encodeProductListQuery,
	priceCreateInputSchema,
	priceCreateResultSchema,
	productCreateInputSchema,
	productIdSchema,
} from "../src/lanes/domain/contract";
import { DOMAIN_ERROR_STATUS } from "../src/lanes/domain/errors";

const PRODUCT_ID = "prod_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_PRODUCT_ID = "prod_fedcba98-7654-3210-fedc-ba9876543210";

describe("productIdSchema", () => {
	it("accepts the prod_ prefix around a uuid", () => {
		expect(productIdSchema.safeParse(PRODUCT_ID).success).toBe(true);
	});

	it("refuses another resource's prefix and a bare uuid", () => {
		expect(
			productIdSchema.safeParse("price_01234567-89ab-cdef-0123-456789abcdef")
				.success,
		).toBe(false);
		expect(
			productIdSchema.safeParse("01234567-89ab-cdef-0123-456789abcdef").success,
		).toBe(false);
	});
});

describe("product list query", () => {
	it("decodes active as a boolean and trims the search term", () => {
		const parsed = decodeProductListQuery(
			new URLSearchParams("active=false&search=%20kit%20"),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual({ active: false, search: "kit", limit: 25 });
	});

	it("refuses both cursors at once", () => {
		const parsed = decodeProductListQuery(
			new URLSearchParams(
				`starting_after=${PRODUCT_ID}&ending_before=${OTHER_PRODUCT_ID}`,
			),
		);
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});

	it("round-trips every field through encode and decode", () => {
		const query = {
			limit: 50,
			endingBefore: PRODUCT_ID,
			active: true,
			search: "kit",
		};
		const parsed = decodeProductListQuery(
			new URLSearchParams(encodeProductListQuery(query)),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual(query);
	});
});

describe("product writes and errors", () => {
	it("validates a create with the SDK's own schema", () => {
		expect(productCreateInputSchema.safeParse({ name: "" }).success).toBe(
			false,
		);
	});

	it("answers an unknown product with 404", () => {
		expect(DOMAIN_ERROR_STATUS.unknown_product).toBe(404);
	});
});

const PRICE_ID = "price_01234567-89ab-cdef-0123-456789abcdef";
const TIERS = [
	{ up_to: 10, unit_amount: 500 },
	{ up_to: null, unit_amount: 400, flat_amount: 100 },
];
const TIERS_MESSAGE =
	"Graduated and volume prices need a tier table; other models take none.";

/** A create the SDK's own refinements accept for `model`, tiers aside. */
const priceCreate = (model: "FLAT" | "TIERED" | "VOLUME") => ({
	product_id: PRODUCT_ID,
	pricing_model: model,
	...(model === "FLAT" ? { unit_amount: 1500 } : { usage_aggregation: "SUM" }),
});

const messages = (input: unknown): string[] =>
	priceCreateInputSchema
		.safeParse(input)
		.error?.issues.map((issue) => issue.message) ?? [];

describe("priceCreateInputSchema", () => {
	it("requires a tier table for the graduated and volume models", () => {
		expect(messages(priceCreate("TIERED"))).toEqual([TIERS_MESSAGE]);
		expect(messages(priceCreate("VOLUME"))).toEqual([TIERS_MESSAGE]);
		expect(messages({ ...priceCreate("TIERED"), tiers: TIERS })).toEqual([]);
	});

	it("refuses a tier table on every other model", () => {
		expect(messages({ ...priceCreate("FLAT"), tiers: TIERS })).toEqual([
			TIERS_MESSAGE,
		]);
		expect(messages(priceCreate("FLAT"))).toEqual([]);
	});

	it("keeps the SDK's own refinements", () => {
		expect(
			messages({ ...priceCreate("TIERED"), tiers: TIERS, unit_amount: 100 }),
		).toEqual([
			"unit_amount not allowed for TIERED/VOLUME models (use price tiers)",
		]);
	});

	it("carries makeDefault and the tiers' SDK defaults through", () => {
		const parsed = priceCreateInputSchema.parse({
			...priceCreate("VOLUME"),
			tiers: TIERS,
			makeDefault: true,
		});
		expect(parsed.makeDefault).toBe(true);
		expect(parsed.tiers?.[0]?.flat_amount).toBe(0);
	});
});

describe("price list query", () => {
	it("round-trips every field through encode and decode", () => {
		const query = {
			limit: 10,
			startingAfter: PRICE_ID,
			product: PRODUCT_ID,
			status: "archived" as const,
			type: "RECURRING" as const,
			model: "PACKAGE" as const,
		};
		const encoded = encodePriceListQuery(query);
		expect(new URLSearchParams(encoded).get("product")).toBe(PRODUCT_ID);
		const parsed = decodePriceListQuery(new URLSearchParams(encoded));
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual(query);
	});

	it("refuses a status outside the three it names", () => {
		expect(
			decodePriceListQuery(new URLSearchParams("status=deleted")).success,
		).toBe(false);
	});
});

describe("price create result and errors", () => {
	it("parses both the created price and the partial failure", () => {
		const price = {
			id: PRICE_ID,
			productId: PRODUCT_ID,
			unitAmount: null,
			currency: "KES",
			type: "ONE_TIME",
			model: "TIERED",
			billingInterval: null,
			billingIntervalCount: null,
			active: true,
			archivedAt: null,
			isDefault: false,
			createdAt: "2026-09-23T00:00:00.000Z",
		};
		expect(priceCreateResultSchema.parse({ price })).toEqual({ price });

		const partial = {
			priceId: PRICE_ID,
			failedStep: "make_default",
			message: "The price exists but is not the default.",
		};
		expect(priceCreateResultSchema.parse({ partial })).toEqual({ partial });
		expect(
			priceCreateResultSchema.safeParse({
				partial: { ...partial, failedStep: "tiers" },
			}).success,
		).toBe(false);
	});

	it("answers an unknown price with 404", () => {
		expect(DOMAIN_ERROR_STATUS.unknown_price).toBe(404);
	});
});
