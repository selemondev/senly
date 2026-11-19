import { SubscriptionStatus } from "@senly/shared";
import * as z from "zod";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { sessionDiscountRefs } from "@/core/discounts/stored-stack";
import type {
	DBAdapter,
	DBTransactionAdapter,
	Where,
} from "@/core/types/db/adapter";

type Adapter = DBAdapter | DBTransactionAdapter;

type SubscriptionLink = { id: string; metadata?: unknown };

const checkoutLinkSchema = z.object({ checkout_session_id: z.string() });

export type TrialHoldScope = {
	customerId?: string;
	exceptSubscriptionId?: string | null;
};

const holderFilters = (
	discountId: string,
	scope: TrialHoldScope,
): Where[][] => {
	const id = stripPrefix(discountId);
	const shared: Where[] = [
		{ field: "status", value: SubscriptionStatus.TRIALING },
		...(scope.customerId
			? [{ field: "customer_id", value: stripPrefix(scope.customerId) }]
			: []),
		...(scope.exceptSubscriptionId
			? [
					{
						field: "id",
						value: stripPrefix(scope.exceptSubscriptionId),
						operator: "ne" as const,
					},
				]
			: []),
	];
	return [
		[{ field: "discount_id", value: id }, ...shared],
		[
			{
				field: "additional_discount_ids",
				value: id,
				operator: "jsonb_contains",
			},
			...shared,
		],
	];
};

const linkedCheckoutSessionId = (
	subscription: SubscriptionLink,
): string | null => {
	const link = checkoutLinkSchema.safeParse(subscription.metadata);
	return link.success ? stripPrefix(link.data.checkout_session_id) : null;
};

export const countDiscountTrialHolders = async (
	adapter: Adapter,
	discountId: string,
	scope: TrialHoldScope = {},
): Promise<number> => {
	const { count } = getAdapterOperations(adapter);
	let total = 0;
	for (const where of holderFilters(discountId, scope)) {
		total += await count("subscriptions", where);
	}
	return total;
};

export const countCodeTrialHolders = async (
	adapter: Adapter,
	discountId: string,
	discountCodeId: string,
	exceptSubscriptionId?: string | null,
): Promise<number> => {
	const { findAll } = getAdapterOperations(adapter);
	const codeId = stripPrefix(discountCodeId);
	const holders = new Map<string, SubscriptionLink>();
	for (const where of holderFilters(discountId, { exceptSubscriptionId })) {
		for (const subscription of await findAll("subscriptions", where)) {
			holders.set(subscription.id, {
				id: subscription.id,
				metadata: subscription.metadata,
			});
		}
	}
	const sessionIds = [...holders.values()].flatMap((subscription) => {
		const sessionId = linkedCheckoutSessionId(subscription);
		return sessionId ? [sessionId] : [];
	});
	if (sessionIds.length === 0) return 0;
	const sessions = await findAll("checkout_sessions", [
		{ field: "id", value: sessionIds, operator: "in" },
	]);
	return sessions.filter(
		(session) =>
			session.subscription_id !== null &&
			holders.has(session.subscription_id) &&
			sessionDiscountRefs(session).some(
				(ref) =>
					ref.discount_code_id !== null &&
					stripPrefix(ref.discount_code_id) === codeId,
			),
	).length;
};

export const checkoutCodeForSubscriptionDiscount = async (
	adapter: Adapter,
	subscription: SubscriptionLink,
	discountId: string,
): Promise<string | null> => {
	const sessionId = linkedCheckoutSessionId(subscription);
	if (!sessionId) return null;
	const session = await getAdapterOperations(adapter).findOne(
		"checkout_sessions",
		[{ field: "id", value: sessionId }],
	);
	if (!session || session.subscription_id !== subscription.id) return null;
	const id = stripPrefix(discountId);
	const ref = sessionDiscountRefs(session).find(
		(entry) => stripPrefix(entry.discount_id) === id,
	);
	return ref?.discount_code_id ? stripPrefix(ref.discount_code_id) : null;
};
