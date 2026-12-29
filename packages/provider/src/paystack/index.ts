import {
	defineEnv,
	definePaymentMethod,
	definePaymentProvider,
} from "../index";
import { providerSettings } from "./catalog";
import { currencies } from "./client";
import { PAYSTACK_PROVIDER_ERRORS } from "./errors";
import { createRefundPort } from "./refund";
import { createCollectionPort, preparePayer } from "./transaction";
import { createCallbacks, routes } from "./webhook";

export { paymentErrors as paystackErrors } from "./errors";

const minimumAmount = {
	NGN: 5000,
	GHS: 10,
	KES: 300,
	ZAR: 100,
	USD: 200,
	XOF: 1,
} as const satisfies Record<(typeof currencies)[number], number>;

export const paystack = definePaymentProvider({
	id: providerSettings.id,
	name: providerSettings.name,
	config: defineEnv(providerSettings.config),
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
	errors: PAYSTACK_PROVIDER_ERRORS,
	callbacks: routes,
	requiresHttps: true,
	create({ config, mode }) {
		const { secretKey, webhookSecret, callbackURL } = config;
		const account = config.integrationId.trim();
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
