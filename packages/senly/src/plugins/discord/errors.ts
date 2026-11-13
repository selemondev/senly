import { defineSenlyErrors } from "@/core/plugins";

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
	tokenRefreshFailed: {
		code: "DISCORD_TOKEN_REFRESH_FAILED",
		message: "Discord rejected the OAuth refresh token.",
		statusCode: 502,
	},
	apiError: {
		code: "DISCORD_API_ERROR",
		message: "A Discord API call failed.",
		statusCode: 502,
	},
});
