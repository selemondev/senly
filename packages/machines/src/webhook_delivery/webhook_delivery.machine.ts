import { WebHookStatus } from "@senly/shared";
import { setup } from "xstate";

const CLAIMED = "the delivery starts sending to its endpoint";
const THROTTLED =
	"the endpoint is throttled and the send waits until the throttle ends";
const ERRORED_WITH_ATTEMPTS_LEFT =
	"sending stops on an unexpected error before the last attempt and the delivery is scheduled again";
const ERRORED_ON_LAST_ATTEMPT =
	"sending stops on an unexpected error and no attempts are left";
const ENDPOINT_INACTIVE =
	"the endpoint is disabled or deleted before the delivery is sent";
const REPLAYED = "the caller replays the delivery";

interface WebhookDeliveryMachineTypes {
	events?: WebhookDeliveryEvent;
}

const webhookDeliveryMachineTypes: WebhookDeliveryMachineTypes = {};

export const webhookDeliveryMachine = setup({
	types: webhookDeliveryMachineTypes,
	guards: {
		willRetry: ({ event }) =>
			event.type === "ATTEMPT_FAILED" &&
			event.retryable &&
			!event.attemptsExhausted,
		attemptsRemain: ({ event }) =>
			event.type === "JOB_FAILED" && !event.attemptsExhausted,
	},
}).createMachine({
	id: "webhook_delivery",
	initial: WebHookStatus.PENDING,
	states: {
		[WebHookStatus.PENDING]: {
			on: {
				CLAIM: { target: WebHookStatus.PROCESSING, description: CLAIMED },
				THROTTLE: { target: WebHookStatus.PENDING, description: THROTTLED },
				JOB_FAILED: [
					{
						target: WebHookStatus.RETRYING,
						guard: "attemptsRemain",
						description: ERRORED_WITH_ATTEMPTS_LEFT,
					},
					{
						target: WebHookStatus.FAILED,
						description: ERRORED_ON_LAST_ATTEMPT,
					},
				],
				ENDPOINT_INACTIVE: {
					target: WebHookStatus.FAILED,
					description: ENDPOINT_INACTIVE,
				},
				REPLAY: { target: WebHookStatus.PENDING, description: REPLAYED },
			},
		},
		[WebHookStatus.PROCESSING]: {
			on: {
				SUCCEED: {
					target: WebHookStatus.SUCCEEDED,
					description: "the endpoint answers with a 2xx status",
				},
				ATTEMPT_FAILED: [
					{
						target: WebHookStatus.RETRYING,
						guard: "willRetry",
						description:
							"an attempt before the last gets no 2xx answer or cannot be signed, and the next attempt is scheduled",
					},
					{
						target: WebHookStatus.FAILED,
						description:
							"the endpoint answers 410, its URL is refused, or the last attempt gets no 2xx answer",
					},
				],
				JOB_FAILED: [
					{
						target: WebHookStatus.RETRYING,
						guard: "attemptsRemain",
						description: ERRORED_WITH_ATTEMPTS_LEFT,
					},
					{
						target: WebHookStatus.FAILED,
						description: ERRORED_ON_LAST_ATTEMPT,
					},
				],
				RECOVER_STALE: {
					target: WebHookStatus.PENDING,
					description:
						"a send is still in progress with no result after its time limit",
				},
			},
		},
		[WebHookStatus.SUCCEEDED]: {
			on: {
				REPLAY: { target: WebHookStatus.PENDING, description: REPLAYED },
			},
		},
		[WebHookStatus.FAILED]: {
			on: {
				REPLAY: { target: WebHookStatus.PENDING, description: REPLAYED },
			},
		},
		[WebHookStatus.RETRYING]: {
			on: {
				CLAIM: { target: WebHookStatus.PROCESSING, description: CLAIMED },
				THROTTLE: { target: WebHookStatus.RETRYING, description: THROTTLED },
				JOB_FAILED: [
					{
						target: WebHookStatus.RETRYING,
						guard: "attemptsRemain",
						description: ERRORED_WITH_ATTEMPTS_LEFT,
					},
					{
						target: WebHookStatus.FAILED,
						description: ERRORED_ON_LAST_ATTEMPT,
					},
				],
				ENDPOINT_INACTIVE: {
					target: WebHookStatus.FAILED,
					description: ENDPOINT_INACTIVE,
				},
				REPLAY: { target: WebHookStatus.PENDING, description: REPLAYED },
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
