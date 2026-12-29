import { defineEnv, env } from "../configuration/fields";
import { isHttpsRedirect } from "../validation";

export function isIdentifier(value: string) {
	return /^[1-9][0-9]{0,18}$/.test(value);
}

export const providerSettings = {
	id: "flutterwave",
	name: "Flutterwave",
	config: {
		accountId: {
			...env.required("FLUTTERWAVE_ACCOUNT_ID", {
				accepts: isIdentifier,
				errorMessage:
					"Use the numeric account_id from a verified Flutterwave transaction in this mode.",
			}),
			summary:
				"The account_id Flutterwave returns when it verifies a payment. This can differ from the dashboard merchant ID.",
		},
		secretKey: env.secret("FLUTTERWAVE_SECRET_KEY", {
			accepts: (key, mode) =>
				/^FLWSECK(?:_TEST)?-[a-zA-Z0-9][a-zA-Z0-9_-]*-X$/.test(key) &&
				(!mode ||
					key.startsWith(mode === "test" ? "FLWSECK_TEST-" : "FLWSECK-")),
			errorMessage:
				"Use a Flutterwave v3 secret key for the selected payment mode.",
		}),
		webhookSecret: env.secret("FLUTTERWAVE_WEBHOOK_SECRET", {
			accepts: (value) =>
				/^[\x20-\x7e]+$/.test(value) &&
				value === value.trim() &&
				!value.includes(","),
			errorMessage:
				"Use a printable ASCII secret hash without commas or surrounding spaces.",
		}),
		redirectUrl: {
			...env.secret("FLUTTERWAVE_REDIRECT_URL", {
				accepts: isHttpsRedirect,
				errorMessage: "Use an HTTPS return URL without credentials.",
			}),
			summary:
				"Return URL after the buyer pays or leaves Flutterwave checkout.",
			valueType: "url",
		},
	},
} as const;

export const flutterwaveEnv = defineEnv(providerSettings.config);
