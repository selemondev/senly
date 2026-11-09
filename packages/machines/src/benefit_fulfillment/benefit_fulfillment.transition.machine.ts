import { BenefitFulfillmentStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { BenefitFulfillmentEvent } from "./benefit_fulfillment.machine";
import { benefitFulfillmentMachine } from "./benefit_fulfillment.machine";

export const benefitFulfillmentLifecycle = defineLifecycle<
	BenefitFulfillmentStatus,
	BenefitFulfillmentEvent
>({
	machine: benefitFulfillmentMachine,
	name: "benefit fulfillment",
	subject: "a benefit fulfillment",
	errors: {
		[`DELIVER_SUCCEEDED:${BenefitFulfillmentStatus.DELIVERED}`]: {
			message: "Benefit fulfillment has already been delivered",
			code: "BENEFIT_FULFILLMENT_ALREADY_DELIVERED",
			status: 400,
		},

		[`DELIVER_FAILED:${BenefitFulfillmentStatus.DELIVERED}`]: {
			message:
				"Benefit fulfillment is already delivered — cannot mark as failed",
			code: "BENEFIT_FULFILLMENT_ALREADY_DELIVERED",
			status: 400,
		},
		[`DELIVER_FAILED:${BenefitFulfillmentStatus.FAILED}`]: {
			message: "Benefit fulfillment has already failed",
			code: "BENEFIT_FULFILLMENT_ALREADY_FAILED",
			status: 400,
		},

		[`RETRY:${BenefitFulfillmentStatus.PENDING}`]: {
			message: "Benefit fulfillment has not failed — cannot retry",
			code: "BENEFIT_FULFILLMENT_NOT_FAILED",
			status: 400,
		},
		[`RETRY:${BenefitFulfillmentStatus.DELIVERED}`]: {
			message:
				"Benefit fulfillment is delivered — cannot retry. Use REDELIVER.",
			code: "BENEFIT_FULFILLMENT_NOT_FAILED",
			status: 400,
		},

		[`REDELIVER:${BenefitFulfillmentStatus.PENDING}`]: {
			message: "Benefit fulfillment is not delivered — cannot redeliver",
			code: "BENEFIT_FULFILLMENT_NOT_DELIVERED",
			status: 400,
		},
		[`REDELIVER:${BenefitFulfillmentStatus.FAILED}`]: {
			message: "Benefit fulfillment has failed — cannot redeliver. Use RETRY.",
			code: "BENEFIT_FULFILLMENT_NOT_DELIVERED",
			status: 400,
		},
	},
});

export const transitionBenefitFulfillment =
	benefitFulfillmentLifecycle.transition;

export const canTransitionBenefitFulfillment = benefitFulfillmentLifecycle.can;
