import { definePaymentProvider } from "../index";
import { relayFor, routes } from "./callbacks/routes";
import {
	darajaEnv,
	enabledCallbacks,
	requiresHttps,
} from "./configuration/settings";
import { MPESA_ERROR_SOURCE } from "./errors";
import { openConnection } from "./http/connection";
import { createBalance, fundingFor } from "./operations/balance";
import { createC2B } from "./operations/c2b";
import { mpesa } from "./operations/method";
import { createPaybillPull } from "./operations/paybill";
import { createPayout } from "./operations/payout";
import { createReversal } from "./operations/reversal";
import { createSplitPayout } from "./operations/split-payout";
import { createStkPush } from "./operations/stk-push";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	MAX_TRANSACTION_MINOR_UNITS,
} from "./protocol/money";
import { tryNormalizePhoneNumber } from "./protocol/phone";
import { PROVIDER_ID } from "./protocol/settings";

export const provider = definePaymentProvider({
	id: PROVIDER_ID,
	name: "M-PESA",
	version: 1,
	methods: { mpesa },
	errors: MPESA_ERROR_SOURCE.errors,
	config: darajaEnv,
	requiresHttps,
	callbacks: routes,
	enabledCallbacks,
	create({ config, key, callbacks }) {
		const connection = openConnection(
			config,
			new URL(callbacks.url("stk")),
			key,
		);
		const { account, settings, paybill, health } = connection;
		const stk = createStkPush(connection);
		const reversal = createReversal(connection, callbacks.url("reversal"));
		const { payout, callback: payoutCallback } = createPayout(
			connection,
			settings.payout && callbacks.url("payout"),
		);
		const { balance, callback: balanceCallback } = createBalance(
			connection,
			(settings.balance || settings.payout) && callbacks.url("balance"),
		);

		return {
			account,
			preparePayer: stk.preparePayer,
			collect: stk.collect,
			...(paybill === "pull" && createPaybillPull(connection)),
			refund: reversal.refund,
			payout: payout && {
				...payout,
				splitPayout: createSplitPayout(connection),
				currencies: ["KES"],
				rules: {
					KES: {
						step: KES_MINOR_UNITS_PER_SHILLING,
						min: KES_MINOR_UNITS_PER_SHILLING,
						max: MAX_TRANSACTION_MINOR_UNITS,
					},
				},
				normalizeRecipient: tryNormalizePhoneNumber,
			},
			funding: fundingFor(
				!!reversal.refund,
				!!payout,
				settings.stkTarget.transactionType === "till",
			),
			maintenance: balance
				? { health, balance, balanceCallback: "balance" }
				: { health },
			relay: relayFor(connection.sourceIps),
			callbacks: {
				stk: stk.callback,
				reversal: reversal.callback,
				payout: payoutCallback,
				balance: balanceCallback,
				...createC2B(connection),
			},
		};
	},
});
