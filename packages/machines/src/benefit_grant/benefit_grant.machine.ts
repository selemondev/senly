import { BenefitGrantStatus } from "@senly/shared";
import { setup } from "xstate";

const REVOKED =
	"the subscription or purchase behind it ends or no longer includes the benefit";
const GIVEN_AGAIN = "the same subscription or purchase gives the benefit again";

export const benefitGrantMachine = setup({
	types: {} as { events: BenefitGrantEvent },
}).createMachine({
	id: "benefit_grant",
	initial: BenefitGrantStatus.PENDING,
	states: {
		[BenefitGrantStatus.PENDING]: {
			on: {
				GRANT_SUCCEEDED: {
					target: BenefitGrantStatus.GRANTED,
					description: "the benefit is given to the customer",
				},
				GRANT_FAILED: {
					target: BenefitGrantStatus.FAILED,
					description: "the benefit cannot be given",
				},
				REVOKE: { target: BenefitGrantStatus.REVOKED, description: REVOKED },
			},
		},
		[BenefitGrantStatus.GRANTED]: {
			on: {
				REVOKE: { target: BenefitGrantStatus.REVOKED, description: REVOKED },
			},
		},
		[BenefitGrantStatus.FAILED]: {
			on: {
				RETRY: { target: BenefitGrantStatus.PENDING, description: GIVEN_AGAIN },
				REVOKE: { target: BenefitGrantStatus.REVOKED, description: REVOKED },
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
