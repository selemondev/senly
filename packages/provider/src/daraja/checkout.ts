import { initialTransition, transition } from "xstate";
import * as z from "zod";

import type {
	CallbackRequest,
	PaymentMoney,
	CollectInput,
	CollectPort,
	PayerResult,
	QueryInput,
	QueryResult,
} from "../index";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Connection } from "./account";
import { parseStkCallbackBody, stkCallbackSchema } from "./api/contracts";
import type { STKPushResponse } from "./api/messages";
import {
	readDarajaBody,
	tryNormalizePhoneNumber,
	formatTimestamp,
	parseDateTime,
	validTransaction,
} from "./api/values";
import { stkMachine } from "./checkout.machine";
import { query, send } from "./operations";
import { createEvidence, kesMoneySchema } from "./records";

const callbackIdentitySchema = z.object({
	reference: z.string().min(1),
	checkout: z.string().min(1),
	merchant: z.string().min(1),
});
const evidenceSchema = z.discriminatedUnion("type", [
	callbackIdentitySchema.extend({
		type: z.literal("accepted"),
		requested: kesMoneySchema,
		phone: z.string(),
	}),
	callbackIdentitySchema.extend({
		type: z.literal("callback"),
		code: z.string(),
		money: kesMoneySchema.optional(),
		receipt: z.string().optional(),
		occurredAt: z.int().optional(),
		phone: z.string().optional(),
	}),
]);
export type StkEvidence = z.output<typeof evidenceSchema>;

function createStkEvidence(connection: Connection) {
	const callbackEvidence = createEvidence(
		connection,
		"daraja-stk-v1",
		evidenceSchema,
	);
	const { digest, seal } = callbackEvidence;
	const phoneKey = (reference: string, phone: string) =>
		digest("payer", JSON.stringify([reference, phone]));

	function receive(request: CallbackRequest) {
		const reference = callbackEvidence.reference(request);
		if (!reference) return null;
		const body = readDarajaBody(request.body, stkCallbackSchema.parse);
		const notice = body.Body.stkCallback;
		const metadataItems = notice.CallbackMetadata?.Item ?? [];
		if (
			new Set(metadataItems.map((item) => item.Name)).size !==
			metadataItems.length
		)
			return null;
		const payment = parseStkCallbackBody(body);
		for (const { Name, Value } of metadataItems) {
			if (Name === "Currency" && Value !== "KES") return null;
			if (Name === "Amount" && !payment.amount) return null;
			if (
				!payment.success &&
				(Name === "MpesaReceiptNumber" || Name === "TransactionDate")
			)
				return null;
		}
		if (!payment.checkout_request_id || !payment.merchant_request_id)
			return null;
		const phone =
			payment.phone_number && tryNormalizePhoneNumber(payment.phone_number);
		if (payment.phone_number !== undefined && !phone) return null;
		const transactionDate = payment.transaction_date;
		const transactionTimeMs =
			transactionDate === undefined ? null : parseDateTime(transactionDate);
		if (
			transactionDate !== undefined &&
			(transactionTimeMs === null ||
				formatTimestamp(transactionTimeMs) !== transactionDate)
		)
			return null;
		const evidence = seal({
			type: "callback",
			reference,
			checkout: payment.checkout_request_id,
			merchant: payment.merchant_request_id,
			code: String(payment.result_code),
			money: payment.amount
				? { amount: payment.amount, currency: "KES" }
				: undefined,
			phone: phone ? phoneKey(reference, phone) : undefined,
			receipt: payment.provider_receipt_number,
			occurredAt: transactionTimeMs ?? undefined,
		});
		return {
			reference,
			evidence,
			eventId: digest("event", evidence),
			providerReference: payment.checkout_request_id,
		};
	}

	return {
		token: callbackEvidence.token,
		accepted(
			reference: string,
			{
				CheckoutRequestID: checkout,
				MerchantRequestID: merchant,
			}: STKPushResponse,
			phone: string,
			requested: PaymentMoney,
		) {
			if (requested.currency !== "KES") throw new Error("Expected KES.");
			return seal({
				type: "accepted",
				reference,
				checkout,
				merchant,
				phone: phoneKey(reference, phone),
				requested: { amount: requested.amount, currency: requested.currency },
			});
		},
		open: callbackEvidence.open,
		verify(request: CallbackRequest) {
			try {
				return receive(request) !== null;
			} catch {
				return false;
			}
		},
		handle(request: CallbackRequest) {
			const event = receive(request);
			if (!event) throw new Error("Invalid Daraja callback.");
			const { reference, evidence, eventId, providerReference } = event;
			return {
				reference,
				evidence,
				eventId,
				facts: [{ type: "attempt_hint" as const, providerReference }],
				response: Response.json({ ResultCode: 0, ResultDesc: "Accepted" }),
			};
		},
	};
}

const stkCallbackSummarySchema = z.object({
	checkout_request_id: z.string(),
	provider_receipt_number: z.string().min(1).optional(),
});

export function stkCallbackReceiptNumber(rawPayload: string): string | null {
	const payload: unknown = JSON.parse(rawPayload);
	const summary = stkCallbackSummarySchema.safeParse(payload);
	if (summary.success) return summary.data.provider_receipt_number ?? null;
	if (!stkCallbackSchema.safeParse(payload).success) return null;
	return parseStkCallbackBody(payload).provider_receipt_number ?? null;
}

const PROMPT_DURATION_MS = 5 * 60_000;

function preparePayer({ money, payer }: CollectInput): PayerResult {
	if (!validTransaction(money)) return { type: "refused", providerCode: "2" };
	if (!payer.phone) return { type: "needs_input", field: "phone" };
	const phone = tryNormalizePhoneNumber(payer.phone);
	return phone
		? { type: "ready", payer: { phone } }
		: { type: "refused", providerCode: "400.002.02" };
}

export function createStkPush(connection: Connection) {
	const { client } = connection;
	const evidence = createStkEvidence(connection);
	const collect: CollectPort = {
		send: send(connection, "collect", async (input, signal) => {
			const prepared = preparePayer(input);
			if (prepared.type === "refused") return prepared;
			if (prepared.type !== "ready" || !prepared.payer.phone)
				return { type: "refused", providerCode: "400.002.02" };
			const { reference, money } = input;
			const phone = prepared.payer.phone;
			const now = new Date();
			const acknowledgement = await client.stkPush(
				{
					phone_number: phone,
					amount: money.amount,
					account_reference: reference,
					callback_token: evidence.token(reference, now),
				},
				{ signal },
			);
			return {
				type: "started",
				providerReference: acknowledgement.CheckoutRequestID,
				evidence: evidence.accepted(reference, acknowledgement, phone, money),
				nextAction: {
					type: "approve_on_phone",
					expiresAt: new Date(now.getTime() + PROMPT_DURATION_MS),
				},
			};
		}),
		query: query(
			connection,
			"collect",
			verifyPrompt(connection, evidence.open),
		),
	};
	return {
		collect,
		preparePayer,
		callback: { verify: evidence.verify, handle: evidence.handle },
	};
}

function verifyPrompt(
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
