import { initialTransition, setup, transition } from "xstate";

import type { QueryInput } from "../contract";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../payments/lifecycle";
import type { Connection } from "./client";
import { apiErrors } from "./errors";
import type { Refund, Transaction } from "./records";

const payment = definePaymentLifecycle({
	pending: ["abandoned", "pending", "queued", "processing", "ongoing"],
	failed: "failed",
	succeeded: "success",
	unknown: "conflicting_evidence",
});

const refund = definePaymentLifecycle({
	pending: ["pending", "processing"],
	failed: "failed",
	succeeded: "processed",
	unknown: "incomplete_evidence",
});

interface Verification {
	input: {
		mode: Connection["mode"];
		account: string;
		query: QueryInput;
		checkoutTag: string | undefined;
		record: Transaction | Refund;
	};
	context: Verification["input"];
	events: { type: "EVIDENCE"; value: string } | { type: "RESOLVE" };
}

export const verificationMachine = setup({
	// SAFETY: XState reads these declarations only for type inference.
	types: {} as Verification,
	guards: {
		differentRecord: ({
			context: { account, mode, query, checkoutTag, record },
		}) =>
			record.reference !== query.reference ||
			record.domain !== mode ||
			(record.integration !== undefined && record.integration !== account) ||
			("metadata" in record &&
				record.metadata.senly !== undefined &&
				record.metadata.senly !== checkoutTag),
		missingCheckoutProof: ({ context: { query, record } }) => {
			if (!("metadata" in record) || record.metadata.senly) return false;
			if (query.evidence?.length) return true;
			// Older checkouts have no tag. A lost response leaves only Paystack's integration ID.
			return (
				query.providerReference === null &&
				record.integration === undefined &&
				payment(record.status).status === "verify"
			);
		},
	},
}).createMachine({
	id: "paystackVerification",
	context: ({ input }) => input,
	initial: "checkingRecord",
	states: {
		checkingRecord: {
			always: [
				{ guard: "differentRecord", target: "conflict" },
				{ guard: "missingCheckoutProof", target: "incomplete" },
				{ target: "checkingEvidence" },
			],
		},
		checkingEvidence: {
			on: {
				EVIDENCE: [
					{
						guard: ({ context: { checkoutTag }, event }) =>
							event.value === checkoutTag,
					},
					{
						guard: ({ context: { record }, event }) =>
							"metadata" in record &&
							record.status !== "failed" &&
							(event.value === "charge.success" || event.value === record.id),
					},
					{
						guard: ({ context: { record }, event }) =>
							"transaction" in record && event.value === record.id,
					},
					{ target: "conflict" },
				],
				RESOLVE: [
					{
						guard: ({ context: { record } }) =>
							"metadata" in record && record.status === "reversed",
						target: "reversed",
					},
					{
						guard: ({ context: { record } }) =>
							"transaction" in record && record.status === "needs-attention",
						target: "attention",
					},
					{ target: "matched" },
				],
			},
		},
		matched: { type: "final" },
		reversed: { type: "final" },
		attention: { type: "final" },
		incomplete: { type: "final" },
		conflict: { type: "final" },
	},
});

export function verify(
	connection: Connection,
	input: QueryInput,
	record: Transaction | Refund,
) {
	const { account, mode } = connection;
	let [state] = initialTransition(verificationMachine, {
		account,
		mode,
		query: input,
		checkoutTag:
			"metadata" in record ? connection.tag(input.reference) : undefined,
		record,
	});
	for (const value of input.evidence ?? []) {
		if (state.status === "done") break;
		[state] = transition(verificationMachine, state, {
			type: "EVIDENCE",
			value,
		});
	}
	if (state.matches("checkingEvidence"))
		[state] = transition(verificationMachine, state, { type: "RESOLVE" });
	switch (state.value) {
		case "reversed":
			return { ...conflictingEvidence(), error: apiErrors.PAYSTACK_REVERSED };
		case "attention":
			return {
				...incompleteEvidence(),
				error: apiErrors.PAYSTACK_REFUND_NEEDS_ATTENTION,
			};
		case "incomplete":
			return incompleteEvidence();
		case "matched":
			return "metadata" in record
				? payment(record.status)
				: refund(record.status);
		default:
			return conflictingEvidence();
	}
}
