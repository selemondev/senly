import { BenefitGrantStatus } from "@senly/shared";
import { setup } from "xstate";

const GIVEN_AGAIN = "the same purchase or subscription gives the benefit again";

interface BenefitGrantMachineTypes {
	events?: BenefitGrantEvent;
}

const benefitGrantMachineTypes: BenefitGrantMachineTypes = {};

export const benefitGrantMachine = setup({
	types: benefitGrantMachineTypes,
}).createMachine({
	id: "benefit_grant",
	initial: BenefitGrantStatus.PENDING,
	states: {
		[BenefitGrantStatus.PENDING]: {
			on: {
				GRANT_SUCCEEDED: {
					target: BenefitGrantStatus.GRANTED,
					description:
						"the customer receives the benefit from a completed checkout or a paying or trialing subscription",
				},
				GRANT_FAILED: {
					target: BenefitGrantStatus.FAILED,
					description: "issuing the benefit's credits or license key fails",
				},
				REVOKE: {
					target: BenefitGrantStatus.REVOKED,
					description:
						"the payment is fully refunded, the subscription is incomplete, unpaid or ended, the subscription drops the benefit, or the benefit is deleted",
				},
			},
		},
		[BenefitGrantStatus.GRANTED]: {
			on: {
				REVOKE: {
					target: BenefitGrantStatus.REVOKED,
					description:
						"the payment is fully refunded, or the subscription ends, turns unpaid or drops the benefit in a plan change",
				},
			},
		},
		[BenefitGrantStatus.FAILED]: {
			on: {
				RETRY: { target: BenefitGrantStatus.PENDING, description: GIVEN_AGAIN },
				REVOKE: {
					target: BenefitGrantStatus.REVOKED,
					description: "the benefit is deleted",
				},
			},
		},
		[BenefitGrantStatus.REVOKED]: {
			on: {
				REGRANT: {
					target: BenefitGrantStatus.PENDING,
					description: GIVEN_AGAIN,
				},
			},
		},
	},
});

export type BenefitGrantEvent =
	| { type: "GRANT_SUCCEEDED" }
	| { type: "GRANT_FAILED" }
	| { type: "REVOKE" }
	| { type: "RETRY" }
	| { type: "REGRANT" };
