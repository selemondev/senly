import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";

import { now, realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { discountResponseAvailability } from "@/core/discounts/availability";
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
	subscriptionId?: string,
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

export const lockAttachableDiscount = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: Pick<
		InternalAdapter,
		"findDiscountById" | "countDiscountRedemptions" | "listDiscountRedemptions"
	>,
	discountId: string,
	customerId: string,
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
	const { count } = getAdapterOperations(adapter);
	const id = stripPrefix(discountId);
	const trialing = { field: "status", value: SubscriptionStatus.TRIALING };
	const heldInTrial =
		(await count("subscriptions", [
			{ field: "discount_id", value: id },
			trialing,
		])) +
		(await count("subscriptions", [
			{
				field: "additional_discount_ids",
				value: id,
				operator: "jsonb_contains",
			},
			trialing,
		]));
	await assertDiscountAttachable(
		internalAdapter,
		{ ...discount, times_redeemed: discount.times_redeemed + heldInTrial },
		customerId,
	);
};
