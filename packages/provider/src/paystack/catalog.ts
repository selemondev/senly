import { env } from "../configuration/fields";
import { fieldCondition } from "../configuration/issues";

export const integrationIdCondition = fieldCondition(
	"PAYSTACK_INTEGRATION_ID",
	(value) => /^[1-9][0-9]*$/.test(value),
	"PAYSTACK_INTEGRATION_ID must be a positive integer.",
);
export const providerSettings = {
	id: "paystack",
	name: "Paystack",
	config: {
		secretKey: env.secret("PAYSTACK_SECRET_KEY"),
		integrationId: {
			...env.required("PAYSTACK_INTEGRATION_ID"),
			condition: integrationIdCondition,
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
