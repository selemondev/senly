import { defineEnv, env } from "../configuration/fields";
import { isHttpsRedirect } from "../validation";

const identifierPattern = /^[1-9][0-9]{0,19}$/;

export function isIdentifier(value: string) {
	return (
		identifierPattern.test(value) &&
		(value.length < 20 || value <= "18446744073709551615")
	);
}

export const providerSettings = {
	id: "paystack",
	name: "Paystack",
	config: {
		secretKey: env.secret("PAYSTACK_SECRET_KEY", {
			accepts: (key, mode) =>
				/^sk_(test|live)_[a-zA-Z0-9_-]+$/.test(key) &&
				(!mode || key.startsWith(`sk_${mode}_`)),
			errorMessage: "PAYSTACK_SECRET_KEY must match the payment mode.",
		}),
		integrationId: {
			...env.required("PAYSTACK_INTEGRATION_ID", {
				accepts: (value) => isIdentifier(value.trim()),
				errorMessage: "PAYSTACK_INTEGRATION_ID must be a positive integer.",
			}),
			summary: "Integration ID for the Paystack account.",
			publicPreview: true,
		},
		webhookSecret: {
			...env.secret("PAYSTACK_WEBHOOK_SECRET", {
				accepts: (value) => /^whsec_\S+$/.test(value),
				errorMessage: "Use the signing secret for this Paystack webhook.",
			}),
			optional: true,
		},
		callbackURL: {
			...env.secret("PAYSTACK_CALLBACK_URL", {
				accepts: isHttpsRedirect,
				errorMessage: "Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
			}),
			optional: true,
			summary: "URL to return buyers to after Paystack checkout.",
			valueType: "url",
		},
	},
} as const;

export const paystackEnv = defineEnv(providerSettings.config, (config) =>
	Object.freeze({ ...config, integrationId: config.integrationId.trim() }),
);
