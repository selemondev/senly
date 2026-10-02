import type { EventSummary } from "../../../../src/lanes/domain/contract";

const COUNT = new Intl.NumberFormat("en-US");

/** Named as attempts so it never reads as the same number as the delivery row count. */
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
