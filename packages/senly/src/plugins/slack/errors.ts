import { defineSenlyErrors } from "@/core/plugins";

/**
 * Slack plugin error contract. Mirrors `discord/errors.ts`: each entry becomes a
 * typed factory producing a plugin-scoped `SenlyPluginError` that the API layer
 * normalizes into a `plugin_error` response. Messages never carry the bot token
 * or customer PII.
 */
export const slackErrors = defineSenlyErrors("slack", {
	inviteFailed: {
		code: "SLACK_INVITE_FAILED",
		message: "Slack rejected the Slack Connect channel invite.",
		statusCode: 502,
	},
	apiError: {
		code: "SLACK_API_ERROR",
		message: "A Slack API call failed.",
		statusCode: 502,
	},
	customerEmailMissing: {
		code: "SLACK_CUSTOMER_EMAIL_MISSING",
		message:
			"The customer has no email address to send a Slack Connect invite to.",
		statusCode: 422,
	},
});
