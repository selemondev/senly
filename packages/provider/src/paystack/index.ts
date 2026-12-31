import { definePaymentMethod, definePaymentProvider } from "../index";
import { paystackEnv, providerSettings } from "./catalog";
import { connect, health } from "./client";
import { source } from "./errors";
import { currencies, maximumAmount } from "./records";
import { refunds } from "./refund";
import { collection, preparePayer } from "./transaction";
import { callbacks, routes } from "./webhook";

export { paystackErrors } from "./errors";
export { paystackEnv };

const minimumAmount = {
	NGN: 5000,
	GHS: 10,
	KES: 300,
	ZAR: 100,
	USD: 200,
	XOF: 1,
} as const satisfies Record<(typeof currencies)[number], number>;

const card = definePaymentMethod({
	name: "Card",
	type: "card",
	flow: "HOSTED",
	currencies,
	minimumAmount,
	maximumAmount,
});

const mobileMoney = definePaymentMethod({
	name: "Mobile money",
	type: "mobile_money",
	flow: "HOSTED",
	currencies: ["GHS", "KES", "XOF"],
	minimumAmount: {
		GHS: minimumAmount.GHS,
		KES: minimumAmount.KES,
		XOF: minimumAmount.XOF,
	},
	maximumAmount,
});

export const paystack = definePaymentProvider({
	id: providerSettings.id,
	name: providerSettings.name,
	version: 1,
	receivingAccount: (config) => config.integrationId,
	config: paystackEnv,
	errors: source.errors,
	requiresHttps: true,
	methods: { card, mobile_money: mobileMoney },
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
