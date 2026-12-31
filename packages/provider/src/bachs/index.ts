import { definePaymentProvider } from "../index";
import { connectAccount } from "./account";
import { bachsEnv, providerSettings } from "./catalog";
import { collection } from "./checkout";
import { connect } from "./client";
import { source } from "./errors";
import { methods } from "./methods";
import { refunds } from "./refund";
import { callbacks, routes } from "./webhook";

export { bachsErrors } from "./errors";
export { bachsEnv };

export const bachs = definePaymentProvider({
	id: providerSettings.id,
	name: providerSettings.name,
	version: 1,
	receivingAccount: (config) => config.accountId,
	config: bachsEnv,
	errors: source.errors,
	requiresHttps: true,
	methods,
	callbacks: routes,
	async create(context) {
		const connection = connect(context);
		const merchant = await connectAccount(connection);
		return {
			collect: collection(connection, merchant),
			refund: refunds(connection),
			callbacks: callbacks(connection),
			maintenance: {
				health: ({ network }, signal) => merchant.health(signal, network),
			},
		};
	},
});
