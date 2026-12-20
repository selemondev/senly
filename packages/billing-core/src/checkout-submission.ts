import type { CheckoutPayment } from "./checkout";
import type { CheckoutPayInput } from "./checkout-client";
import type { CheckoutClient } from "./checkout-client-store";

export type CheckoutSubmissionSuccess = {
	type: "HOST_SUCCEEDED";
	reference: string | null;
	noPaymentRequired?: true;
};

export type CheckoutSubmissionUpdate =
	| { type: "HOST_PROCESSING" }
	| CheckoutSubmissionSuccess
	| { type: "HOST_FAILED"; promptEnded: boolean };

type Notify = (update: CheckoutSubmissionUpdate) => void;
type Attempt = { client: CheckoutClient; input: CheckoutPayInput };

function matches(
	previous: CheckoutPayInput,
	selection: CheckoutPayInput["selection"],
	customer: CheckoutPayInput["customer"],
) {
	const prior = previous.selection;
	if (
		previous.customer?.email !== customer?.email ||
		previous.customer?.firstName !== customer?.firstName ||
		previous.customer?.lastName !== customer?.lastName
	)
		return false;
	if ("id" in selection) return "id" in prior && prior.id === selection.id;
	return (
		"type" in prior &&
		prior.type === "mobile_money" &&
		selection.type === "mobile_money" &&
		prior.network === selection.network &&
		prior.phone === selection.phone
	);
}

/** One instance per mounted checkout. The host owns the client and may share it with other views. */
export function createCheckoutSubmission() {
	let retryable: Attempt | null = null;
	let active: AbortController | null = null;
	let release: (() => void) | undefined;

	function stop() {
		active?.abort();
		active = null;
		release?.();
		release = undefined;
	}

	async function submit(attempt: Attempt, notify: Notify) {
		stop();
		retryable = attempt;
		const controller = new AbortController();
		active = controller;
		const { client, input } = attempt;
		notify({ type: "HOST_PROCESSING" });
		try {
			const result = await client.transport.pay(input, controller.signal);
			if (controller.signal.aborted) return;
			if (result.nextAction.type === "complete") {
				active = null;
				retryable = null;
				notify({
					type: "HOST_SUCCEEDED",
					reference: null,
					noPaymentRequired: true,
				});
				return;
			}
			const previous = client.getSnapshot().attempt;
			const unsubscribe = client.subscribe(() => {
				const view = client.getSnapshot().attempt;
				if (
					controller.signal.aborted ||
					!view ||
					view === previous ||
					view.type !== "mobile_money" ||
					view.stage === "awaiting_approval"
				)
					return;
				stop();
				retryable = null;
				if (view.stage === "succeeded")
					notify({ type: "HOST_SUCCEEDED", reference: view.reference });
				else notify({ type: "HOST_FAILED", promptEnded: true });
			});
			release = unsubscribe;
			const endPoll = client.pollAttempt();
			if (controller.signal.aborted) {
				endPoll();
				return;
			}
			release = () => {
				unsubscribe();
				endPoll();
			};
		} catch {
			if (controller.signal.aborted) return;
			stop();
			notify({ type: "HOST_FAILED", promptEnded: false });
		}
	}

	return {
		pay(
			client: CheckoutClient,
			payment: CheckoutPayment,
			savedId: string | null,
			notify: Notify,
		) {
			const { email, firstName, lastName, network, phoneNumber } = payment;
			const customer = { email, firstName, lastName };
			let selection: CheckoutPayInput["selection"];
			if (savedId !== null) selection = { id: savedId };
			else if (network)
				selection = {
					type: "mobile_money",
					network,
					channel: "prompt",
					phone: phoneNumber,
				};
			else return false;
			const idempotencyKey =
				retryable?.client === client &&
				matches(retryable.input, selection, customer)
					? retryable.input.idempotencyKey
					: (globalThis.crypto?.randomUUID?.() ??
						`${Date.now()}-${Math.random()}`);
			void submit(
				{ client, input: { selection, customer, idempotencyKey } },
				notify,
			);
			return true;
		},
		retry(client: CheckoutClient, notify: Notify) {
			if (retryable?.client !== client) return false;
			void submit(retryable, notify);
			return true;
		},
		invalidate() {
			retryable = null;
		},
		reset() {
			retryable = null;
			stop();
		},
	};
}
