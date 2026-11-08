import { openSecret } from "@/core/security/secret-box";
import type { WebhookEndpointSigningState } from "@/core/types/context";

export class WebhookSecretUnreadableError extends Error {}

const openWebhookSecret = (sealed: string, instanceSecret: string): string => {
	try {
		return openSecret(sealed, instanceSecret);
	} catch {
		throw new WebhookSecretUnreadableError(
			"webhooks: a sealed endpoint secret does not open with the instance secret",
		);
	}
};

export const signingSecrets = (
	endpoint: Pick<
		WebhookEndpointSigningState,
		"secret_sealed" | "previous_secret_sealed" | "previous_secret_expires_at"
	>,
	instanceSecret: string,
	now: Date,
): string[] => {
	const current =
		endpoint.secret_sealed === null
			? instanceSecret
			: openWebhookSecret(endpoint.secret_sealed, instanceSecret);
	const secrets = [current];

	if (
		endpoint.previous_secret_expires_at !== null &&
		endpoint.previous_secret_expires_at > now
	) {
		const previous =
			endpoint.previous_secret_sealed === null
				? instanceSecret
				: openWebhookSecret(endpoint.previous_secret_sealed, instanceSecret);
		if (previous !== current) secrets.push(previous);
	}

	return secrets;
};
