import {
	signingSecrets,
	WebhookSecretUnreadableError,
} from "./webhook-signing";

/** Whether an endpoint's stored signing secrets open with the instance secret. */
export type WebhookEndpointSecretCheck =
	| "ok"
	| "current_unreadable"
	| "previous_unreadable";

/** Opens an endpoint's current secret, and its previous secret inside the rotation window, with the instance secret. */
export const checkWebhookEndpointSecrets = (
	endpoint: {
		secret_sealed: string;
		previous_secret_sealed: string | null;
		previous_secret_expires_at: Date | null;
	},
	instanceSecret: string,
	now: Date,
): WebhookEndpointSecretCheck => {
	try {
		return signingSecrets(endpoint, instanceSecret, now).previousUnreadable
			? "previous_unreadable"
			: "ok";
	} catch (error) {
		if (error instanceof WebhookSecretUnreadableError)
			return "current_unreadable";
		throw error;
	}
};

export { findWebhookSecretProblem } from "@senly/webhooks";

/** Bearer tokens for the dev tunnel event stream and the API reference playground, derived from the instance secret. */
export {
	PLAYGROUND_TOKEN_TTL_MS,
	playgroundToken,
	tunnelEventsToken,
} from "./instance-key";

/** Hashes a payer's type and identifier with a key derived from the instance secret, as payment methods store it. */
export { payerHash } from "./instance-key";

/** Generates a whsec_ endpoint secret and seals it with the instance secret, as webhook endpoints store it. */
export { generateWebhookSecret, sealWebhookSecret } from "./webhook-signing";

/** Whether a whsec_ secret signs with the same key as the instance secret. */
export { signsWithInstanceKey } from "./webhook-signing";

/** The whsec_ secret the CLI signs forwarded and test webhooks with, derived from the instance secret. */
export { cliWebhookSecret } from "./instance-key";
