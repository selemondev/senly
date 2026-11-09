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
				DELIVER_SUCCEEDED: BenefitFulfillmentStatus.DELIVERED,
				DELIVER_FAILED: BenefitFulfillmentStatus.FAILED,
			},
		},
		[BenefitFulfillmentStatus.DELIVERED]: {
			on: {
				REDELIVER: BenefitFulfillmentStatus.PENDING,
			},
		},
		[BenefitFulfillmentStatus.FAILED]: {
			on: {
				DELIVER_SUCCEEDED: BenefitFulfillmentStatus.DELIVERED,
				RETRY: BenefitFulfillmentStatus.PENDING,
			},
		},
	},
});

export type BenefitFulfillmentEvent =
	| { type: "DELIVER_SUCCEEDED" }
	| { type: "DELIVER_FAILED" }
	| { type: "RETRY" }
	| { type: "REDELIVER" };
