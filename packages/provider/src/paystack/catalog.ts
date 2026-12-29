import { env } from "../configuration/fields";

export const paystackSettings = {
	id: "paystack",
	name: "Paystack",
	config: {
		secretKey: env.secret("PAYSTACK_SECRET_KEY"),
		integrationId: {
			...env.required("PAYSTACK_INTEGRATION_ID"),
			summary: "Integration ID for the Paystack account.",
			publicPreview: true,
		},
		webhookSecret: { ...env.secret("PAYSTACK_WEBHOOK_SECRET"), optional: true },
		callbackURL: {
			...env.secret("PAYSTACK_CALLBACK_URL"),
			optional: true,
			summary: "URL to return buyers to after Paystack checkout.",
			valueType: "url",
		},
	},
} as const;
