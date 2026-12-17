import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActor } from "xstate";

import {
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
	type CheckoutPayment,
	type CheckoutStatus,
} from "../src/checkout";
import {
	checkoutFlowMachine,
	PAYMENT_FLOW_STATUS_EVENT,
	paymentFlowView,
	prepaidCreditsFlowMachine,
	type PrepaidCreditsSubmission,
} from "../src/payment-flow";
import { PREPAID_RECEIPT_DELAY_MS } from "../src/prepaid-credits";

const payment: CheckoutPayment = {
	email: "ada@example.com",
	firstName: "Ada",
	lastName: "Lovelace",
	phoneNumber: "+254712345678",
	business: false,
	paymentMethod: "mpesa",
	network: "mpesa",
};

const submission: PrepaidCreditsSubmission = {
	request: { amount: 500, network: "mpesa", phoneNumber: "+254712345678" },
	networkLabel: "M-Pesa",
};

function checkout(status: CheckoutStatus = "idle") {
	const actor = createActor(checkoutFlowMachine, { input: { status } });
	const emitted: string[] = [];
	actor.on("*", (event) => emitted.push(event.type));
	actor.start();
	const host = (next: CheckoutStatus) =>
		actor.send(PAYMENT_FLOW_STATUS_EVENT[next]);
	const view = () => paymentFlowView(actor.getSnapshot());
	return { actor, emitted, host, view };
}

describe("payment flow", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("starts in the host's status, with the receipt already shown for succeeded", () => {
		for (const status of ["idle", "processing", "failed"] as const) {
			const { actor, view } = checkout(status);
			expect(view()).toMatchObject({ status, receipt: false });
			actor.stop();
		}
		const { view } = checkout("succeeded");
		expect(view()).toEqual({
			status: "succeeded",
			phase: "paid",
			locked: true,
			receipt: true,
			receiptMounted: true,
			failureShown: false,
		});
	});

	it("locks while processing and succeeded, and nowhere else", () => {
		const { host, view } = checkout();
		expect(view().locked).toBe(false);
		host("processing");
		expect(view()).toMatchObject({ locked: true, phase: "pending" });
		host("succeeded");
		expect(view()).toMatchObject({ locked: true, phase: "paid" });
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS);
		expect(view()).toMatchObject({ locked: true, receipt: true });
		host("idle");
		expect(view().locked).toBe(false);
		host("failed");
		expect(view().locked).toBe(false);
	});

	it("shows the receipt after the delay and keeps it mounted through the fade-out", () => {
		const { host, view } = checkout();
		host("processing");
		host("succeeded");
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS - 1);
		expect(view()).toMatchObject({ receipt: false, receiptMounted: false });
		vi.advanceTimersByTime(1);
		expect(view()).toMatchObject({ receipt: true, receiptMounted: true });
		host("idle");
		expect(view()).toMatchObject({ receipt: false, receiptMounted: true });
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_EXIT_MS);
		expect(view()).toMatchObject({ receipt: false, receiptMounted: false });
	});

	it("drops the pending receipt when the host leaves succeeded before the delay", () => {
		const { host, view } = checkout();
		host("succeeded");
		host("idle");
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS * 2);
		expect(view()).toMatchObject({ receipt: false, receiptMounted: false });
	});

	it("emits pay only from idle and failed", () => {
		const { actor, emitted, host } = checkout();
		actor.send({ type: "PAY", request: payment });
		host("processing");
		actor.send({ type: "PAY", request: payment });
		host("succeeded");
		actor.send({ type: "PAY", request: payment });
		host("failed");
		actor.send({ type: "PAY", request: payment });
		expect(emitted).toEqual(["pay", "pay"]);
	});

	it("dismisses a failure on an invalid resubmit and shows it again on a valid one", () => {
		const { actor, host, view } = checkout();
		host("failed");
		expect(view().failureShown).toBe(true);
		actor.send({ type: "SUBMIT_INVALID" });
		expect(view().failureShown).toBe(false);
		actor.send({ type: "PAY", request: payment });
		expect(view().failureShown).toBe(true);
		actor.send({ type: "SUBMIT_INVALID" });
		host("idle");
		host("failed");
		expect(view().failureShown).toBe(true);
	});

	it("hands retry to the host when it takes it", () => {
		const { actor, emitted, host } = checkout();
		actor.send({ type: "PAY", request: payment });
		host("failed");
		actor.send({ type: "RETRY", hostRetries: true });
		expect(emitted).toEqual(["pay", "retry"]);
	});

	it("resends the last request when the host does not take retry", () => {
		const actor = createActor(prepaidCreditsFlowMachine, {
			input: { status: "idle" },
		}).start();
		const sent: PrepaidCreditsSubmission[] = [];
		actor.on("pay", (event) => sent.push(event.request));
		expect(actor.getSnapshot().can({ type: "RETRY", hostRetries: false })).toBe(
			false,
		);
		actor.send({ type: "PAY", request: submission });
		actor.send(PAYMENT_FLOW_STATUS_EVENT.failed);
		expect(actor.getSnapshot().can({ type: "RETRY", hostRetries: false })).toBe(
			true,
		);
		actor.send({ type: "RETRY", hostRetries: false });
		expect(sent).toEqual([submission, submission]);
		expect(actor.getSnapshot().context.request).toBe(submission);
	});

	it("offers no retry when failed before any request and the host does not take it", () => {
		const actor = createActor(prepaidCreditsFlowMachine, {
			input: { status: "failed" },
		}).start();
		expect(actor.getSnapshot().can({ type: "RETRY", hostRetries: false })).toBe(
			false,
		);
		expect(actor.getSnapshot().can({ type: "RETRY", hostRetries: true })).toBe(
			true,
		);
	});

	it("waits PREPAID_RECEIPT_DELAY_MS before the prepaid receipt", () => {
		const actor = createActor(prepaidCreditsFlowMachine, {
			input: { status: "processing" },
		}).start();
		actor.send(PAYMENT_FLOW_STATUS_EVENT.succeeded);
		vi.advanceTimersByTime(PREPAID_RECEIPT_DELAY_MS - 1);
		expect(paymentFlowView(actor.getSnapshot()).receipt).toBe(false);
		vi.advanceTimersByTime(1);
		expect(paymentFlowView(actor.getSnapshot()).receipt).toBe(true);
	});

	it("cancels its timers when stopped", () => {
		const { actor, host } = checkout();
		host("succeeded");
		actor.stop();
		expect(vi.getTimerCount()).toBe(0);
	});
});
