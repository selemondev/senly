import { ApiError } from "@senly/errors";
import { BenefitFulfillmentStatus } from "@senly/shared";
import { createActor } from "xstate";
import type { BenefitFulfillmentEvent } from "./benefit_fulfillment.machine";
import { benefitFulfillmentMachine } from "./benefit_fulfillment.machine";

const BENEFIT_FULFILLMENT_ERROR_MAP: Record<
	string,
	{ message: string; code: string }
> = {
	// DELIVER_SUCCEEDED errors
	[`DELIVER_SUCCEEDED:${BenefitFulfillmentStatus.DELIVERED}`]: {
		message: "Benefit fulfillment has already been delivered",
		code: "BENEFIT_FULFILLMENT_ALREADY_DELIVERED",
	},
	// Note: DELIVER_SUCCEEDED from FAILED is LEGAL (a retry landed) — no error.

	// DELIVER_FAILED errors
	[`DELIVER_FAILED:${BenefitFulfillmentStatus.DELIVERED}`]: {
		message: "Benefit fulfillment is already delivered — cannot mark as failed",
		code: "BENEFIT_FULFILLMENT_ALREADY_DELIVERED",
	},
	[`DELIVER_FAILED:${BenefitFulfillmentStatus.FAILED}`]: {
		message: "Benefit fulfillment has already failed",
		code: "BENEFIT_FULFILLMENT_ALREADY_FAILED",
	},

	// RETRY errors
	[`RETRY:${BenefitFulfillmentStatus.PENDING}`]: {
		message: "Benefit fulfillment has not failed — cannot retry",
		code: "BENEFIT_FULFILLMENT_NOT_FAILED",
	},
	[`RETRY:${BenefitFulfillmentStatus.DELIVERED}`]: {
		message: "Benefit fulfillment is delivered — cannot retry. Use REDELIVER.",
		code: "BENEFIT_FULFILLMENT_NOT_FAILED",
	},

	// REDELIVER errors
	[`REDELIVER:${BenefitFulfillmentStatus.PENDING}`]: {
		message: "Benefit fulfillment is not delivered — cannot redeliver",
		code: "BENEFIT_FULFILLMENT_NOT_DELIVERED",
	},
	[`REDELIVER:${BenefitFulfillmentStatus.FAILED}`]: {
		message: "Benefit fulfillment has failed — cannot redeliver. Use RETRY.",
		code: "BENEFIT_FULFILLMENT_NOT_DELIVERED",
	},
};

const resolveBenefitFulfillmentState = (
	currentStatus: BenefitFulfillmentStatus,
) => {
	if (!(currentStatus in benefitFulfillmentMachine.states)) {
		throw new ApiError(
			`Invalid benefit fulfillment status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return benefitFulfillmentMachine.resolveState({ value: currentStatus });
};

export const transitionBenefitFulfillment = (
	currentStatus: BenefitFulfillmentStatus,
	event: BenefitFulfillmentEvent,
): BenefitFulfillmentStatus => {
	const snapshot = resolveBenefitFulfillmentState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = BENEFIT_FULFILLMENT_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' a benefit fulfillment in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
	}

	const actor = createActor(benefitFulfillmentMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as BenefitFulfillmentStatus;
};

export const canTransitionBenefitFulfillment = (
	currentStatus: BenefitFulfillmentStatus,
	event: BenefitFulfillmentEvent,
): boolean => resolveBenefitFulfillmentState(currentStatus).can(event);
