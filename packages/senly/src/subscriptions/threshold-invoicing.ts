import { enqueueSubscriptionThresholdCheck } from "@/core/queue/queues/jobs";
import type { PaymentContext } from "@/core/types/context";

export const enqueueThresholdChecks = async (
	context: PaymentContext,
	customerId: string,
	testClockId: string | null,
): Promise<void> => {
	const queues = context.internalQueues;
	if (!queues) return;
	const subscriptionIds =
		await context.internalAdapter.findThresholdBilledSubscriptionIds(
			customerId,
		);
	for (const subscriptionId of subscriptionIds) {
		await enqueueSubscriptionThresholdCheck(
			queues,
			{ subscription_id: subscriptionId },
			testClockId !== null,
		);
	}
};
