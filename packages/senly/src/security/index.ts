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
		secret_sealed: string | null;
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

/** Bearer token for the dev tunnel event stream, derived from the instance secret. */
export { tunnelEventsToken } from "./instance-key";
