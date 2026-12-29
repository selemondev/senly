import { defineCallback, definePaymentProvider } from "../index";
import { configFields } from "./configuration/environment";
import { buildC2BValidationResponse } from "./contracts";
import { MPESA_PROVIDER_ERRORS } from "./errors";
import { apiErrorFactories } from "./errors/api";
import { paymentErrors } from "./errors/payment-codes";
import {
	enabledCallbacks,
	openConnection,
	requiresHttps,
} from "./http/connection";
import { createBalance, fundingFor } from "./operations/balance";
import { createC2B, createPaybillPull } from "./operations/c2b";
import { createPayout } from "./operations/payout";
import { createReversal } from "./operations/reversal";
import { createSplitPayout } from "./operations/split-payout";
import { createStkPush, mpesa } from "./operations/stk-push";
import { createRelayPolicy } from "./protocol/callbacks";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	KES_MINOR_UNITS_PER_SHILLING,
} from "./protocol/money";
import { tryNormalizePhoneNumber } from "./protocol/phone";
import { PROVIDER_ID } from "./protocol/settings";

function automaticEvent(path: string) {
	return defineCallback({
		type: "event",
		method: "POST",
		path,
		automatic: true,
	});
}

export const provider = definePaymentProvider({
	id: PROVIDER_ID,
	name: "M-PESA",
	version: 1,
	methods: { mpesa },
	errors: paymentErrors,
	paymentErrors: () => MPESA_PROVIDER_ERRORS,
	config: configFields,
	requiresHttps,
	callbacks: {
		stk: automaticEvent("/stk"),
		reversal: automaticEvent("/reversal"),
		payout: automaticEvent("/payout"),
		balance: automaticEvent("/balance"),
		c2bValidation: defineCallback({
			type: "validation",
			method: "POST",
			path: "/c2b/validation",
		}),
		c2bConfirmation: defineCallback({
			type: "event",
			method: "POST",
			path: "/c2b/confirmation",
		}),
	},
	enabledCallbacks,
	create({ config, mode, callbacks }) {
		const stkCallbackUrl = new URL(callbacks.url("stk"));
		const {
			client,
			account,
			settings,
			checkCredentials,
			sendFailure,
			callbackSourceIps,
			paybill,
		} = openConnection(config, mode, stkCallbackUrl);
		const paybillCallbacks = createC2B({
			account,
			sourceIps: callbackSourceIps,
		});
		const scope = JSON.stringify([mode, account, stkCallbackUrl.pathname]);
		const operationContext = {
			client,
			account,
			secret: config.callbackTokenSecret,
			scope,
			sourceIps: callbackSourceIps,
			sendFailure,
		};
		const stkPush = createStkPush(operationContext);
		const reversal = createReversal({
			...operationContext,
			url: callbacks.url("reversal"),
			enabled: !!settings.refund,
		});
		const { payout, callback: payoutCallback } = createPayout({
			...operationContext,
			url: settings.payout ? callbacks.url("payout") : undefined,
		});
		const balanceApp = settings.balance
			? "primary"
			: settings.payout
				? "b2c"
				: undefined;
		const { balance, callback: balanceCallback } = createBalance({
			...operationContext,
			app: balanceApp,
			url: balanceApp ? callbacks.url("balance") : undefined,
		});
		const relayPolicy = createRelayPolicy(callbackSourceIps);
		return {
			account,
			preparePayer: stkPush.preparePayer,
			...(paybill === "pull" && createPaybillPull(account, client)),
			refund: reversal.refund,
			payout,
			splitPayout: payout ? createSplitPayout(operationContext) : undefined,
			payoutCurrencies: payout ? ["KES"] : undefined,
			payoutRules: payout
				? {
						KES: {
							step: KES_MINOR_UNITS_PER_SHILLING,
							min: KES_MINOR_UNITS_PER_SHILLING,
							max: MAX_TRANSACTION_MINOR_UNITS,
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
					const status = await checkCredentials(signal);
					return {
						status,
						holdSettlement: false,
						...(status === "failed" && {
							code: apiErrorFactories.credentialsRejected().code,
						}),
					};
				},
			},
			relay: {
				c2bValidation: {
					delivery: "validation",
					allowedIps: relayPolicy.allowedIps,
					label: relayPolicy.label,
					rejectionBody: JSON.stringify(
						buildC2BValidationResponse({ accepted: false }),
					),
				},
				c2bConfirmation: relayPolicy,
				stk: relayPolicy,
				reversal: relayPolicy,
				payout: relayPolicy,
				balance: relayPolicy,
			},
			callbacks: {
				stk: stkPush.callback,
				reversal: reversal.callback,
				payout: payoutCallback,
				balance: balanceCallback,
				...paybillCallbacks,
			},
			collect: stkPush.collect,
		};
	},
});
