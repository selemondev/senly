import { ApiError } from "@senly/errors";
import { BenefitGrantStatus } from "@senly/shared";
import { createActor } from "xstate";
import type { BenefitGrantEvent } from "./benefit_grant.machine";
import { benefitGrantMachine } from "./benefit_grant.machine";

const BENEFIT_GRANT_ERROR_MAP: Record<
	string,
	{ message: string; code: string }
> = {
	// GRANT_SUCCEEDED errors
	[`GRANT_SUCCEEDED:${BenefitGrantStatus.GRANTED}`]: {
		message: "Benefit grant has already been granted",
		code: "BENEFIT_GRANT_ALREADY_GRANTED",
	},
	[`GRANT_SUCCEEDED:${BenefitGrantStatus.FAILED}`]: {
		message: "Benefit grant has failed — retry before marking as granted",
		code: "BENEFIT_GRANT_ALREADY_FAILED",
	},
	[`GRANT_SUCCEEDED:${BenefitGrantStatus.REVOKED}`]: {
		message: "Benefit grant has been revoked — regrant before marking granted",
		code: "BENEFIT_GRANT_ALREADY_REVOKED",
	},

	// GRANT_FAILED errors
	[`GRANT_FAILED:${BenefitGrantStatus.GRANTED}`]: {
		message: "Benefit grant has already been granted — cannot mark as failed",
		code: "BENEFIT_GRANT_ALREADY_GRANTED",
	},
	[`GRANT_FAILED:${BenefitGrantStatus.FAILED}`]: {
		message: "Benefit grant has already failed",
		code: "BENEFIT_GRANT_ALREADY_FAILED",
	},
	[`GRANT_FAILED:${BenefitGrantStatus.REVOKED}`]: {
		message: "Benefit grant has been revoked — cannot mark as failed",
		code: "BENEFIT_GRANT_ALREADY_REVOKED",
	},

	// REVOKE errors
	[`REVOKE:${BenefitGrantStatus.REVOKED}`]: {
		message: "Benefit grant has already been revoked",
		code: "BENEFIT_GRANT_ALREADY_REVOKED",
	},

	// RETRY errors
	[`RETRY:${BenefitGrantStatus.PENDING}`]: {
		message: "Benefit grant has not failed — cannot retry",
		code: "BENEFIT_GRANT_NOT_FAILED",
	},
	[`RETRY:${BenefitGrantStatus.GRANTED}`]: {
		message: "Benefit grant has already been granted — cannot retry",
		code: "BENEFIT_GRANT_NOT_FAILED",
	},
	[`RETRY:${BenefitGrantStatus.REVOKED}`]: {
		message: "Benefit grant has been revoked — cannot retry. Use REGRANT.",
		code: "BENEFIT_GRANT_NOT_FAILED",
	},

	// REGRANT errors
	[`REGRANT:${BenefitGrantStatus.PENDING}`]: {
		message: "Benefit grant has not been revoked — cannot regrant",
		code: "BENEFIT_GRANT_NOT_REVOKED",
	},
	[`REGRANT:${BenefitGrantStatus.GRANTED}`]: {
		message: "Benefit grant is already granted — cannot regrant",
		code: "BENEFIT_GRANT_NOT_REVOKED",
	},
	[`REGRANT:${BenefitGrantStatus.FAILED}`]: {
		message: "Benefit grant has failed — cannot regrant. Use RETRY.",
		code: "BENEFIT_GRANT_NOT_REVOKED",
	},
};

const resolveBenefitGrantState = (currentStatus: BenefitGrantStatus) => {
	if (!(currentStatus in benefitGrantMachine.states)) {
		throw new ApiError(
			`Invalid benefit grant status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return benefitGrantMachine.resolveState({ value: currentStatus });
};

export const transitionBenefitGrant = (
	currentStatus: BenefitGrantStatus,
	event: BenefitGrantEvent,
): BenefitGrantStatus => {
	const snapshot = resolveBenefitGrantState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = BENEFIT_GRANT_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' a benefit grant in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
	}

	const actor = createActor(benefitGrantMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as BenefitGrantStatus;
};

export const canTransitionBenefitGrant = (
	currentStatus: BenefitGrantStatus,
	event: BenefitGrantEvent,
): boolean => resolveBenefitGrantState(currentStatus).can(event);
