import { assign, initialTransition, setup, transition } from "xstate";

import type { QueryInput, QueryResult } from "../../index";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../../payments/lifecycle";
import type { Connection } from "../http/connection";
import { STK_FINAL_FAILURE_CODES } from "../protocol/callbacks";
import type { STKQueryResponse } from "../protocol/messages";
import type { StkEvidence } from "./stk-callback";

const lifecycle = definePaymentLifecycle({
	failed: [...STK_FINAL_FAILURE_CODES],
	succeeded: "0",
	unknown: "pending",
});

type Accepted = Extract<StkEvidence, { type: "accepted" }>;
type Notification = Extract<StkEvidence, { type: "callback" }>;

function mergeNotification(
	left: Notification,
	right: Notification,
): Notification | null {
	if (
		left.checkout !== right.checkout ||
		left.merchant !== right.merchant ||
		left.code !== right.code ||
		(left.money && right.money && left.money.amount !== right.money.amount) ||
		(left.phone && right.phone && left.phone !== right.phone) ||
		(left.receipt && right.receipt && left.receipt !== right.receipt) ||
		(left.occurredAt !== undefined &&
			right.occurredAt !== undefined &&
			left.occurredAt !== right.occurredAt)
	)
		return null;
	return {
		...left,
		money: left.money ?? right.money,
		phone: left.phone ?? right.phone,
		receipt: left.receipt ?? right.receipt,
		occurredAt: left.occurredAt ?? right.occurredAt,
	};
}

interface StkVerification {
	context: { accepted?: Accepted; callback?: Notification | null };
	events: StkEvidence | { type: "query"; response: STKQueryResponse };
}

export const stkMachine = setup({
	// SAFETY: XState uses these fields for inference only.
	types: {} as StkVerification,
	guards: {
		conflict: ({ context: { accepted, callback } }) =>
			callback === null ||
			!!(
				accepted &&
				callback &&
				(accepted.checkout !== callback.checkout ||
					accepted.merchant !== callback.merchant ||
					(callback.phone && accepted.phone !== callback.phone))
			),
	},
}).createMachine({
	id: "darajaStk",
	context: {},
	initial: "awaitingAcknowledgement",
	on: {
		accepted: [
			{ guard: ({ context }) => !!context.accepted, target: ".conflict" },
			{
				actions: assign({ accepted: ({ event }) => event }),
				target: ".checking",
			},
		],
		callback: {
			actions: assign({
				callback: ({ context, event }) =>
					context.callback ? mergeNotification(context.callback, event) : event,
			}),
			target: ".checking",
		},
	},
	states: {
		awaitingAcknowledgement: {},
		checking: {
			always: [
				{ guard: "conflict", target: "conflict" },
				{
					guard: ({ context: { accepted, callback } }) =>
						!!accepted &&
						!!callback?.money &&
						callback.money.amount !== accepted.requested.amount,
					target: "amountMismatch",
				},
				{ guard: ({ context }) => !!context.accepted, target: "querying" },
				{ target: "awaitingAcknowledgement" },
			],
		},
		querying: {
			on: {
				query: [
					{
						guard: ({ event }) => event.response.ResponseCode !== "0",
						target: "pending",
					},
					{
						guard: ({ context: { accepted }, event: { response } }) =>
							response.CheckoutRequestID !== accepted?.checkout ||
							response.MerchantRequestID !== accepted.merchant,
						target: "conflict",
					},
					{
						guard: ({ context: { callback }, event }) =>
							!!callback && callback.code !== event.response.ResultCode,
						target: "conflict",
					},
					{
						guard: ({ event }) =>
							lifecycle(event.response.ResultCode).status === "pending",
						target: "pending",
					},
					{
						guard: ({ event }) => event.response.ResultCode !== "0",
						target: "failed",
					},
					{
						guard: ({ context: { callback } }) =>
							!callback?.money ||
							!callback.phone ||
							callback.occurredAt === undefined,
						target: "incomplete",
					},
					{
						guard: ({ context }) => !context.callback?.receipt,
						target: "missingReceipt",
					},
					{ target: "confirmed" },
				],
			},
		},
		amountMismatch: { type: "final" },
		conflict: { type: "final" },
		pending: { type: "final" },
		incomplete: { type: "final" },
		failed: { type: "final" },
		missingReceipt: { type: "final" },
		confirmed: { type: "final" },
	},
});

export function verifyPrompt(
	{ account, client }: Connection,
	open: (value: string) => StkEvidence | null | undefined,
) {
	return async (
		input: QueryInput,
		signal: AbortSignal,
	): Promise<QueryResult> => {
		let [state] = initialTransition(stkMachine);
		for (const value of new Set(input.evidence)) {
			const record = open(value);
			if (
				!record ||
				record.reference !== input.reference ||
				(input.providerReference !== null &&
					input.providerReference !== record.checkout)
			)
				return conflictingEvidence();
			[state] = transition(stkMachine, state, record);
			if (state.matches("conflict")) return conflictingEvidence();
			if (state.matches("amountMismatch"))
				return { status: "review", reason: "payment_mismatch" };
		}
		const { accepted, callback } = state.context;
		if (!accepted) return incompleteEvidence();

		const response = await client.stkQuery(
			{ checkout_request_id: accepted.checkout },
			{ signal },
		);
		[state] = transition(stkMachine, state, { type: "query", response });

		const proof = {
			account,
			reference: accepted.reference,
			providerReference: accepted.checkout,
			channel: "mpesa",
		};
		switch (state.value) {
			case "conflict":
				return conflictingEvidence();
			case "pending":
				return { status: "pending" };
			case "failed":
				return {
					...proof,
					status: "failed",
					providerCode: response.ResultCode,
					money: accepted.requested,
				};
			case "confirmed":
			case "missingReceipt": {
				if (!callback?.money || callback.occurredAt === undefined)
					return incompleteEvidence();
				const occurredAt = new Date(callback.occurredAt);
				const { money, receipt } = callback;
				return receipt
					? {
							...proof,
							status: "succeeded",
							money,
							transactionId: receipt,
							occurredAt,
						}
					: {
							...proof,
							status: "confirmed_without_receipt",
							money,
							observedAt: occurredAt,
						};
			}
			default:
				return incompleteEvidence();
		}
	};
}
