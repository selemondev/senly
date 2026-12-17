import { resolveReminderLeadDays } from "@/core/subscriptions/reminders";
import type { PaymentContext, TestClockDueEvent } from "@/core/types/context";

import { eventRowId } from "./advance";

const BILLING_EVENT_TYPES: ReadonlySet<TestClockDueEvent["type"]> = new Set([
	"renewal",
	"trial_end",
	"resume",
	"incomplete_expiry",
	"dunning",
	"invoice_finalize",
]);

export const findNextBillingEvent = async (
	context: Pick<PaymentContext, "internalAdapter" | "dunning" | "options">,
	testClockId: string,
	notAfter: Date,
): Promise<TestClockDueEvent | null> => {
	const skip: Array<{ type: TestClockDueEvent["type"]; id: string; at: Date }> =
		[];
	for (;;) {
		const event = await context.internalAdapter.findNextTestClockEvent(
			testClockId,
			notAfter,
			skip,
			context.dunning,
			resolveReminderLeadDays(context.options),
		);
		if (!event || BILLING_EVENT_TYPES.has(event.type)) return event;
		skip.push({ type: event.type, id: eventRowId(event), at: event.at });
	}
};
