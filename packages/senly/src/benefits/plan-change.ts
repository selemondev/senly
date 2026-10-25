import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";

import {
	grantBenefitsForPurchase,
	revokeBenefitsForSubscriptionBenefits,
} from "./grant-service";

type GrantContext = PaymentContext & { requestId?: string };

// Grant and revoke run after the read commits: grantBenefitsForPurchase marks failures FAILED outside a transaction.
export const syncSubscriptionBenefits = async (
	ctx: GrantContext,
	input: { customerId: string; subscriptionId: string },
): Promise<void> => {
	const { carried, grantable, live } = await runWithTransaction(
		ctx.adapter,
		async () => {
			await ctx.internalAdapter.lockSubscription(input.subscriptionId);
			const carried = await ctx.internalAdapter.findCarriedBenefitIds(
				input.subscriptionId,
			);
			const grantable = (
				await ctx.internalAdapter.findBenefitsByIds(carried)
			).filter((benefit) => benefit.active);
			const live = await ctx.internalAdapter.findGrantedBenefitGrantsForScope(
				input.customerId,
				input.subscriptionId,
			);
			return { carried, grantable, live };
		},
	);

	// Inactive benefits stay carried, so they keep existing grants, but only active ones are granted anew.
	const carriedIds = new Set(carried.map(stripPrefix));
	const liveIds = new Set(live.map((grant) => stripPrefix(grant.benefit_id)));
	const toGrant = grantable
		.map((benefit) => benefit.id)
		.filter((id) => !liveIds.has(stripPrefix(id)));
	const toRevoke = [
		...new Set(
			live
				.filter((grant) => !carriedIds.has(stripPrefix(grant.benefit_id)))
				.map((grant) => grant.benefit_id),
		),
	];

	if (toGrant.length > 0) {
		await grantBenefitsForPurchase(ctx, {
			customerId: input.customerId,
			subscriptionId: input.subscriptionId,
			benefitIds: toGrant,
		});
	}
	if (toRevoke.length > 0) {
		await revokeBenefitsForSubscriptionBenefits(ctx, {
			customerId: input.customerId,
			subscriptionId: input.subscriptionId,
			benefitIds: toRevoke,
		});
	}
};
