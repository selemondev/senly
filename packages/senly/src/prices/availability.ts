import { ApiError } from "@senly/errors";

import type { Where } from "@/core/types/db/adapter";
import type { DbPrice } from "@/core/types/db/schema/db";

export type PriceAvailability = "available" | "archived" | "inactive";

export type SaleAvailability = PriceAvailability | "product_inactive";

type AvailabilityPrice =
	| DbPrice
	| { active: boolean; archived_at: Date | number | null };

export const priceAvailability = (
	price: AvailabilityPrice,
): PriceAvailability => {
	if (price.archived_at) return "archived";
	return price.active ? "available" : "inactive";
};

export const saleAvailability = (
	price: AvailabilityPrice,
	product: { active: boolean } | null,
): SaleAvailability => {
	const availability = priceAvailability(price);
	if (availability !== "available") return availability;
	return product?.active ? "available" : "product_inactive";
};

export const productNotActiveError = (productId: string): ApiError =>
	new ApiError(
		`Product '${productId}' is not active`,
		"PRODUCT_NOT_ACTIVE",
		400,
	);

export const priceNotActiveError = (priceId: string): ApiError =>
	new ApiError(`Price '${priceId}' is not active`, "PRICE_NOT_ACTIVE", 400);

export const refuseUnsellablePrice = async (
	internalAdapter: {
		findProductById(product_id: string): Promise<{ active: boolean } | null>;
	},
	priceId: string,
	price: AvailabilityPrice & { product_id: string },
): Promise<void> => {
	const availability = saleAvailability(
		price,
		await internalAdapter.findProductById(price.product_id),
	);
	if (availability === "available") return;
	if (availability === "product_inactive") {
		throw productNotActiveError(price.product_id);
	}
	throw priceNotActiveError(priceId);
};

export const availablePriceWhere: readonly Where[] = [
	{ field: "archived_at", value: null },
	{ field: "active", value: true },
];
