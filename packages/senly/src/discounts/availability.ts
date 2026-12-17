import type { DiscountResponse } from "@/core/schemas";
import type { DbDiscount } from "@/core/types/db/schema/db";

export type DiscountAvailability =
	| "available"
	| "inactive"
	| "deleted"
	| "not_started"
	| "expired"
	| "used_up";

export const discountAvailability = (
	discount: DbDiscount,
	at: Date,
	timesRedeemed?: number,
): DiscountAvailability => {
	if (!discount.active) return "inactive";
	if (discount.deleted) return "deleted";
	const atMs = at.getTime();
	if (discount.starts_at && discount.starts_at.getTime() > atMs) {
		return "not_started";
	}
	if (discount.expires_at && discount.expires_at.getTime() <= atMs) {
		return "expired";
	}
	if (
		timesRedeemed !== undefined &&
		discount.max_uses !== null &&
		timesRedeemed >= discount.max_uses
	) {
		return "used_up";
	}
	return "available";
};

export const discountResponseAvailability = (
	discount: Pick<
		DiscountResponse,
		"active" | "starts_at" | "expires_at" | "max_uses" | "times_redeemed"
	>,
	at: Date,
): DiscountAvailability =>
	discountAvailability(
		{
			active: discount.active,
			deleted: false,
			starts_at:
				discount.starts_at === null
					? null
					: new Date(discount.starts_at * 1000),
			expires_at:
				discount.expires_at === null
					? null
					: new Date(discount.expires_at * 1000),
			max_uses: discount.max_uses,
		},
		at,
		discount.times_redeemed,
	);
