import { BenefitGrantStatus } from "@senly/shared";
import { setup } from "xstate";

export const benefitGrantMachine = setup({
	types: {} as { events: BenefitGrantEvent },
}).createMachine({
	id: "benefit_grant",
	initial: BenefitGrantStatus.PENDING,
	states: {
		[BenefitGrantStatus.PENDING]: {
			on: {
				GRANT_SUCCEEDED: BenefitGrantStatus.GRANTED,
				GRANT_FAILED: BenefitGrantStatus.FAILED,
				REVOKE: BenefitGrantStatus.REVOKED,
			},
		},
		[BenefitGrantStatus.GRANTED]: {
			on: {
				REVOKE: BenefitGrantStatus.REVOKED,
			},
		},
		[BenefitGrantStatus.FAILED]: {
			on: {
				RETRY: BenefitGrantStatus.PENDING,
				REVOKE: BenefitGrantStatus.REVOKED,
			},
		},
		[BenefitGrantStatus.REVOKED]: {
			on: {
				REGRANT: BenefitGrantStatus.PENDING,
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
