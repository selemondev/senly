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
	repositoryUnavailable: {
		code: "GITHUB_REPOSITORY_UNAVAILABLE",
		message:
			"The GitHub credential cannot administer this repository, or the repository does not exist.",
		statusCode: 422,
	},
	rateLimited: {
		code: "GITHUB_RATE_LIMITED",
		message: "GitHub rate limited the request.",
		statusCode: 503,
	},
});
