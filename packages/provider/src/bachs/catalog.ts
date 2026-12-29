import { defineEnv, env, type FieldRule } from "../configuration/fields";
import { isHttpsRedirect } from "../validation";

const redirect: FieldRule = {
	accepts: isHttpsRedirect,
	errorMessage: "Use an HTTPS return URL without credentials.",
};

export const providerSettings = {
	id: "bachs",
	name: "Bachs",
	additionalSecrets: ["BACHS_SECRET_KEY", "BACHS_CLIENT_SECRET"],
	config: {
		accountId: {
			...env.required("BACHS_ACCOUNT_ID", {
				accepts: (value) => /^acct_[a-zA-Z0-9]+$/.test(value),
				errorMessage: "Use the account ID from the Bachs Developer Portal.",
			}),
			summary: "Bachs account that owns the payments.",
		},
		apiKey: env.secret("BACHS_API_KEY", {
			accepts: (value, mode) =>
				/^sk_(sandbox|live)_[a-zA-Z0-9_-]+$/.test(value) &&
				(!mode ||
					value.startsWith(mode === "live" ? "sk_live_" : "sk_sandbox_")),
			errorMessage: "Use a Bachs API key for the selected payment mode.",
		}),
		webhookSecret: env.secret("BACHS_WEBHOOK_SECRET", {
			accepts: (value) => /^whsec_[a-zA-Z0-9_-]+$/.test(value),
			errorMessage: "Use the signing secret for this Bachs webhook endpoint.",
		}),
		successUrl: {
			...env.secret("BACHS_SUCCESS_URL", redirect),
			optional: true,
			valueType: "url",
			summary: "Return URL after Bachs checkout completes.",
		},
		cancelUrl: {
			...env.secret("BACHS_CANCEL_URL", redirect),
			optional: true,
			valueType: "url",
			summary: "Return URL when a buyer leaves Bachs checkout.",
		},
	},
} as const;

export const bachsEnv = defineEnv(providerSettings.config);
