import { ApiError } from "@senly/errors";

import { now, realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { discountResponseAvailability } from "@/core/discounts/availability";
import { countDiscountTrialHolders } from "@/core/discounts/trial-holds";
import type { DiscountResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export const assertDiscountAttachable = async (
	internalAdapter: Pick<
		InternalAdapter,
		"countDiscountRedemptions" | "listDiscountRedemptions"
	>,
	discount: DiscountResponse,
	customerId: string,
	held: {
		subscriptionId?: string;
		customerTrialHolds?: number;
		ownedRedemptions?: number;
	} = {},
): Promise<void> => {
	const availability = discountResponseAvailability(discount, now());
	if (availability === "inactive") {
		throw new ApiError(
			`Discount '${discount.id}' is not active`,
			"DISCOUNT_NOT_ACTIVE",
			400,
			{ param: "discount_id" },
		);
	}
	if (availability === "not_started") {
		throw new ApiError(
			`Discount '${discount.id}' starts at ${new Date((discount.starts_at ?? 0) * 1000).toISOString()} and cannot be attached before then`,
			"DISCOUNT_NOT_STARTED",
			400,
			{ param: "discount_id", starts_at: discount.starts_at },
		);
	}
	if (availability === "expired") {
		throw new ApiError(
			`Discount '${discount.id}' expired at ${new Date((discount.expires_at ?? 0) * 1000).toISOString()}`,
			"DISCOUNT_EXPIRED",
			400,
			{ param: "discount_id", expires_at: discount.expires_at },
		);
	}
	if (held.subscriptionId) {
		const redeemed = await internalAdapter.listDiscountRedemptions(
			1,
			undefined,
			undefined,
			{
				discount_id: discount.id,
				customer_id: customerId,
				subscription_id: held.subscriptionId,
			},
		);
		if (redeemed.data.length > 0) return;
	}
	if (availability === "used_up") {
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
	if (
		Math.max(0, customerRedemptions - (held.ownedRedemptions ?? 0)) +
			(held.customerTrialHolds ?? 0) >=
		discount.max_uses_per_customer
	) {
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

export const lockAttachableDiscount = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: Pick<
		InternalAdapter,
		"findDiscountById" | "countDiscountRedemptions" | "listDiscountRedemptions"
	>,
	discountId: string,
	customerId: string,
	options: { subscriptionId?: string } = {},
): Promise<void> => {
	await getAdapterOperations(adapter).update(
		"discounts",
		[{ field: "id", value: stripPrefix(discountId) }],
		{ updated_at: realClock.now() },
	);
	const discount = await internalAdapter.findDiscountById(discountId);
	if (!discount) {
		throw new ApiError(
			`Discount '${discountId}' not found`,
			"DISCOUNT_NOT_FOUND",
			404,
		);
	}
	const heldInTrial = await countDiscountTrialHolders(adapter, discountId, {
		exceptSubscriptionId: options.subscriptionId,
	});
	await assertDiscountAttachable(
		internalAdapter,
		{ ...discount, times_redeemed: discount.times_redeemed + heldInTrial },
		customerId,
		{
			subscriptionId: options.subscriptionId,
			customerTrialHolds: await countDiscountTrialHolders(adapter, discountId, {
				customerId,
				exceptSubscriptionId: options.subscriptionId,
			}),
		},
	);
};
