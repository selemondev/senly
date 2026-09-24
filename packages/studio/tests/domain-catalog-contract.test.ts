/**
 * The catalog additions to the domain lane's wire contract, as pure zod:
 * the product id shape, the products list query's round-trip, and the SDK
 * write schema the create form validates against. No database sits behind
 * these — they pin the shapes every route and page compiles against.
 */
import { describe, expect, it } from "vitest";

import {
	decodeProductListQuery,
	encodeProductListQuery,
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
