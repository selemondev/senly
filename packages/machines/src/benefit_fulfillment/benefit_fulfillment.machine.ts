import { BenefitFulfillmentStatus } from "@senly/shared";
import { setup } from "xstate";

/** State machine for the external delivery of a benefit grant. */
export const benefitFulfillmentMachine = setup({
	types: {} as { events: BenefitFulfillmentEvent },
}).createMachine({
	id: "benefit_fulfillment",
	initial: BenefitFulfillmentStatus.PENDING,
	states: {
		[BenefitFulfillmentStatus.PENDING]: {
			on: {
				DELIVER_SUCCEEDED: {
					target: BenefitFulfillmentStatus.DELIVERED,
					description: "the Discord, GitHub or Slack access is delivered",
				},
				DELIVER_FAILED: {
					target: BenefitFulfillmentStatus.FAILED,
					description: "a delivery attempt fails",
				},
			},
		},
		[BenefitFulfillmentStatus.DELIVERED]: {
			on: {
				REDELIVER: {
					target: BenefitFulfillmentStatus.PENDING,
					description: "its benefit grant is revoked",
				},
			},
		},
		[BenefitFulfillmentStatus.FAILED]: {
			on: {
				DELIVER_SUCCEEDED: {
					target: BenefitFulfillmentStatus.DELIVERED,
					description: "a later delivery attempt succeeds",
				},
				RETRY: {
					target: BenefitFulfillmentStatus.PENDING,
					description: "the delivery is retried",
				},
			},
		},
	},
});

export type BenefitFulfillmentEvent =
	| { type: "DELIVER_SUCCEEDED" }
	| { type: "DELIVER_FAILED" }
	| { type: "RETRY" }
	| { type: "REDELIVER" };
