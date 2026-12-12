import { BenefitFulfillmentStatus } from "@senly/shared";
import { setup } from "xstate";

const ATTEMPT_FAILED = "a delivery attempt fails";
const REVOKE_FAILED = "removing external access fails";
const GAVE_UP =
	"delivery runs out of attempts or time, or its benefit grant is no longer granted";

interface BenefitFulfillmentSetupTypes {
	events?: BenefitFulfillmentEvent;
}

const benefitFulfillmentSetupTypes: BenefitFulfillmentSetupTypes = {};

/** State machine for the external delivery of a benefit grant. */
export const benefitFulfillmentMachine = setup({
	types: benefitFulfillmentSetupTypes,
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
					description: ATTEMPT_FAILED,
				},
				REQUIRE_MANUAL_REVOCATION: {
					target: BenefitFulfillmentStatus.REVOCATION_REQUIRED,
					description: "delivery or removal could not be confirmed",
				},
				REVOKE_FAILED: {
					target: BenefitFulfillmentStatus.FAILED,
					description: REVOKE_FAILED,
				},
				GIVE_UP: {
					target: BenefitFulfillmentStatus.FAILED,
					description: GAVE_UP,
				},
			},
		},
		[BenefitFulfillmentStatus.DELIVERED]: {
			on: {
				REDELIVER: {
					target: BenefitFulfillmentStatus.PENDING,
					description: "its benefit grant is revoked",
				},
				REQUIRE_MANUAL_REVOCATION: {
					target: BenefitFulfillmentStatus.REVOCATION_REQUIRED,
					description:
						"its benefit grant is revoked and the provider cannot remove the access",
				},
				RESEND: {
					target: BenefitFulfillmentStatus.DELIVERED,
					description: "an expired GitHub invitation is sent again",
				},
			},
		},
		[BenefitFulfillmentStatus.REVOCATION_REQUIRED]: {
			on: {
				DELIVER_SUCCEEDED: {
					target: BenefitFulfillmentStatus.DELIVERED,
					description:
						"its benefit grant is granted again and the access is delivered",
				},
			},
		},
		[BenefitFulfillmentStatus.FAILED]: {
			on: {
				DELIVER_SUCCEEDED: {
					target: BenefitFulfillmentStatus.DELIVERED,
					description: "a later delivery attempt succeeds",
				},
				DELIVER_FAILED: {
					target: BenefitFulfillmentStatus.FAILED,
					description: "a GitHub delivery attempt fails again",
				},
				REQUIRE_MANUAL_REVOCATION: {
					target: BenefitFulfillmentStatus.REVOCATION_REQUIRED,
					description: "delivery or removal could not be confirmed",
				},
				REVOKE_FAILED: {
					target: BenefitFulfillmentStatus.FAILED,
					description: REVOKE_FAILED,
				},
				GIVE_UP: {
					target: BenefitFulfillmentStatus.FAILED,
					description: "its benefit grant is no longer granted",
				},
				RETRY: {
					target: BenefitFulfillmentStatus.PENDING,
					description: "a failed delivery with attempts left is tried again",
				},
			},
		},
	},
});

export type BenefitFulfillmentEvent =
	| { type: "DELIVER_SUCCEEDED" }
	| { type: "DELIVER_FAILED" }
	| { type: "REVOKE_FAILED" }
	| { type: "GIVE_UP" }
	| { type: "RESEND" }
	| { type: "RETRY" }
	| { type: "REDELIVER" }
	| { type: "REQUIRE_MANUAL_REVOCATION" };
