import { SubscriptionScheduleStatus } from "@senly/shared";
import { setup } from "xstate";

interface SubscriptionScheduleMachineTypes {
	events?: SubscriptionScheduleEvent;
}

const subscriptionScheduleMachineTypes: SubscriptionScheduleMachineTypes = {};

export const subscriptionScheduleMachine = setup({
	types: subscriptionScheduleMachineTypes,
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
					{
						target: SubscriptionScheduleStatus.COMPLETED,
						guard: "finalPhase",
						description:
							"its last phase starts at a renewal, trial end or resume of the subscription",
					},
					{
						target: SubscriptionScheduleStatus.PENDING,
						description:
							"a phase before the last starts at a renewal, trial end or resume of the subscription",
					},
				],
				EDIT: {
					target: SubscriptionScheduleStatus.PENDING,
					description: "its phases that have not applied yet are replaced",
				},
				FAIL: {
					target: SubscriptionScheduleStatus.FAILED,
					description:
						"a due phase names a price it cannot bill, or a quantity below the assigned seats",
				},
				CANCEL: {
					target: SubscriptionScheduleStatus.CANCELED,
					description:
						"the schedule is canceled, or its subscription is canceled",
				},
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
	| { type: "EDIT" }
	| { type: "FAIL" }
	| { type: "CANCEL" };
