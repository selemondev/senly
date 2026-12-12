import { benefitFulfillmentLifecycle } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { BenefitFulfillmentStatus, BenefitGrantStatus } from "@senly/shared";

import {
	MAX_FULFILLMENT_ATTEMPTS,
	recordFulfillmentTransition,
	RETRIABLE_FAILED_FULFILLMENT_STATUSES,
	STALE_PENDING_FULFILLMENT_STATUSES,
} from "@/core/benefits/fulfillment-events";
import { realClock } from "@/core/context/clock";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import type {
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
	BenefitResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

const RETRYABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "RETRY",
});

const FULFILLMENT_SWEEP_BATCH_LIMIT = 100;
const FULFILLMENT_STALE_MS = 15 * 60_000;
const MAX_FULFILLMENT_PENDING_MS = 30 * 24 * 60 * 60_000;

const reDriveBenefitDelivery = (
	context: PaymentContext,
	grant: BenefitGrantResponse,
	benefit: BenefitResponse,
): Promise<void> =>
	dispatchPluginLifecycleHook(context.plugins, "onBenefitGranted", {
		benefitGrantId: grant.id,
		benefitId: grant.benefit_id,
		customerId: grant.customer_id,
		benefitType: benefit.type,
		subscriptionId: grant.subscription_id,
	});

const retryRemoval = async (
	context: PaymentContext,
	grant: BenefitGrantResponse,
	fulfillment: BenefitFulfillmentResponse,
) => {
	if (
		grant.status === BenefitGrantStatus.REVOKED &&
		fulfillment.provider !== "SLACK_CONNECT" &&
		(fulfillment.metadata?.revocation_pending ||
			fulfillment.delivered_at !== null)
	) {
		await dispatchPluginLifecycleHook(context.plugins, "onBenefitRevoked", {
			benefitGrantId: grant.id,
			benefitId: grant.benefit_id,
			customerId: grant.customer_id,
			benefitType: fulfillment.provider,
			subscriptionId: grant.subscription_id,
		});
		return true;
	}
	return false;
};

export const handleBenefitFulfillmentSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	_queues: InternalQueues,
	adapter: DBAdapter,
	_apiVersion: ApiVersion,
) => {
	const nowMs = realClock.now().getTime();
	const staleBefore = new Date(nowMs - FULFILLMENT_STALE_MS);
	const giveUpBeforeMs = nowMs - MAX_FULFILLMENT_PENDING_MS;
	const fulfillmentContext = { ...context, internalAdapter, adapter };

	const batch = await internalAdapter.findStalePendingBenefitFulfillments(
		staleBefore,
		FULFILLMENT_SWEEP_BATCH_LIMIT,
	);

	let redriven = 0;
	let failed = 0;

	for (const fulfillment of batch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;
			if (await retryRemoval(context, grant, fulfillment)) {
				redriven++;
				continue;
			}
			if (grant.status !== BenefitGrantStatus.GRANTED) {
				await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: STALE_PENDING_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						last_error: `benefit grant is ${grant.status}`,
						attempts: MAX_FULFILLMENT_ATTEMPTS,
					},
				});
				continue;
			}
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			const pendingTooLong =
				Math.max(grant.granted_at ?? 0, fulfillment.created_at) * 1000 <
				giveUpBeforeMs;
			const uncertain =
				fulfillment.provider === "SLACK_CONNECT" &&
				fulfillment.metadata?.invite_unconfirmed;
			if (
				uncertain ||
				fulfillment.attempts >= MAX_FULFILLMENT_ATTEMPTS ||
				pendingTooLong
			) {
				const terminal = await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: STALE_PENDING_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						attempts: MAX_FULFILLMENT_ATTEMPTS,
						last_error: uncertain
							? "Verify the invitation in Slack before retrying."
							: pendingTooLong
								? "delivery never completed (pending too long)"
								: "exceeded max delivery attempts",
					},
					event: { kind: "failed" },
				});
				if (terminal) failed += 1;
				continue;
			}

			await reDriveBenefitDelivery(context, grant, benefit);
			redriven += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	const failedBatch =
		await internalAdapter.findStaleRetriableFailedBenefitFulfillments(
			staleBefore,
			MAX_FULFILLMENT_ATTEMPTS,
			FULFILLMENT_SWEEP_BATCH_LIMIT,
		);

	let retried = 0;

	for (const fulfillment of failedBatch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;
			if (await retryRemoval(context, grant, fulfillment)) {
				redriven++;
				continue;
			}
			if (grant.status !== BenefitGrantStatus.GRANTED) {
				await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: RETRIABLE_FAILED_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						last_error: `benefit grant is ${grant.status}`,
						attempts: MAX_FULFILLMENT_ATTEMPTS,
					},
				});
				continue;
			}
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			const reset = await recordFulfillmentTransition(fulfillmentContext, {
				customerId: grant.customer_id,
				fulfillmentId: fulfillment.id,
				from: RETRYABLE_FULFILLMENT_STATUSES,
				patch: { status: BenefitFulfillmentStatus.PENDING, last_error: null },
			});
			if (!reset) continue;

			await reDriveBenefitDelivery(context, grant, benefit);
			retried += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep_retry_failed",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	return {
		scanned: batch.length + failedBatch.length,
		redriven,
		failed,
		retried,
	};
};
