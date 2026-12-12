import { BenefitFulfillmentStatus, BenefitGrantStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { SenlyPluginContext } from "@/core/plugins";
import type { BenefitFulfillmentResponse } from "@/core/schemas";

import {
	MAX_FULFILLMENT_ATTEMPTS,
	recordFulfillmentTransition,
} from "./fulfillment-events";

type RemovalResult = "removed" | "preexisting";
export class ManualRevocationRequired extends Error {}

// Retain the original delivery receipt. Its metadata records the separate
// outcome of removal, and only the pending/failed rows need another sweep.
export const revokeProviderAccess = async (
	ctx: SenlyPluginContext,
	grantId: string,
	provider: "DISCORD" | "GITHUB_REPOSITORY",
	remove: (receipt: BenefitFulfillmentResponse) => Promise<RemovalResult>,
) => {
	const receipt =
		await ctx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
			grantId,
			provider,
		);
	if (
		!receipt ||
		receipt.status === "REVOCATION_REQUIRED" ||
		receipt.metadata?.revocation_result ||
		receipt.attempts >= MAX_FULFILLMENT_ATTEMPTS
	)
		return;
	const grant = await ctx.internalAdapter.findBenefitGrantById(grantId);
	if (grant?.status !== BenefitGrantStatus.REVOKED) return;
	const transition = {
		customerId: grant.customer_id,
		fulfillmentId: receipt.id,
		expectedGrant: { id: grantId, status: BenefitGrantStatus.REVOKED },
		from: [BenefitFulfillmentStatus.PENDING, BenefitFulfillmentStatus.FAILED],
	};
	let result: RemovalResult;
	try {
		result = await remove(receipt);
	} catch (error) {
		const message =
			"Revoke failed: " +
			(error instanceof Error ? error.message : String(error));
		const attempts = receipt.attempts + 1;
		const manual =
			error instanceof ManualRevocationRequired ||
			attempts >= MAX_FULFILLMENT_ATTEMPTS;
		await recordFulfillmentTransition(ctx, {
			...transition,
			patch: {
				status: manual
					? BenefitFulfillmentStatus.REVOCATION_REQUIRED
					: BenefitFulfillmentStatus.FAILED,
				attempts,
				last_error: message,
			},
			event: manual
				? {
						kind: "manual_revocation_required",
						extra: { benefit_grant: grant },
					}
				: { kind: "failed", extra: { error: { message } } },
		});
		if (!manual) throw error;
		return;
	}
	const confirmed = await recordFulfillmentTransition(ctx, {
		...transition,
		patch: {
			status: BenefitFulfillmentStatus.DELIVERED,
			last_error: null,
			metadata: {
				...receipt.metadata,
				revocation_pending: false,
				revocation_result: result,
				revocation_checked_at: realClock.now().toISOString(),
			},
		},
	});
	if (!confirmed && result === "removed") {
		// A new grant may have completed delivery while the removal was in flight.
		await recordFulfillmentTransition(ctx, {
			...transition,
			expectedGrant: { id: grantId, status: BenefitGrantStatus.GRANTED },
			from: [BenefitFulfillmentStatus.DELIVERED],
			patch: {
				status: BenefitFulfillmentStatus.PENDING,
				attempts: 0,
				last_error: null,
				external_ref: null,
				metadata: null,
			},
		});
	}
};
