import { defineSenlyErrors } from "@/core/plugins";

/**
 * Discord plugin error contract. Mirrors `better-auth/errors.ts`: each entry
 * becomes a typed factory producing a plugin-scoped `SenlyPluginError` that the
 * API layer normalizes into a `plugin_error` response. Messages never carry
 * tokens or user PII.
 */
export const discordErrors = defineSenlyErrors("discord", {
	portalTokenInvalid: {
		code: "DISCORD_PORTAL_TOKEN_INVALID",
		message: "The benefit portal token is missing, malformed, or expired.",
		statusCode: 404,
	},
	oauthStateInvalid: {
		code: "DISCORD_OAUTH_STATE_INVALID",
		message: "The OAuth state is missing, tampered with, or has expired.",
		statusCode: 400,
	},
	tokenExchangeFailed: {
		code: "DISCORD_TOKEN_EXCHANGE_FAILED",
		message: "Discord rejected the OAuth authorization code exchange.",
		statusCode: 502,
	},
	apiError: {
		code: "DISCORD_API_ERROR",
		message: "A Discord API call failed.",
		statusCode: 502,
	},
});
