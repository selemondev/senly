import type { OAuthStateProvider } from "@/core/benefits/oauth-state";
import { startOAuthFlow } from "@/core/benefits/oauth-state";

const HOST = "https://host/api/billing";

export const callbackPath = (provider: OAuthStateProvider): string =>
	`/${provider === "DISCORD" ? "discord" : "github"}/oauth/callback`;

export interface StartedOAuthFlow {
	state: string;
	headers: Headers;
	nonceCookie: string;
}

export const startFlow = (
	input: {
		portalToken: string;
		provider: OAuthStateProvider;
		nowSeconds: number;
		ttlSeconds?: number;
	},
	secret: string,
): StartedOAuthFlow => {
	const { state, nonceCookie } = startOAuthFlow(
		{ ...input, redirectUri: `${HOST}${callbackPath(input.provider)}` },
		secret,
	);
	const cookiePair = nonceCookie.split(";")[0] ?? "";
	return { state, nonceCookie, headers: new Headers({ cookie: cookiePair }) };
};
