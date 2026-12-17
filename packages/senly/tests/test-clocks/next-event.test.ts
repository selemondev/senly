import { describe, expect, test } from "vitest";

import { testClockAdvanceSchema } from "@/core/schemas";
import { findNextBillingEvent } from "@/core/test-clocks/next-event";
import type { PaymentContext, TestClockDueEvent } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

const at = (day: number) => new Date(Date.UTC(2030, 0, day));

const reminder: TestClockDueEvent = {
	type: "reminder",
	at: at(3),
	subscription_id: "sub_1",
	kind: "renewal",
	period_end: at(6).toISOString(),
};
const statusCheck: TestClockDueEvent = {
	type: "payment_status_check",
	at: at(4),
	payment_intent_id: "pi_1",
};
const renewal: TestClockDueEvent = {
	type: "renewal",
	at: at(6),
	subscription_id: "sub_1",
	period_end: at(6).toISOString(),
};

const contextOver = (events: TestClockDueEvent[]) => {
	const calls: number[] = [];
	return {
		calls,
		context: partialFake<
			Pick<PaymentContext, "internalAdapter" | "dunning" | "options">
		>({
			dunning: {},
			options: {},
			internalAdapter: {
				findNextTestClockEvent: async (_clock, notAfter, skip = []) => {
					calls.push(skip.length);
					return (
						events
							.filter((event) => event.at <= notAfter)
							.filter(
								(event) =>
									!skip.some(
										(entry) =>
											entry.type === event.type &&
											entry.at.getTime() === event.at.getTime(),
									),
							)
							.toSorted((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null
					);
				},
			},
		}),
	};
};

describe("findNextBillingEvent", () => {
	test("returns the earliest renewal and passes over reminders and status checks", async () => {
		const { context, calls } = contextOver([renewal, statusCheck, reminder]);
		expect(await findNextBillingEvent(context, "clock_1", at(30))).toEqual(
			renewal,
		);
		expect(calls).toEqual([0, 1, 2]);
	});

	test("returns null when only non-billing events are due", async () => {
		const { context } = contextOver([reminder, statusCheck]);
		expect(await findNextBillingEvent(context, "clock_1", at(30))).toBeNull();
	});

	test("ignores a renewal after the search limit", async () => {
		const { context } = contextOver([renewal]);
		expect(await findNextBillingEvent(context, "clock_1", at(5))).toBeNull();
	});
});

describe("testClockAdvanceSchema", () => {
	test("takes a time or next_event", () => {
		expect(
			testClockAdvanceSchema.safeParse({ to: 1_900_000_000 }).success,
		).toBe(true);
		expect(testClockAdvanceSchema.safeParse({ next_event: true }).success).toBe(
			true,
		);
	});

	test("refuses both, neither and next_event: false", () => {
		expect(
			testClockAdvanceSchema.safeParse({ to: 1_900_000_000, next_event: true })
				.success,
		).toBe(false);
		expect(testClockAdvanceSchema.safeParse({}).success).toBe(false);
		expect(
			testClockAdvanceSchema.safeParse({ next_event: false }).success,
		).toBe(false);
	});
});
