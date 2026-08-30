import { BenefitFulfillmentStatus } from "@senly/shared";
import { createMachine } from "xstate";

// Delivery lifecycle for externally-fulfilled benefits (Discord invite, GitHub
// collaborator add, Slack Connect invite). Runs independently of the grant's
// entitlement status: the grant is GRANTED atomically with payment, while this
// machine tracks whether the external side-effect has actually landed.
//
//   PENDING --DELIVER_SUCCEEDED--> DELIVERED
//   PENDING --DELIVER_FAILED-----> FAILED
//   FAILED  --DELIVER_SUCCEEDED--> DELIVERED   (a later retry attempt landed)
//   FAILED  --RETRY--------------> PENDING     (transient outage; job re-runs)
//   DELIVERED --REDELIVER--------> PENDING     (grant regranted after revoke)
//
// FAILED -> DELIVERED is legal on purpose: the delivery job records FAILED on a
// failed attempt but BullMQ retries, and a subsequent attempt can succeed. That
// success must be allowed to promote the row straight to DELIVERED (the delivery
// CAS accepts both PENDING and FAILED as sources), rather than forcing an
// intermediate RETRY reset the job never issues.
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
