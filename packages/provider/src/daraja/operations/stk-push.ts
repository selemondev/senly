import { ApiError } from "@senly/errors";
import { toKenyanPhoneNumber } from "@senly/shared";
import * as z from "zod";

import {
	type CollectInput,
	type CollectPort,
	definePaymentMethod,
	type PayerResult,
} from "../../index";
import {
	conflictingEvidence,
	incompleteEvidence,
	definePaymentLifecycle,
} from "../../payments/lifecycle";
import { paymentErrors } from "../errors/payment-codes";
import type { OperationContext } from "../http/connection";
import { STK_FINAL_FAILURE_CODES } from "../protocol/callbacks";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
} from "../protocol/money";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { createStkEvidence } from "./stk-callback";

const paymentLifecycle = definePaymentLifecycle({
	failed: [...STK_FINAL_FAILURE_CODES],
	succeeded: "0",
	unknown: "pending",
});

const outboundFailures = {
	insufficient_funds: "1",
	no_response: "1037",
	cancelled: "11",
	wrong_pin: "2001",
};

export const mpesa = definePaymentMethod({
	name: "M-PESA",
	type: "mobile_money",
	simulation: {
		refundFailures: outboundFailures,
		payoutFailures: outboundFailures,
		refundStep: { KES: KES_MINOR_UNITS_PER_SHILLING },
		outcome(payer: string) {
			switch (payer.replace(/^\+/, "")) {
				case "254708000002":
					return "insufficient_funds";
				case "254708000003":
					return "no_response";
				case "254708000004":
					return "cancelled";
				case "254708000005":
					return "wrong_pin";
				default:
					return "success";
			}
		},
		failures: {
			...outboundFailures,
			cancelled: "1032",
		},
		transfer: {
			accepted: "0",
			invalidAccount: "C2B00012",
			invalidAmount: "C2B00013",
			closedAccount: "C2B00014",
		},
	},
	normalizePhone: toKenyanPhoneNumber,
	network: "mpesa",
	currencies: ["KES"],
	amountStep: { KES: KES_MINOR_UNITS_PER_SHILLING },
	minimumAmount: { KES: KES_MINOR_UNITS_PER_SHILLING },
	maximumAmount: { KES: MAX_TRANSACTION_MINOR_UNITS },
	flow: "PUSH_PROMPT",
});

const PROMPT_DURATION_MS = 5 * 60_000;

function preparePayer({ money, payer }: CollectInput): PayerResult {
	if (
		money.currency !== "KES" ||
		money.amount <= 0 ||
		money.amount > MAX_TRANSACTION_MINOR_UNITS ||
		!isWholeShillingAmount(money.amount)
	)
		return { type: "refused", providerCode: "2" };
	if (!payer.phone) return { type: "needs_input", field: "phone" };
	const phone = tryNormalizePhoneNumber(payer.phone);
	return phone
		? { type: "ready", payer: { phone } }
		: { type: "refused", providerCode: "400.002.02" };
}

export function createStkPush({
	client,
	account,
	secret,
	scope,
	sourceIps,
	sendFailure,
}: OperationContext<"stkPush" | "stkQuery">) {
	const evidence = createStkEvidence(secret, scope, sourceIps);
	const collect: CollectPort = {
		async send(input, signal) {
			const prepared = preparePayer(input);
			if (prepared.type === "refused") return prepared;
			if (prepared.type !== "ready" || !prepared.payer.phone)
				return { type: "refused", providerCode: "400.002.02" };
			const { reference, money } = input;
			const phone = prepared.payer.phone;
			const now = new Date();
			try {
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
					evidence: evidence.accepted(
						reference,
						acknowledgement.CheckoutRequestID,
						acknowledgement.MerchantRequestID,
						phone,
						money,
					),
					nextAction: {
						type: "approve_on_phone",
						expiresAt: new Date(now.getTime() + PROMPT_DURATION_MS),
					},
				};
			} catch (cause) {
				const failure = sendFailure(cause);
				if (failure.type === "not_sent") return failure;
				if (
					cause instanceof ApiError &&
					cause.statusCode >= 400 &&
					cause.statusCode < 500
				) {
					const code = z.string().safeParse(cause.context?.provider_code).data;
					if (
						code &&
						paymentErrors.codes.collect.has(code) &&
						[
							"invalid_credentials",
							"invalid_phone_number",
							"invalid_request_payload",
							"missing_parameter",
							"invalid_amount",
							"transaction_in_progress",
						].includes(cause.errorCode)
					)
						return { type: "refused", providerCode: code };
				}
				return failure;
			}
		},
		async query(input, signal) {
			const records = evidence.read(input);
			if (!records) return conflictingEvidence();
			if (!records.accepted) return incompleteEvidence();
			const { accepted, callback } = records;
			const status = await client.stkQuery(
				{ checkout_request_id: accepted.checkout },
				{ signal },
			);
			if (status.ResponseCode !== "0") return { status: "pending" };
			if (
				status.CheckoutRequestID !== accepted.checkout ||
				status.MerchantRequestID !== accepted.merchant ||
				(callback && callback.code !== status.ResultCode)
			)
				return conflictingEvidence();
			const decision = paymentLifecycle(status.ResultCode);
			if (decision.status !== "verify") return decision;
			const callbackEvidence = {
				account,
				reference: accepted.reference,
				providerReference: accepted.checkout,
				channel: "mpesa",
			};
			if (decision.outcome === "failed") {
				return {
					status: "failed",
					...callbackEvidence,
					providerCode: status.ResultCode,
					money: accepted.requested,
				};
			}
			if (
				!callback?.money ||
				!callback.phone ||
				callback.occurredAt === undefined
			)
				return incompleteEvidence();
			const occurredAt = new Date(callback.occurredAt);
			const money = callback.money;
			if (!callback.receipt)
				return {
					status: "confirmed_without_receipt",
					...callbackEvidence,
					money,
					observedAt: occurredAt,
				};
			return {
				status: "succeeded",
				...callbackEvidence,
				money,
				occurredAt,
				transactionId: callback.receipt,
			};
		},
	};
	return {
		collect,
		preparePayer,
		callback: { verify: evidence.verify, handle: evidence.handle },
	};
}
