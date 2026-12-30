import { definePaymentMethod, definePaymentProvider } from "../index";
import { connectAccount } from "./account";
import { providerSettings, stripeEnv } from "./catalog";
import { collection } from "./checkout";
import { connect, stripePeer } from "./client";
import { stripeErrors } from "./errors";
import { currencies } from "./records";
import { refunds } from "./refund";
import { callbacks, routes } from "./webhook";

export { stripeEnv, stripeErrors };

const card = definePaymentMethod({
	name: "Card",
	type: "card",
	flow: "HOSTED",
	currencies,
	maximumAmount: {
		USD: 999_999_999_999,
		EUR: 999_999_999_999,
		GBP: 999_999_999_999,
	},
});

export const stripe = definePaymentProvider({
	id: providerSettings.id,
	name: providerSettings.name,
	version: 1,
	receivingAccount: (config) => config.accountId,
	config: stripeEnv,
	peers: [stripePeer],
	errors: stripeErrors,
	requiresHttps: true,
	methods: { card },
	callbacks: routes,
	async create(context) {
		const connection = await connect(context);
		const account = await connectAccount(connection);
		return {
			collect: collection(connection, account.checkCharges),
			refund: refunds(connection),
			callbacks: callbacks(connection),
			maintenance: { health: (_, signal) => account.health(signal) },
		};
	},
});
