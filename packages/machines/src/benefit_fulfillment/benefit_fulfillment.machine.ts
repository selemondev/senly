import { BenefitFulfillmentStatus } from "@senly/shared";
import { createMachine } from "xstate";

/**
 * Tracks external delivery independently from the billing entitlement.
 *
 * `FAILED -> DELIVERED` is valid because a queue retry can succeed without emitting `RETRY`.
 */
export const benefitFulfillmentMachine = createMachine({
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
