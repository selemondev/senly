import { SubscriptionStatus } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { sessionDiscountRefs } from "@/core/discounts/stored-stack";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

type Adapter = DBAdapter | DBTransactionAdapter;

const trialing = {
	field: "status",
	value: SubscriptionStatus.TRIALING,
} as const;

export const countDiscountTrialHolders = async (
	adapter: Adapter,
	discountId: string,
	customerId?: string,
): Promise<number> => {
	const { count } = getAdapterOperations(adapter);
	const id = stripPrefix(discountId);
	const owner = customerId
		? [{ field: "customer_id", value: stripPrefix(customerId) }]
		: [];
	return (
		(await count("subscriptions", [
			{ field: "discount_id", value: id },
			trialing,
			...owner,
		])) +
		(await count("subscriptions", [
			{
				field: "additional_discount_ids",
				value: id,
				operator: "jsonb_contains",
			},
			trialing,
			...owner,
		]))
	);
};

export const countCodeTrialHolders = async (
	adapter: Adapter,
	discountId: string,
	discountCodeId: string,
): Promise<number> => {
	const { findAll } = getAdapterOperations(adapter);
	const id = stripPrefix(discountId);
	const codeId = stripPrefix(discountCodeId);
	const subscriptionIds = [
		...new Set(
			[
				...(await findAll("subscriptions", [
					{ field: "discount_id", value: id },
					trialing,
				])),
				...(await findAll("subscriptions", [
					{
						field: "additional_discount_ids",
						value: id,
						operator: "jsonb_contains",
					},
					trialing,
				])),
			].map((subscription) => subscription.id),
		),
	];
	if (subscriptionIds.length === 0) return 0;
	const sessions = await findAll("checkout_sessions", [
		{ field: "subscription_id", value: subscriptionIds, operator: "in" },
	]);
	return new Set(
		sessions.flatMap((session) =>
			session.subscription_id &&
			sessionDiscountRefs(session).some(
				(ref) =>
					ref.discount_code_id !== null &&
					stripPrefix(ref.discount_code_id) === codeId,
			)
				? [session.subscription_id]
				: [],
		),
	).size;
};

export const checkoutCodeForSubscriptionDiscount = async (
	adapter: Adapter,
	subscriptionId: string,
	discountId: string,
): Promise<string | null> => {
	const session = await getAdapterOperations(adapter).findOne(
		"checkout_sessions",
		[{ field: "subscription_id", value: stripPrefix(subscriptionId) }],
	);
	if (!session) return null;
	const id = stripPrefix(discountId);
	const ref = sessionDiscountRefs(session).find(
		(entry) => stripPrefix(entry.discount_id) === id,
	);
	return ref?.discount_code_id ? stripPrefix(ref.discount_code_id) : null;
};
