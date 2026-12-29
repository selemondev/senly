import { initialTransition, setup, transition } from "xstate";

import type { PaymentMoney, QueryResult } from "../contract";
import { matchesAmount } from "../payments/decimal";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../payments/lifecycle";
import type { Connection } from "./client";
import { type Channel, channelFor, methods } from "./methods";
import { matchesCharge, paidInFull } from "./payment";
import { nonzero, type Payment, type Session } from "./records";

const chargeState = definePaymentLifecycle({
	pending: ["created", "open", "processing"],
	failed: ["failed", "expired", "cancelled", "incomplete"],
	succeeded: "succeeded",
	unknown: "conflicting_evidence",
});

function outcome(code: string) {
	const state = chargeState(code);
	return state.status === "verify" ? state.outcome : state.status;
}

function waiting(session: Session) {
	if (session.completed_at || session.payment_status === "succeeded")
		return false;
	if (!session.charge) return true;
	const status = outcome(session.charge.status);
	return status === "failed" || status === "pending";
}

interface CheckoutTypes {
	context: Session;
	input: Session;
	events: { type: "PAYMENT"; payment: Payment };
}

const checkoutMachine = setup({
	// SAFETY: XState uses these declarations only for type inference.
	types: {} as CheckoutTypes,
	guards: {
		open: ({ context }) => context.status === "open" && waiting(context),
		closed: ({ context }) =>
			(context.status === "expired" || context.status === "cancelled") &&
			!context.completed_at &&
			context.payment_status !== "succeeded" &&
			context.payment_status !== "processing",
		complete: ({ context }) =>
			context.status === "completed" &&
			context.charge?.status === "succeeded" &&
			(context.payment_status == null ||
				context.payment_status === "succeeded"),
	},
}).createMachine({
	id: "bachsCheckout",
	context: ({ input }) => input,
	initial: "checking",
	states: {
		checking: {
			always: [
				{ guard: "open", target: "pending" },
				{ guard: "closed", target: "checkingClosure" },
				{ guard: "complete", target: "checkingPayment" },
				{ target: "conflict" },
			],
		},
		checkingClosure: {
			always: [
				{ guard: ({ context }) => !!context.charge, target: "checkingPayment" },
				{ target: "failed" },
			],
		},
		checkingPayment: {
			on: {
				PAYMENT: [
					{
						guard: ({ context, event }) =>
							event.payment.status !== context.charge?.status,
						target: "conflict",
					},
					{
						guard: ({ event }) => outcome(event.payment.status) === "pending",
						target: "pending",
					},
					{
						guard: ({ event }) => outcome(event.payment.status) === "failed",
						target: "failed",
					},
					{
						guard: ({ context, event }) =>
							context.status === "completed" &&
							outcome(event.payment.status) === "succeeded",
						target: "paid",
					},
					{ target: "conflict" },
				],
			},
		},
		pending: { type: "final" },
		failed: { type: "final" },
		paid: { type: "final" },
		conflict: { type: "final" },
	},
});

export async function verifyCheckout(
	connection: Connection,
	id: string,
	reference: string,
	session: Session,
	total: PaymentMoney,
	getPayment: (id: string) => Promise<Payment | undefined>,
): Promise<QueryResult> {
	const { charge, metadata } = session;
	const channels = metadata.senly_channels;
	const tag = connection.tag(reference, total, channels);
	if (
		!connection.owns(session) ||
		session.checkout_id !== id ||
		session.reference !== reference ||
		tag !== metadata.senly ||
		(session.billing_currency && session.billing_currency !== total.currency)
	)
		return conflictingEvidence();

	if (
		charge &&
		((charge.checkout_id && charge.checkout_id !== id) ||
			(charge.reference && charge.reference !== reference) ||
			!matchesCharge(connection, charge, total, metadata))
	)
		return conflictingEvidence();

	let [state] = initialTransition(checkoutMachine, session);
	let payment: Payment | undefined;
	if (state.matches("checkingPayment") && charge) {
		payment = await getPayment(charge.payment_id);
		if (!payment) return incompleteEvidence();
		if (
			payment.checkout_id !== id ||
			payment.payment_id !== charge.payment_id ||
			payment.reference !== reference ||
			!matchesCharge(connection, payment, total, metadata)
		)
			return conflictingEvidence();
		[state] = transition(checkoutMachine, state, { type: "PAYMENT", payment });
	}

	let channel: Channel | undefined;
	for (const method of [
		session.payment_method,
		charge?.payment_method,
		payment?.payment_method,
	]) {
		if (method == null) continue;
		const selected = channelFor(method, total.currency);
		if (
			!selected ||
			!channels.includes(selected) ||
			(channel && channel !== selected)
		)
			return conflictingEvidence();
		channel = selected;
	}
	const proof = {
		account: connection.account,
		reference,
		providerReference: id,
		money: total,
	};
	switch (state.value) {
		case "pending":
			return { status: "pending" };
		case "failed":
			if (nonzero(charge?.amount_paid) || nonzero(payment?.amount_paid))
				return conflictingEvidence();
			return {
				...proof,
				status: "failed",
				channel: channel ?? channels[0],
				providerCode: session.status,
			};
		case "paid":
			if (
				!channel ||
				!payment?.payment_method ||
				!payment.completed_at ||
				!payment.amount_paid
			)
				return incompleteEvidence();
			if (
				!paidInFull(payment, total) ||
				(charge?.amount_paid && !matchesAmount(total, charge.amount_paid)) ||
				nonzero(charge?.amount_remaining)
			)
				return conflictingEvidence();
			return {
				...proof,
				status: "succeeded",
				channel,
				refundable:
					payment.is_refundable === true &&
					methods[channel].refundable &&
					(!payment.settlement_currency ||
						payment.settlement_currency === total.currency),
				transactionId: payment.payment_id,
				occurredAt: payment.completed_at,
			};
		default:
			return conflictingEvidence();
	}
}
