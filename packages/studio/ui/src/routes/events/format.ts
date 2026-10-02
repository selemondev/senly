import type { EventSummary } from "../../../../src/lanes/domain/contract";

const COUNT = new Intl.NumberFormat("en-US");

/**
 * The event's delivery counters, named as attempts: the row count beside it
 * counts deliveries, and the two must not read as the same number.
 */
export const deliveryAttemptsSummary = (
	event: Pick<
		EventSummary,
		"deliveryCount" | "successfulDeliveries" | "failedDeliveries"
	>,
): string | null => {
	if (event.deliveryCount === 0) return null;
	const attempts = `${COUNT.format(event.deliveryCount)} ${event.deliveryCount === 1 ? "attempt" : "attempts"}`;
	return `${attempts} · ${COUNT.format(event.successfulDeliveries)} succeeded · ${COUNT.format(event.failedDeliveries)} failed`;
};
