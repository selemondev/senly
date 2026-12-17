import { billing } from "./billing";

export async function cancelAtPeriodEnd(
	subscriptionId: string,
	userId: string,
) {
	billing.logger.info("Cancellation requested", {
		actor: { userId },
		payment: { subscriptionId },
	});
	try {
		return await billing.subscriptions.cancel({
			id: subscriptionId,
			cancel_at_period_end: true,
		});
	} catch (error) {
		billing.logger.error(error instanceof Error ? error : String(error), {
			action: "subscription.cancel",
			outcome: "failed",
			payment: { subscriptionId },
		});
		throw error;
	}
}
