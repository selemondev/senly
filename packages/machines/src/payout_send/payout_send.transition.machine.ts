import { defineLifecycle } from "../lifecycle";
import type { PayoutSendEvent, PayoutSendState } from "./payout_send.machine";
import { payoutSendMachine } from "./payout_send.machine";

export const payoutSendLifecycle = defineLifecycle<
	PayoutSendState,
	PayoutSendEvent
>({
	machine: payoutSendMachine,
	name: "payout send",
	subject: "a payout send",
});

export const transitionPayoutSend = payoutSendLifecycle.transition;

export const canTransitionPayoutSend = payoutSendLifecycle.can;
