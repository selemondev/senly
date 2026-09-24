import { defineSenlyErrors } from "@/core/plugins";

/** GitHub plugin error contract. Messages never carry tokens or user PII. */
export const githubErrors = defineSenlyErrors("github", {
	portalTokenInvalid: {
		code: "GITHUB_PORTAL_TOKEN_INVALID",
		message: "The benefit portal token is missing, malformed, or expired.",
		statusCode: 404,
	},
	oauthStateInvalid: {
		code: "GITHUB_OAUTH_STATE_INVALID",
		message: "The OAuth state is missing, tampered with, or has expired.",
		statusCode: 400,
	},
	tokenExchangeFailed: {
		code: "GITHUB_TOKEN_EXCHANGE_FAILED",
		message: "GitHub rejected the OAuth authorization code exchange.",
		statusCode: 502,
	},
	apiError: {
		code: "GITHUB_API_ERROR",
		message: "A GitHub API call failed.",
		statusCode: 502,
	},
});
