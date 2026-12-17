import {
	generateWebhookSecret,
	sealWebhookSecret,
} from "@/core/security/webhook-signing";

export const WORKER_INSTANCE_SECRET = "test_webhook_secret";

export const withEndpointSecret = <T extends object>(
	endpoint: T,
	instanceSecret: string = WORKER_INSTANCE_SECRET,
): T & { secret_sealed: string } => ({
	...endpoint,
	secret_sealed: sealWebhookSecret(generateWebhookSecret(), instanceSecret),
});
