import { ApiError } from "@senly/errors";
import { toKenyanPhoneNumber } from "@senly/shared";
import * as z from "zod";

import {
	definePaymentProvider,
	type CollectInput,
	type PayerResult,
} from "../index";
import { createBalance, fundingFor } from "./balance";
import { createC2B, createPaybillPull } from "./c2b";
import {
	darajaConfig,
	openDarajaClient,
	enabledCallbacks,
	requiresHttps,
} from "./connection";
import { buildC2BValidationResponse } from "./contracts";
import { darajaApiErrors, darajaErrors, MPESA_PROVIDER_ERRORS } from "./errors";
import { createPayout } from "./payout";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	DARAJA_PROVIDER_ID,
	KES_MINOR_UNITS_PER_SHILLING,
	DARAJA_STK_FINAL_FAILURE_CODES,
	darajaRelayPolicy,
	isWholeShillingAmount,
	tryNormalizePhoneNumber,
} from "./protocol";
import { createReversal } from "./reversal";
import { createSplitPayout } from "./splits";
import { createStkEvidence } from "./stk-evidence";
import { probeDarajaCredentials } from "./transport";

const PROMPT_DURATION_MS = 5 * 60_000;

function preparePayer({ money, payer }: CollectInput): PayerResult {
	if (
		money.currency !== "KES" ||
		money.amount <= 0 ||
		money.amount > DARAJA_MAX_TRANSACTION_MINOR_UNITS ||
		!isWholeShillingAmount(money.amount)
	)
		return { type: "refused", providerCode: "2" };
	if (!payer.phone) return { type: "needs_input", field: "phone" };
	const phone = tryNormalizePhoneNumber(payer.phone);
	return phone
		? { type: "ready", payer: { phone } }
		: { type: "refused", providerCode: "400.002.02" };
}

