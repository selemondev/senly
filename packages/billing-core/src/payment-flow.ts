import { emit, enqueueActions, raise, setup } from "xstate";

import {
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
	type CheckoutPayment,
	type CheckoutPayPhase,
	type CheckoutStatus,
	checkoutPayPhase,
} from "./checkout";
import {
	PREPAID_RECEIPT_DELAY_MS,
	type PrepaidCreditsTopUpRequest,
} from "./prepaid-credits";

export type PaymentFlowStatus = CheckoutStatus;

/** Events a component sends to its payment flow; `HOST_*` mirror the host's `status` prop. */
export type PaymentFlowEvent<TRequest> =
	| { type: "HOST_IDLE" }
	| { type: "HOST_PROCESSING" }
	| { type: "HOST_SUCCEEDED" }
	| { type: "HOST_FAILED" }
	| { type: "PAY"; request: TRequest }
	| { type: "SUBMIT_INVALID" }
	| { type: "RETRY"; hostRetries: boolean }
	| { type: "RECEIPT_SHOWN" };

/** `pay` asks the host to start a payment; `retry` hands the retry to the host's `onRetry`. */
export type PaymentFlowEmitted<TRequest> =
	| { type: "pay"; request: TRequest }
	| { type: "retry" };

/** `request` restores the last request when a component recreates its flow, for example after being hidden. */
export type PaymentFlowInput<TRequest> = {
	status: PaymentFlowStatus;
	request?: TRequest | null;
};

export type PaymentFlowContext<TRequest> = {
	initialStatus: PaymentFlowStatus;
	request: TRequest | null;
};

export type PaymentFlowTag =
	| PaymentFlowStatus
	| "locked"
	| "receipt"
	| "receiptMounted"
	| "failureShown";

/** The event that mirrors each host status. */
export const PAYMENT_FLOW_STATUS_EVENT = {
	idle: { type: "HOST_IDLE" },
	processing: { type: "HOST_PROCESSING" },
	succeeded: { type: "HOST_SUCCEEDED" },
	failed: { type: "HOST_FAILED" },
} as const satisfies Record<PaymentFlowStatus, { type: string }>;

type PaymentFlowMachineTypes<TRequest> = {
	context: PaymentFlowContext<TRequest>;
	events: PaymentFlowEvent<TRequest>;
	emitted: PaymentFlowEmitted<TRequest>;
	input: PaymentFlowInput<TRequest>;
	tags: PaymentFlowTag;
};

