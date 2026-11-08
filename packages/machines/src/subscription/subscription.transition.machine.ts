import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";
import { createActor } from "xstate";

import type { SubscriptionEvent } from "./subscription.machine";
import { subscriptionMachine } from "./subscription.machine";

const SUBSCRIPTION_ERROR_MAP: Record<
	string,
	{ message: string; code: string }
> = {
	[`CANCEL:${SubscriptionStatus.CANCELED}`]: {
		message: "Subscription is already canceled",
		code: "SUBSCRIPTION_ALREADY_CANCELED",
	},
	[`PAUSE:${SubscriptionStatus.PAUSED}`]: {
		message: "Subscription is already paused",
		code: "SUBSCRIPTION_ALREADY_PAUSED",
	},
	[`RESUME:${SubscriptionStatus.CANCELED}`]: {
		message: "Cannot resume a canceled subscription",
		code: "SUBSCRIPTION_ALREADY_CANCELED",
	},
	[`RESUME:${SubscriptionStatus.ACTIVE}`]: {
		message: "Subscription is not paused",
		code: "SUBSCRIPTION_NOT_PAUSED",
	},
	[`PAUSE:${SubscriptionStatus.CANCELED}`]: {
		message: "Cannot pause a canceled subscription",
		code: "SUBSCRIPTION_ALREADY_CANCELED",
	},
};

const resolveSubscriptionState = (currentStatus: SubscriptionStatus) => {
	if (!(currentStatus in subscriptionMachine.states)) {
		throw new ApiError(
			`Invalid subscription status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return subscriptionMachine.resolveState({ value: currentStatus });
};

export const transitionSubscription = (
	currentStatus: SubscriptionStatus,
	event: SubscriptionEvent,
): SubscriptionStatus => {
	const snapshot = resolveSubscriptionState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = SUBSCRIPTION_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 409, {
				status: currentStatus,
			});
		}

		throw new ApiError(
			`Cannot '${event.type}' a subscription in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			409,
			{ status: currentStatus },
		);
	}

	const actor = createActor(subscriptionMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as SubscriptionStatus;
};

export const canTransitionSubscription = (
	currentStatus: SubscriptionStatus,
	event: SubscriptionEvent,
): boolean => resolveSubscriptionState(currentStatus).can(event);