export const daraja = definePaymentProvider({
	id: DARAJA_PROVIDER_ID,
	name: "M-PESA",
	version: 1,
	methods: {
		mpesa: {
			name: "M-PESA",
			type: "mobile_money",
			simulation: {
				refundFailures: {
					insufficient_funds: "1",
					no_response: "1037",
					cancelled: "11",
					wrong_pin: "2001",
				},
				payoutFailures: {
					insufficient_funds: "1",
					no_response: "1037",
					cancelled: "11",
					wrong_pin: "2001",
				},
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
					insufficient_funds: "1",
					no_response: "1037",
					cancelled: "1032",
					wrong_pin: "2001",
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
			maximumAmount: { KES: DARAJA_MAX_TRANSACTION_MINOR_UNITS },
			flow: "PUSH_PROMPT",
		},
	},
	errors: darajaErrors,
	paymentErrors: () => MPESA_PROVIDER_ERRORS,
	config: darajaConfig,
	requiresHttps,
	callbacks: {
		stk: { type: "event", method: "POST", path: "/stk", automatic: true },
		reversal: {
			type: "event",
			method: "POST",
			path: "/reversal",
			automatic: true,
		},
		payout: { type: "event", method: "POST", path: "/payout", automatic: true },
		balance: {
			type: "event",
			method: "POST",
			path: "/balance",
			automatic: true,
		},
		c2bValidation: {
			type: "validation",
			method: "POST",
			path: "/c2b/validation",
		},
		c2bConfirmation: {
			type: "event",
			method: "POST",
			path: "/c2b/confirmation",
		},
	},
	enabledCallbacks,
	create({ config, mode, callbacks }) {
		const url = new URL(callbacks.url("stk"));
		const { client, account, settings, unsent, callbackSourceIps, paybill } =
			openDarajaClient(config, mode, url);
		const c2b = createC2B({ account, sourceIps: callbackSourceIps });
		const scope = JSON.stringify([mode, account, url.pathname]);
		const evidence = createStkEvidence(
			config.callbackTokenSecret,
			scope,
			callbackSourceIps,
		);
		const shared = {
			client,
			account,
			secret: config.callbackTokenSecret,
			scope,
			sourceIps: callbackSourceIps,
			unsent,
		};
		const reversal = createReversal({
			...shared,
			url: callbacks.url("reversal"),
			enabled: !!settings.refund,
		});
		const { payout, callback: payoutCallback } = createPayout({
			...shared,
			url: settings.payout ? callbacks.url("payout") : undefined,
		});
		const balanceApp = settings.balance
			? "primary"
			: settings.payout
				? "b2c"
				: undefined;
		const { balance, callback: balanceCallback } = createBalance({
			...shared,
			app: balanceApp,
			url: balanceApp ? callbacks.url("balance") : undefined,
		});
		const policy = darajaRelayPolicy(callbackSourceIps);
		return {
			account,
			preparePayer,
			...(paybill === "pull" && createPaybillPull(account, client)),
			refund: reversal.refund,
			payout,
			splitPayout: payout ? createSplitPayout(shared) : undefined,
			payoutCurrencies: payout ? ["KES"] : undefined,
			payoutRules: payout
				? {
						KES: {
							step: KES_MINOR_UNITS_PER_SHILLING,
							min: KES_MINOR_UNITS_PER_SHILLING,
							max: DARAJA_MAX_TRANSACTION_MINOR_UNITS,
						},
					}
				: undefined,
			normalizeRecipient: payout ? tryNormalizePhoneNumber : undefined,
			funding: fundingFor(
				!!reversal.refund,
				!!payout,
				settings.stkTarget.transactionType === "till",
			),
			maintenance: {
				...(balance
					? { balance, balanceCallback: "balance" as const }
					: { balanceCallback: undefined }),
				async health({ network }, signal) {
					if (network !== undefined && network !== "mpesa")
						return { status: "inconclusive", holdSettlement: true };
					const status = await probeDarajaCredentials(settings, signal);
					return {
						status,
						holdSettlement: false,
						...(status === "failed" && {
							code: darajaApiErrors.credentialsRejected().code,
						}),
					};
				},
			},
			relay: {
				c2bValidation: {
					delivery: "validation",
					allowedIps: policy.allowedIps,
					label: policy.label,
					rejectionBody: JSON.stringify(
						buildC2BValidationResponse({ accepted: false }),
					),
				},
				c2bConfirmation: policy,
				stk: policy,
				reversal: policy,
				payout: policy,
				balance: policy,
			},
			callbacks: {
				stk: { verify: evidence.verify, handle: evidence.handle },
				reversal: reversal.callback,
				payout: payoutCallback,
				balance: balanceCallback,
				...c2b,
			},
			collect: {
				async send(input, signal) {
					const prepared = preparePayer(input);
					if (prepared.type === "refused") return prepared;
					if (prepared.type !== "ready" || !prepared.payer.phone)
						return { type: "refused", providerCode: "400.002.02" };
					const { reference, money } = input;
					const phone = prepared.payer.phone;
					const now = new Date();
					try {
						const ack = await client.stkPush(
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
							providerReference: ack.CheckoutRequestID,
							evidence: evidence.accepted(
								reference,
								ack.CheckoutRequestID,
								ack.MerchantRequestID,
								phone,
								money,
							),
							nextAction: {
								type: "approve_on_phone",
								expiresAt: new Date(now.getTime() + PROMPT_DURATION_MS),
							},
						};
					} catch (cause) {
						if (cause instanceof Object && unsent.has(cause))
							return { type: "not_sent", reason: "request_not_sent" };
						if (
							cause instanceof ApiError &&
							cause.statusCode >= 400 &&
							cause.statusCode < 500
						) {
							const code = z
								.string()
								.safeParse(cause.context?.provider_code).data;
							if (
								code &&
								darajaErrors.codes.collect.has(code) &&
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
						return { type: "outcome_unknown" };
					}
				},
				async query(input, signal) {
					const records = evidence.read(input);
					if (!records)
						return { status: "review", reason: "conflicting_evidence" };
					if (!records.accepted)
						return { status: "review", reason: "incomplete_evidence" };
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
						return { status: "review", reason: "conflicting_evidence" };
					const proof = {
						account,
						reference: accepted.reference,
						providerReference: accepted.checkout,
						channel: "mpesa",
					};
					if (DARAJA_STK_FINAL_FAILURE_CODES.has(status.ResultCode)) {
						return {
							status: "failed",
							...proof,
							providerCode: status.ResultCode,
							money: accepted.requested,
						};
					}
					if (status.ResultCode !== "0") return { status: "pending" };
					if (
						!callback?.money ||
						!callback.phone ||
						callback.occurredAt === undefined
					)
						return { status: "review", reason: "incomplete_evidence" };
					const occurredAt = new Date(callback.occurredAt);
					const money = callback.money;
					if (!callback.receipt)
						return {
							status: "confirmed_without_receipt",
							...proof,
							money,
							observedAt: occurredAt,
						};
					return {
						status: "succeeded",
						...proof,
						money,
						occurredAt,
						transactionId: callback.receipt,
					};
				},
			},
		};
	},
});
