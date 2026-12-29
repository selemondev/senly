import { initialTransition, setup, transition } from "xstate";

import type { QueryResult } from "../contract";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Connection } from "./client";
import type { Capture, Session } from "./records";

interface CheckoutEvidence {
	session: Session;
	id: string;
	reference: string;
}

interface CheckoutTypes {
	input: CheckoutEvidence;
	context: CheckoutEvidence;
	events: { type: "CAPTURE"; intent: Capture } | { type: "CANCELED" };
}

export const checkoutMachine = setup({
	// SAFETY: XState reads the type declarations only at compile time.
	types: {} as CheckoutTypes,
	guards: {
		differentPayment: ({ context: { id, reference, session } }) =>
			session.id !== id ||
			session.client_reference_id !== reference ||
			session.metadata.senly_reference !== reference,
		expired: ({ context: { session } }) =>
			session.status === "expired" && session.payment_status === "unpaid",
		awaitingPayment: ({ context: { session } }) =>
			session.payment_status === "unpaid",
		paid: ({ context: { session } }) =>
			session.status === "complete" && session.payment_status === "paid",
	},
}).createMachine({
	id: "stripeCheckout",
	initial: "checkingSession",
	context: ({ input }) => input,
	states: {
		checkingSession: {
			always: [
				{ guard: "differentPayment", target: "conflict" },
				{ guard: "expired", target: "checkingExpiry" },
				{ guard: "awaitingPayment", target: "pending" },
				{ guard: "paid", target: "checkingCapture" },
				{ target: "conflict" },
			],
		},
		checkingExpiry: {
			always: {
				guard: ({ context }) => context.session.payment_intent === null,
				target: "expired",
			},
			on: { CANCELED: "expired" },
		},
		checkingCapture: {
			on: {
				CAPTURE: [
					{
						guard: ({ context: { session, reference }, event: { intent } }) =>
							intent.metadata.senly_reference === reference &&
							intent.currency === session.money.currency &&
							intent.amount_received === session.money.amount &&
							!intent.latest_charge.disputed &&
							!intent.latest_charge.refunded &&
							intent.latest_charge.amount_refunded === 0,
						target: "succeeded",
					},
					{ target: "conflict" },
				],
			},
		},
		pending: { type: "final" },
		expired: { type: "final" },
		succeeded: { type: "final" },
		conflict: { type: "final" },
	},
});

export function verifyCheckout(
	{ records, config }: Connection,
	evidence: CheckoutEvidence,
): QueryResult {
	const { id, reference, session } = evidence;
	const proof = {
		account: config.accountId,
		reference,
		channel: "card",
		providerReference: id,
		money: session.money,
	};
	let [state] = initialTransition(checkoutMachine, evidence);
	if (state.matches("checkingExpiry")) {
		const { data } = records.canceled.safeParse(session.payment_intent);
		if (
			!data ||
			data.metadata.senly_reference !== reference ||
			data.currency !== session.currency ||
			(data.latest_charge && data.latest_charge.payment_intent !== data.id)
		)
			return conflictingEvidence();
		[state] = transition(checkoutMachine, state, { type: "CANCELED" });
	}
	if (state.matches("expired"))
		return { ...proof, status: "failed", providerCode: "expired" };
	if (state.matches("pending")) return { status: "pending" };
	if (state.matches("checkingCapture")) {
		const { data: intent } = records.capture.safeParse(session.payment_intent);
		if (!intent) return incompleteEvidence();
		[state] = transition(checkoutMachine, state, { type: "CAPTURE", intent });
		if (state.matches("succeeded")) {
			return {
				...proof,
				status: "succeeded",
				transactionId: intent.id,
				occurredAt: intent.latest_charge.created,
			};
		}
	}
	return conflictingEvidence();
}
