import { definePaymentMethod, definePaymentProvider } from "../index";
import { integrationIdCondition, providerSettings } from "./catalog";
import { currencies } from "./client";
import { paymentErrors } from "./errors";
import { createRefundPort } from "./refund";
import { createCollectionPort, preparePayer } from "./transaction";
import { createCallbacks, routes } from "./webhook";

export { paymentErrors as paystackErrors };

const minimumAmount = {
	NGN: 5000,
	GHS: 10,
	KES: 300,
	ZAR: 100,
	USD: 200,
	XOF: 1,
} as const satisfies Record<(typeof currencies)[number], number>;

export const paystack = definePaymentProvider({
	...providerSettings,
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
	errors: paymentErrors,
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
			const url = URL.parse(callbackURL);
			if (
				!url ||
				!/^https:\/\/[^/\\\s@?#]+/i.test(callbackURL) ||
				url.protocol !== "https:" ||
				url.username ||
				url.password
			)
				throw new TypeError(
					"Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
				);
		}
		const account = config.integrationId.trim();
		if (!integrationIdCondition.accepts({ PAYSTACK_INTEGRATION_ID: account }))
			throw new TypeError(integrationIdCondition.issue);
		const headers = {
			Authorization: "Bearer " + secretKey,
			"Content-Type": "application/json",
		};
		const connection = { mode, account, headers };
		return {
			account,
			callbacks: createCallbacks(mode, account, secretKey, webhookSecret),
			refund: createRefundPort(connection),
			preparePayer,
			collect: createCollectionPort(connection, callbackURL),
		};
	},
});
