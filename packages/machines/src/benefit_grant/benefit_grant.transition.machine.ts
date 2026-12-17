import { BenefitGrantStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { BenefitGrantEvent } from "./benefit_grant.machine";
import { benefitGrantMachine } from "./benefit_grant.machine";

export const benefitGrantLifecycle = defineLifecycle<
	BenefitGrantStatus,
	BenefitGrantEvent
>({
	machine: benefitGrantMachine,
	name: "benefit grant",
	subject: "a benefit grant",
	errors: {
		[`GRANT_SUCCEEDED:${BenefitGrantStatus.GRANTED}`]: {
			message: "Benefit grant has already been granted",
			code: "BENEFIT_GRANT_ALREADY_GRANTED",
			status: 400,
		},
		[`GRANT_SUCCEEDED:${BenefitGrantStatus.FAILED}`]: {
			message: "Benefit grant has failed — retry before marking as granted",
			code: "BENEFIT_GRANT_ALREADY_FAILED",
			status: 400,
		},
		[`GRANT_SUCCEEDED:${BenefitGrantStatus.REVOKED}`]: {
			message:
				"Benefit grant has been revoked — regrant before marking granted",
			code: "BENEFIT_GRANT_ALREADY_REVOKED",
			status: 400,
		},

		[`GRANT_FAILED:${BenefitGrantStatus.GRANTED}`]: {
			message: "Benefit grant has already been granted — cannot mark as failed",
			code: "BENEFIT_GRANT_ALREADY_GRANTED",
			status: 400,
		},
		[`GRANT_FAILED:${BenefitGrantStatus.FAILED}`]: {
			message: "Benefit grant has already failed",
			code: "BENEFIT_GRANT_ALREADY_FAILED",
			status: 400,
		},
		[`GRANT_FAILED:${BenefitGrantStatus.REVOKED}`]: {
			message: "Benefit grant has been revoked — cannot mark as failed",
			code: "BENEFIT_GRANT_ALREADY_REVOKED",
			status: 400,
		},

		[`REVOKE:${BenefitGrantStatus.REVOKED}`]: {
			message: "Benefit grant has already been revoked",
			code: "BENEFIT_GRANT_ALREADY_REVOKED",
			status: 400,
		},

		[`RETRY:${BenefitGrantStatus.PENDING}`]: {
			message: "Benefit grant has not failed — cannot retry",
			code: "BENEFIT_GRANT_NOT_FAILED",
			status: 400,
		},
		[`RETRY:${BenefitGrantStatus.GRANTED}`]: {
			message: "Benefit grant has already been granted — cannot retry",
			code: "BENEFIT_GRANT_NOT_FAILED",
			status: 400,
		},
		[`RETRY:${BenefitGrantStatus.REVOKED}`]: {
			message: "Benefit grant has been revoked — cannot retry. Use REGRANT.",
			code: "BENEFIT_GRANT_NOT_FAILED",
			status: 400,
		},

		[`REGRANT:${BenefitGrantStatus.PENDING}`]: {
			message: "Benefit grant has not been revoked — cannot regrant",
			code: "BENEFIT_GRANT_NOT_REVOKED",
			status: 400,
		},
		[`REGRANT:${BenefitGrantStatus.GRANTED}`]: {
			message: "Benefit grant is already granted — cannot regrant",
			code: "BENEFIT_GRANT_NOT_REVOKED",
			status: 400,
		},
		[`REGRANT:${BenefitGrantStatus.FAILED}`]: {
			message: "Benefit grant has failed — cannot regrant. Use RETRY.",
			code: "BENEFIT_GRANT_NOT_REVOKED",
			status: 400,
		},
	},
});

export const transitionBenefitGrant = benefitGrantLifecycle.transition;

export const canTransitionBenefitGrant = benefitGrantLifecycle.can;
