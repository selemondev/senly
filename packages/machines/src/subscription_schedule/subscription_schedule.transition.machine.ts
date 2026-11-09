import type { SubscriptionScheduleStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { SubscriptionScheduleEvent } from "./subscription_schedule.machine";
import { subscriptionScheduleMachine } from "./subscription_schedule.machine";

export const subscriptionScheduleLifecycle = defineLifecycle<
	SubscriptionScheduleStatus,
	SubscriptionScheduleEvent
>({
	machine: subscriptionScheduleMachine,
	name: "subscription schedule",
	subject: "a subscription schedule",
});

export const transitionSubscriptionSchedule =
	subscriptionScheduleLifecycle.transition;

export const canTransitionSubscriptionSchedule =
	subscriptionScheduleLifecycle.can;
