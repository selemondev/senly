import { SubscriptionScheduleStatus } from "@senly/shared";
import { setup } from "xstate";

export const subscriptionScheduleMachine = setup({
	types: {} as { events: SubscriptionScheduleEvent },
	guards: {
		finalPhase: ({ event }) => event.type === "APPLY_PHASE" && event.finalPhase,
	},
}).createMachine({
	id: "subscription_schedule",
	initial: SubscriptionScheduleStatus.PENDING,
	states: {
		[SubscriptionScheduleStatus.PENDING]: {
			on: {
				APPLY_PHASE: [
					{ target: SubscriptionScheduleStatus.COMPLETED, guard: "finalPhase" },
					{ target: SubscriptionScheduleStatus.PENDING },
				],
				FAIL: SubscriptionScheduleStatus.FAILED,
				CANCEL: SubscriptionScheduleStatus.CANCELED,
			},
		},
		[SubscriptionScheduleStatus.COMPLETED]: {
			type: "final",
		},
		[SubscriptionScheduleStatus.FAILED]: {
			type: "final",
		},
		[SubscriptionScheduleStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type SubscriptionScheduleEvent =
	| { type: "APPLY_PHASE"; finalPhase: boolean }
	| { type: "FAIL" }
	| { type: "CANCEL" };