/** Builds the payment flow shared by Checkout and PrepaidCredits for one request type. */
export function createPaymentFlowMachine<TRequest>(receiptDelayMs: number) {
	return setup({
		// SAFETY: XState v5 setup() uses `types` strictly as a compile-time phantom type carrier and never reads it at runtime.
		types: {} as PaymentFlowMachineTypes<TRequest>,
		guards: {
			startsAs: ({ context }, params: { status: PaymentFlowStatus }) =>
				context.initialStatus === params.status,
			hostRetries: ({ event }) => event.type === "RETRY" && event.hostRetries,
			hasRequest: ({ context }) => context.request !== null,
		},
		actions: {
			pay: enqueueActions(({ event, enqueue }) => {
				if (event.type !== "PAY") return;
				enqueue.assign({ request: event.request });
				enqueue.emit({ type: "pay", request: event.request });
			}),
			resend: enqueueActions(({ context, enqueue }) => {
				if (context.request !== null)
					enqueue.emit({ type: "pay", request: context.request });
			}),
			hostRetry: emit({ type: "retry" }),
			showReceipt: raise({ type: "RECEIPT_SHOWN" }),
		},
		delays: {
			receiptDelay: receiptDelayMs,
			receiptExit: CHECKOUT_RECEIPT_EXIT_MS,
		},
	}).createMachine({
		id: "paymentFlow",
		type: "parallel",
		context: ({ input }) => ({
			initialStatus: input.status,
			request: input.request ?? null,
		}),
		states: {
			payment: {
				initial: "boot",
				states: {
					boot: {
						always: [
							{
								guard: { type: "startsAs", params: { status: "processing" } },
								target: "processing",
							},
							{
								guard: { type: "startsAs", params: { status: "succeeded" } },
								target: "succeeded.receipt",
							},
							{
								guard: { type: "startsAs", params: { status: "failed" } },
								target: "failed",
							},
							{ target: "idle" },
						],
					},
					idle: {
						tags: ["idle"],
						on: {
							HOST_PROCESSING: "processing",
							HOST_SUCCEEDED: "succeeded",
							HOST_FAILED: "failed",
							PAY: { actions: "pay" },
						},
					},
					processing: {
						tags: ["processing", "locked"],
						on: {
							HOST_IDLE: "idle",
							HOST_SUCCEEDED: "succeeded",
							HOST_FAILED: "failed",
						},
					},
					succeeded: {
						tags: ["succeeded", "locked"],
						initial: "paid",
						on: {
							HOST_IDLE: "idle",
							HOST_PROCESSING: "processing",
							HOST_FAILED: "failed",
						},
						states: {
							paid: { after: { receiptDelay: "receipt" } },
							receipt: { tags: ["receipt"], entry: "showReceipt" },
						},
					},
					failed: {
						tags: ["failed"],
						initial: "shown",
						on: {
							HOST_IDLE: "idle",
							HOST_PROCESSING: "processing",
							HOST_SUCCEEDED: "succeeded",
							PAY: { target: ".shown", actions: "pay" },
							RETRY: [
								{ guard: "hostRetries", actions: "hostRetry" },
								{ guard: "hasRequest", actions: "resend" },
							],
						},
						states: {
							shown: {
								tags: ["failureShown"],
								on: { SUBMIT_INVALID: "dismissed" },
							},
							dismissed: {},
						},
					},
				},
			},
			receiptView: {
				initial: "hidden",
				states: {
					hidden: { on: { RECEIPT_SHOWN: "shown" } },
					shown: {
						tags: ["receiptMounted"],
						on: {
							HOST_IDLE: "leaving",
							HOST_PROCESSING: "leaving",
							HOST_FAILED: "leaving",
						},
					},
					leaving: {
						tags: ["receiptMounted"],
						after: { receiptExit: "hidden" },
						on: { RECEIPT_SHOWN: "shown" },
					},
				},
			},
		},
	});
}

/** The parts of a payment flow snapshot the components read. */
export type PaymentFlowSnapshot<TRequest> = {
	readonly context: PaymentFlowContext<TRequest>;
	hasTag(tag: PaymentFlowTag): boolean;
	can(event: PaymentFlowEvent<TRequest>): boolean;
};

/** A top-up as PrepaidCredits submitted it, kept for the receipt and for a resend. */
export type PrepaidCreditsSubmission = {
	request: PrepaidCreditsTopUpRequest;
	networkLabel: string;
};

export const checkoutFlowMachine =
	/*#__PURE__*/ createPaymentFlowMachine<CheckoutPayment>(
		CHECKOUT_RECEIPT_DELAY_MS,
	);

export const prepaidCreditsFlowMachine =
	/*#__PURE__*/ createPaymentFlowMachine<PrepaidCreditsSubmission>(
		PREPAID_RECEIPT_DELAY_MS,
	);

export type PaymentFlowView = {
	status: PaymentFlowStatus;
	phase: CheckoutPayPhase;
	/** True while a payment is in flight or done: every field, choice and the discount stay read-only. */
	locked: boolean;
	receipt: boolean;
	/** The receipt stays mounted through its fade-out after the host leaves `succeeded`. */
	receiptMounted: boolean;
	/** False once a failure was dismissed by an invalid resubmit. */
	failureShown: boolean;
};

export function paymentFlowView<TRequest>(
	snapshot: PaymentFlowSnapshot<TRequest>,
): PaymentFlowView {
	const status: PaymentFlowStatus = snapshot.hasTag("processing")
		? "processing"
		: snapshot.hasTag("succeeded")
			? "succeeded"
			: snapshot.hasTag("failed")
				? "failed"
				: "idle";
	return {
		status,
		phase: checkoutPayPhase(status),
		locked: snapshot.hasTag("locked"),
		receipt: snapshot.hasTag("receipt"),
		receiptMounted: snapshot.hasTag("receiptMounted"),
		failureShown: snapshot.hasTag("failureShown"),
	};
}
