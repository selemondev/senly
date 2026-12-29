import { compareMoney, money, subtractMoney } from "@senly/shared";
import { setup } from "xstate";

import type { RefundInput } from "../contract";
import type { Capture } from "./records";

type Original = {
	type: "CHECK_ORIGINAL";
	refund: Pick<RefundInput, "money" | "originalTransactionId">;
	intent: Capture | undefined;
};

export type RequestPurpose = "collect" | "refund" | "read";
export type RequestEvent = { type: "GET" } | { type: "POST" } | Original;

interface RequestTypes {
	input: RequestPurpose;
	context: { purpose: RequestPurpose };
	events: RequestEvent;
}

function refundable({ event: { refund, intent } }: { event: Original }) {
	if (
		!intent ||
		intent.id !== refund.originalTransactionId ||
		intent.currency !== refund.money.currency
	)
		return false;
	const charge = intent.latest_charge;
	if (charge.disputed || charge.refunded) return false;
	const remaining = subtractMoney(
		money(charge.amount_captured, charge.currency),
		money(charge.amount_refunded, charge.currency),
	);
	return compareMoney(refund.money, remaining) <= 0;
}

export const requestMachine = setup({
	// SAFETY: XState reads the type declarations only at compile time.
	types: {} as RequestTypes,
	guards: {
		checkout: ({ context }) => context.purpose === "collect",
		refund: ({ context }) => context.purpose === "refund",
		readOnly: ({ context }) => context.purpose === "read",
	},
}).createMachine({
	id: "stripeRequest",
	context: ({ input }) => ({ purpose: input }),
	initial: "ready",
	states: {
		ready: {
			on: {
				GET: [
					{ guard: "refund", target: "checkingOriginal" },
					{ guard: "readOnly", target: "read" },
				],
				POST: { guard: "checkout", target: "submitted" },
			},
		},
		checkingOriginal: {
			on: {
				CHECK_ORIGINAL: [
					{ guard: refundable, target: "refundable" },
					{ target: "refused" },
				],
			},
		},
		refused: { type: "final" },
		refundable: { on: { POST: "submitted" } },
		read: { type: "final" },
		submitted: { type: "final" },
	},
});
