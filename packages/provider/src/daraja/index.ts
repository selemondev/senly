import { definePaymentProvider } from "../index";
import {
	darajaEnv,
	enabledCallbacks,
	requiresHttps,
	openConnection,
} from "./account";
import { PROVIDER_ID } from "./api/settings";
import { createBalance } from "./balance";
import { createStkPush } from "./checkout";
import { MPESA_ERROR_SOURCE } from "./errors";
import { mpesa } from "./methods";
import { createPaybill } from "./paybill";
import { createPayout } from "./payout";
import { createReversal } from "./refund";
import { relayFor, routes } from "./webhook";

export { darajaEnv } from "./account";
export * from "./errors";
export {
	type PaybillRegistration,
	type PaybillResponseType,
	PaybillUrlError,
	paybillBaseURL,
	registerPaybillUrls,
} from "./register-paybill";
export { stkCallbackReceiptNumber } from "./checkout";
export { PROVIDER_ID as DARAJA_PROVIDER_ID } from "./api/settings";

export const daraja = definePaymentProvider({
	id: PROVIDER_ID,
	name: "M-PESA",
	version: 1,
	receivingAccount: (config) => config.account,
	config: darajaEnv,
	errors: MPESA_ERROR_SOURCE.errors,
	methods: { mpesa },
	requiresHttps,
	callbacks: routes,
	enabledCallbacks,
	create({ config, key, callbacks }) {
		const connection = openConnection(
			config,
			new URL(callbacks.url("stk")),
			key,
		);
		const checkout = createStkPush(connection);
		const transfers = createPaybill(connection);
		const reversal = createReversal(connection, callbacks.url("reversal"));
		const b2c = createPayout(connection, callbacks);
		const funds = createBalance(connection, callbacks);
		return {
			preparePayer: checkout.preparePayer,
			collect: checkout.collect,
			...transfers.verification,
			refund: reversal.refund,
			payout: b2c.payout,
			funding: funds.funding,
			maintenance: funds.maintenance,
			relay: relayFor(connection.sourceIps),
			callbacks: {
				stk: checkout.callback,
				reversal: reversal.callback,
				payout: b2c.callback,
				balance: funds.callback,
				...transfers.callbacks,
			},
		};
	},
});
