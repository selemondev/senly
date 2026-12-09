import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import {
	priceAvailability,
	refuseUnsellablePrice,
	saleAvailability,
} from "@/core/prices/availability";

describe("priceAvailability", () => {
	test("archived wins over inactive", () => {
		expect(priceAvailability({ active: true, archived_at: null })).toBe(
			"available",
		);
		expect(priceAvailability({ active: false, archived_at: null })).toBe(
			"inactive",
		);
		expect(
			priceAvailability({
				active: false,
				archived_at: new Date("2026-05-01T12:00:00.000Z"),
			}),
		).toBe("archived");
		expect(
			priceAvailability({ active: true, archived_at: 1_700_000_000 }),
		).toBe("archived");
	});
});

describe("saleAvailability", () => {
	const sellable = { active: true, archived_at: null };

	test("an active price of an active product is available", () => {
		expect(saleAvailability(sellable, { active: true })).toBe("available");
	});

	test("an active price of an inactive or missing product is not for sale", () => {
		expect(saleAvailability(sellable, { active: false })).toBe(
			"product_inactive",
		);
		expect(saleAvailability(sellable, null)).toBe("product_inactive");
	});

	test("the price's own state wins over the product's", () => {
		expect(
			saleAvailability({ active: false, archived_at: null }, { active: false }),
		).toBe("inactive");
		expect(
			saleAvailability({ active: true, archived_at: 1_700_000_000 }, null),
		).toBe("archived");
	});
});

describe("refuseUnsellablePrice", () => {
	const price = {
		active: true,
		archived_at: null,
		product_id: "prod_01923f3a-7c2e-7000-8000-000000000001",
	};
	const adapter = (product: { active: boolean } | null) => ({
		findProductById: async () => product,
	});
	const refusal = async (operation: Promise<void>) => {
		try {
			await operation;
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			return error;
		}
		throw new Error("Expected ApiError");
	};

	test("passes a sellable price", async () => {
		await expect(
			refuseUnsellablePrice(adapter({ active: true }), "price_1", price),
		).resolves.toBeUndefined();
	});

	test("refuses a price of an inactive product with PRODUCT_NOT_ACTIVE", async () => {
		const error = await refusal(
			refuseUnsellablePrice(adapter({ active: false }), "price_1", price),
		);
		expect(error.errorCode).toBe("PRODUCT_NOT_ACTIVE");
		expect(error.statusCode).toBe(400);
		expect(error.message).toBe(`Product '${price.product_id}' is not active`);
	});

	test("refuses an inactive price with PRICE_NOT_ACTIVE", async () => {
		const error = await refusal(
			refuseUnsellablePrice(adapter({ active: true }), "price_1", {
				...price,
				active: false,
			}),
		);
		expect(error.errorCode).toBe("PRICE_NOT_ACTIVE");
		expect(error.statusCode).toBe(400);
		expect(error.message).toBe("Price 'price_1' is not active");
	});
});
