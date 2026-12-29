import { defineCallback, definePaymentProvider } from "../index";
import { buildC2BValidationResponse } from "./contracts";
import { darajaApiErrors, darajaErrors, MPESA_PROVIDER_ERRORS } from "./errors";
import {
	darajaConfig,
	enabledCallbacks,
	openDarajaClient,
	requiresHttps,
} from "./http/connection";
import { probeDarajaCredentials } from "./http/transport";
import { createBalance, fundingFor } from "./operations/balance";
import { createC2B, createPaybillPull } from "./operations/c2b";
import { createPayout } from "./operations/payout";
import { createReversal } from "./operations/reversal";
import { createSplitPayout } from "./operations/split-payout";
import { createStkPush, mpesa } from "./operations/stk-push";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	DARAJA_PROVIDER_ID,
	darajaRelayPolicy,
	KES_MINOR_UNITS_PER_SHILLING,
	tryNormalizePhoneNumber,
} from "./protocol";

function automaticEvent(path: string) {
	return defineCallback({
		type: "event",
		method: "POST",
		path,
		automatic: true,
	});
}

export const daraja = definePaymentProvider({
	id: DARAJA_PROVIDER_ID,
	name: "M-PESA",
	version: 1,
	methods: { mpesa },
	errors: darajaErrors,
	paymentErrors: () => MPESA_PROVIDER_ERRORS,
	config: darajaConfig,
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
		const url = new URL(callbacks.url("stk"));
		const {
			client,
			account,
			settings,
			sendFailure,
			callbackSourceIps,
			paybill,
		} = openDarajaClient(config, mode, url);
		const c2b = createC2B({ account, sourceIps: callbackSourceIps });
		const scope = JSON.stringify([mode, account, url.pathname]);
		const shared = {
			client,
			account,
			secret: config.callbackTokenSecret,
			scope,
			sourceIps: callbackSourceIps,
			sendFailure,
		};
		const stk = createStkPush(shared);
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
			preparePayer: stk.preparePayer,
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
				stk: stk.callback,
				reversal: reversal.callback,
				payout: payoutCallback,
				balance: balanceCallback,
				...c2b,
			},
			collect: stk.collect,
		};
	},
});
