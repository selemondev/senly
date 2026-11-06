import { ApiError } from "@senly/errors";

import { nowUnix } from "@/core/context/clock";
import type { DiscountResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

export const assertDiscountAttachable = async (
	internalAdapter: Pick<
		InternalAdapter,
		"countDiscountRedemptions" | "listDiscountRedemptions"
	>,
	discount: DiscountResponse,
	customerId: string,
	subscriptionId?: string,
): Promise<void> => {
	const now = nowUnix();
	if (discount.starts_at !== null && discount.starts_at > now) {
		throw new ApiError(
			`Discount '${discount.id}' starts at ${new Date(discount.starts_at * 1000).toISOString()} and cannot be attached before then`,
			"DISCOUNT_NOT_STARTED",
			400,
			{ param: "discount_id", starts_at: discount.starts_at },
		);
	}
	if (discount.expires_at !== null && discount.expires_at <= now) {
		throw new ApiError(
			`Discount '${discount.id}' expired at ${new Date(discount.expires_at * 1000).toISOString()}`,
			"DISCOUNT_EXPIRED",
			400,
			{ param: "discount_id", expires_at: discount.expires_at },
		);
	}
	if (subscriptionId) {
		const held = await internalAdapter.listDiscountRedemptions(
			1,
			undefined,
			undefined,
			{
				discount_id: discount.id,
				customer_id: customerId,
				subscription_id: subscriptionId,
			},
		);
		if (held.data.length > 0) return;
	}
	if (
		discount.max_uses !== null &&
		discount.times_redeemed >= discount.max_uses
	) {
		throw new ApiError(
			`Discount '${discount.id}' has reached its maximum of ${discount.max_uses} redemptions`,
			"DISCOUNT_MAX_USES_REACHED",
			400,
			{ param: "discount_id", max_uses: discount.max_uses },
		);
	}
	const customerRedemptions = await internalAdapter.countDiscountRedemptions(
		discount.id,
		customerId,
	);
	if (customerRedemptions >= discount.max_uses_per_customer) {
		throw new ApiError(
			`Customer '${customerId}' has reached the maximum of ${discount.max_uses_per_customer} redemptions of discount '${discount.id}'`,
			"DISCOUNT_CUSTOMER_LIMIT_REACHED",
			400,
			{
				param: "discount_id",
				max_uses_per_customer: discount.max_uses_per_customer,
			},
		);
	}
};
