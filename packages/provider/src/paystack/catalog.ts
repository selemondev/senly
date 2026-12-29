import { env } from "../configuration/fields";
import { fieldCondition } from "../configuration/issues";

const integrationId = {
	accepts: (value: string) => /^[1-9][0-9]*$/.test(value.trim()),
	errorMessage: "PAYSTACK_INTEGRATION_ID must be a positive integer.",
};

export const providerSettings = {
	id: "paystack",
	name: "Paystack",
	config: {
		secretKey: env.secret("PAYSTACK_SECRET_KEY", {
			accepts: (value, mode) =>
				/^sk_(test|live)_\S+$/.test(value) &&
				(mode === undefined || value.startsWith("sk_" + mode + "_")),
			errorMessage: "PAYSTACK_SECRET_KEY must match the payment mode.",
		}),
		integrationId: {
			...env.required("PAYSTACK_INTEGRATION_ID", integrationId),
			condition: fieldCondition(
				"PAYSTACK_INTEGRATION_ID",
				integrationId.accepts,
				integrationId.errorMessage,
			),
			summary: "Integration ID for the Paystack account.",
			publicPreview: true,
		},
		webhookSecret: {
			...env.secret("PAYSTACK_WEBHOOK_SECRET", {
				accepts: (value) => /^whsec_\S+$/.test(value),
				errorMessage: "Invalid PAYSTACK_WEBHOOK_SECRET.",
			}),
			optional: true,
		},
		callbackURL: {
			...env.secret("PAYSTACK_CALLBACK_URL", {
				accepts(value) {
					const url = URL.parse(value);
					return (
						url?.protocol === "https:" &&
						/^https:\/\/[^/\\\s@?#]+/i.test(value) &&
						!url.username &&
						!url.password
					);
				},
				errorMessage: "Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
			}),
			optional: true,
			summary: "URL to return buyers to after Paystack checkout.",
			valueType: "url",
		},
	},
} as const;
