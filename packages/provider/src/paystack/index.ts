import { definePaymentMethod, definePaymentProvider } from "../index";
import { paystackSettings } from "./catalog";
import { currencies } from "./client";
import { paystackErrors } from "./errors";
import { paystackRefunds } from "./refund";
import { paystackTransactions, preparePayer } from "./transaction";
import { paystackCallbacks, routes } from "./webhook";

export { paystackErrors };

const minimumAmount = {
	NGN: 5000,
	GHS: 10,
	KES: 300,
	ZAR: 100,
	USD: 200,
	XOF: 1,
} as const satisfies Record<(typeof currencies)[number], number>;

export const paystack = definePaymentProvider({
	...paystackSettings,
	version: 1,
	methods: {
		card: definePaymentMethod({
			name: "Card",
			type: "card",
			currencies,
			minimumAmount,
			flow: "HOSTED",
		}),
		mobile_money: definePaymentMethod({
			name: "Mobile money",
			type: "mobile_money",
			currencies: ["GHS", "KES", "XOF"],
			minimumAmount: {
				GHS: minimumAmount.GHS,
				KES: minimumAmount.KES,
				XOF: minimumAmount.XOF,
			},
			flow: "HOSTED",
		}),
	},
	errors: paystackErrors,
	callbacks: routes,
	requiresHttps: true,
	create({ config, mode }) {
		const { secretKey, webhookSecret, callbackURL } = config;
		if (
			!secretKey.startsWith("sk_" + mode + "_") ||
			!/^sk_(test|live)_\S+$/.test(secretKey)
		)
			throw new TypeError("PAYSTACK_SECRET_KEY must match the payment mode.");
		if (webhookSecret && !/^whsec_\S+$/.test(webhookSecret))
			throw new TypeError("Invalid PAYSTACK_WEBHOOK_SECRET.");
		if (callbackURL) {
			const url = new URL(callbackURL);
			if (url.protocol !== "https:" || url.username || url.password)
				throw new TypeError(
					"Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
				);
		}
		const account = config.integrationId.trim();
		if (!/^[1-9][0-9]*$/.test(account))
			throw new TypeError(
				"PAYSTACK_INTEGRATION_ID must be a positive integer.",
			);
		const headers = {
			Authorization: "Bearer " + secretKey,
			"Content-Type": "application/json",
		};
		return {
			account,
			callbacks: paystackCallbacks(mode, account, secretKey, webhookSecret),
			refund: paystackRefunds(mode, account, headers),
			preparePayer,
			collect: paystackTransactions(mode, account, headers, callbackURL),
		};
	},
});
