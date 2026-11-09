import { WebHookStatus } from "@senly/shared";
import { setup } from "xstate";

export const webhookDeliveryMachine = setup({
	types: {} as { events: WebhookDeliveryEvent },
	guards: {
		willRetry: ({ event }) =>
			event.type === "ATTEMPT_FAILED" &&
			event.retryable &&
			!event.attemptsExhausted,
		attemptsRemain: ({ event }) =>
			event.type === "JOB_FAILED" && !event.attemptsExhausted,
	},
}).createMachine({
	id: "webhookDelivery",
	initial: WebHookStatus.PENDING,
	states: {
		[WebHookStatus.PENDING]: {
			on: {
				CLAIM: WebHookStatus.PROCESSING,
				THROTTLE: WebHookStatus.PENDING,
				JOB_FAILED: [
					{ target: WebHookStatus.RETRYING, guard: "attemptsRemain" },
					{ target: WebHookStatus.FAILED },
				],
				ENDPOINT_INACTIVE: WebHookStatus.FAILED,
				REPLAY: WebHookStatus.PENDING,
			},
		},
		[WebHookStatus.PROCESSING]: {
			on: {
				SUCCEED: WebHookStatus.SUCCEEDED,
				ATTEMPT_FAILED: [
					{ target: WebHookStatus.RETRYING, guard: "willRetry" },
					{ target: WebHookStatus.FAILED },
				],
				JOB_FAILED: [
					{ target: WebHookStatus.RETRYING, guard: "attemptsRemain" },
					{ target: WebHookStatus.FAILED },
				],
				RECOVER_STALE: WebHookStatus.PENDING,
			},
		},
		[WebHookStatus.SUCCEEDED]: {
			on: {
				REPLAY: WebHookStatus.PENDING,
			},
		},
		[WebHookStatus.FAILED]: {
			on: {
				REPLAY: WebHookStatus.PENDING,
			},
		},
		[WebHookStatus.RETRYING]: {
			on: {
				CLAIM: WebHookStatus.PROCESSING,
				THROTTLE: WebHookStatus.RETRYING,
				JOB_FAILED: [
					{ target: WebHookStatus.RETRYING, guard: "attemptsRemain" },
					{ target: WebHookStatus.FAILED },
				],
				ENDPOINT_INACTIVE: WebHookStatus.FAILED,
				REPLAY: WebHookStatus.PENDING,
			},
		},
	},
});

export type WebhookDeliveryEvent =
	| { type: "CLAIM" }
	| { type: "SUCCEED" }
	| { type: "ATTEMPT_FAILED"; retryable: boolean; attemptsExhausted: boolean }
	| { type: "JOB_FAILED"; attemptsExhausted: boolean }
	| { type: "RECOVER_STALE" }
	| { type: "THROTTLE" }
	| { type: "ENDPOINT_INACTIVE" }
	| { type: "REPLAY" };
