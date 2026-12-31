import * as z from "zod";

import { defineEnv, env, type FieldRule } from "../configuration/fields";
import { isHttpsRedirect } from "../validation";

const account = {
	accepts: (value: string) => /^acct_[a-zA-Z0-9]+$/.test(value),
	errorMessage: "Set STRIPE_ACCOUNT_ID to the merchant's Stripe account ID.",
};

const redirect: FieldRule = {
	accepts: isHttpsRedirect,
	errorMessage: "Use an absolute HTTPS return URL without credentials.",
};

export const providerSettings = {
	id: "stripe",
	name: "Stripe",
	config: {
		accountId: {
			...env.required("STRIPE_ACCOUNT_ID", account),
			summary: "Stripe account that owns these payments.",
		},
		secretKey: env.secret("STRIPE_SECRET_KEY", {
			accepts: (value, mode) =>
				/^(sk|rk)_(test|live)_[a-zA-Z0-9]+$/.test(value) &&
				(mode === undefined || value.split("_")[1] === mode),
			errorMessage: "Use a Stripe server key for the selected payment mode.",
		}),
		webhookSecret: env.secret("STRIPE_WEBHOOK_SECRET", {
			accepts: (value) => /^whsec_\S+$/.test(value),
			errorMessage: "Use the signing secret for this Stripe webhook endpoint.",
		}),
		successUrl: {
			...env.secret("STRIPE_SUCCESS_URL", redirect),
			summary: "Return URL after Stripe Checkout completes.",
			valueType: "url",
		},
		cancelUrl: {
			...env.secret("STRIPE_CANCEL_URL", redirect),
			summary: "Return URL when a buyer leaves Stripe Checkout.",
			valueType: "url",
		},
		checkoutDomain: env.optional("STRIPE_CHECKOUT_DOMAIN", {
			accepts: (value) => z.regexes.domain.test(value),
			errorMessage:
				"Use the custom hostname registered for Stripe Checkout, without a scheme or path.",
		}),
	},
} as const;

export const stripeEnv = defineEnv(providerSettings.config);
