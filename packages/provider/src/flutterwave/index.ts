import { definePaymentProvider } from "../index";
import { flutterwaveEnv, providerSettings } from "./catalog";
import { collection, preparePayer } from "./checkout";
import { connect, health } from "./client";
import { flutterwaveErrors } from "./errors";
import { methods } from "./methods";
import { refunds } from "./refund";
import { callbacks, routes } from "./webhook";

export { flutterwaveEnv, flutterwaveErrors };

export const flutterwave = definePaymentProvider({
	id: providerSettings.id,
	name: providerSettings.name,
	version: 1,
	receivingAccount: (config) => config.accountId,
	config: flutterwaveEnv,
	errors: flutterwaveErrors,
	requiresHttps: true,
	methods,
	callbacks: routes,
	create(context) {
		const connection = connect(context);
		return {
			preparePayer,
			collect: collection(connection),
			refund: refunds(connection),
			callbacks: callbacks(connection),
			maintenance: { health: (_, signal) => health(connection, signal) },
		};
	},
});
