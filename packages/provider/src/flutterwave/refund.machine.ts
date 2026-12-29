import { initialTransition, setup, transition } from "xstate";

import type { PaymentMoney } from "../contract";
import { matchesAmount, readMoney } from "../payments/decimal";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Channel } from "./methods";
import type { Refund, RefundIdentity } from "./records";

const pending = new Set([
	"completed",
	"pending",
	"pending-momo",
	"pending-bank-transfer",
	"pending-mpgs",
	"processing",
]);

const paid = new Map<string, readonly Channel[]>([
	["completed-bank-transfer", ["bank_transfer", "ussd"]],
	["completed-momo", ["mpesa", "mobile_money"]],
	["completed-mpgs", ["card"]],
	["completedmpgs", ["card"]],
	["completed-preauth", ["card"]],
]);

interface Verification {
	input: Refund;
	context: Refund;
	events: { type: "PAYMENT"; channel: string };
}

const refundMachine = setup({
	// SAFETY: XState uses these declarations for type inference only.
	types: {} as Verification,
	guards: {
		pending: ({ context }) => pending.has(context.status),
		failed: ({ context }) => context.status === "failed",
		paid: ({ context }) => paid.has(context.status),
		disbursementFailed: ({ context }) =>
			context.meta?.disburse_status === "failed",
		disbursementUnknown: ({ context }) => !context.meta?.disburse_status,
		paidToSource: ({ context, event }) => {
			const status = context.meta?.disburse_status;
			return (
				(!status || ["successful", "success", "completed"].includes(status)) &&
				paid
					.get(context.status)
					?.some((channel) => channel === event.channel) === true
			);
		},
	},
}).createMachine({
	id: "flutterwaveRefund",
	initial: "checkingRefund",
	context: ({ input }) => input,
	states: {
		checkingRefund: {
			always: [
				{ guard: "failed", target: "checkingFailure" },
				{ guard: "disbursementFailed", target: "conflict" },
				{ guard: "pending", target: "pending" },
				{ guard: "paid", target: "checkingDestination" },
				{ target: "incomplete" },
			],
		},
		checkingFailure: {
			always: [
				{ guard: "disbursementFailed", target: "failed" },
				{ guard: "disbursementUnknown", target: "failed" },
				{ target: "conflict" },
			],
		},
		checkingDestination: {
			on: {
				PAYMENT: [
					{ guard: "paidToSource", target: "paid" },
					{ target: "conflict" },
				],
			},
		},
		pending: { type: "final" },
		incomplete: { type: "final" },
		conflict: { type: "final" },
		failed: { type: "final" },
		paid: { type: "final" },
	},
});

export function verifyRefund(
	record: Refund,
	payment: { total: PaymentMoney; channel: string },
	listed?: RefundIdentity,
) {
	const money = readMoney(record.amount_refunded, payment.total.currency);
	if (
		!money ||
		money.amount <= 0 ||
		money.amount > payment.total.amount ||
		(listed && !matchesAmount(money, listed.amount_refunded))
	)
		return conflictingEvidence();
	let [state] = initialTransition(refundMachine, record);
	if (state.matches("checkingDestination"))
		[state] = transition(refundMachine, state, {
			type: "PAYMENT",
			channel: payment.channel,
		});
	switch (state.value) {
		case "pending":
			return { status: "pending" } as const;
		case "incomplete":
			return incompleteEvidence();
		case "paid":
		case "failed":
			return {
				status: "verify",
				outcome: state.matches("paid") ? "succeeded" : "failed",
				money,
			} as const;
		default:
			return conflictingEvidence();
	}
}
