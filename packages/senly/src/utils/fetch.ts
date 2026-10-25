import { createFetch } from "@better-fetch/fetch";

type FetchClient = ReturnType<typeof createFetch>;

let _baseFetch: FetchClient | null = null;
let _tokenFetch: FetchClient | null = null;

export const initFetch = (config: {
	baseURL: string;
	getToken: () => Promise<string>;
}) => {
	_baseFetch = createFetch({
		baseURL: config.baseURL,
		headers: {
			"Content-Type": "application/json",
		},
		auth: {
			type: "Bearer",
			token: config.getToken,
		},
	});
	// The OAuth token request authenticates with Basic credentials; sending it through the
	// Bearer client would call getToken() for its own header and recurse.
	_tokenFetch = createFetch({ baseURL: config.baseURL });
};

const lazyClient = (
	name: string,
	getClient: () => FetchClient | null,
): FetchClient => {
	const forward = (...args: Parameters<FetchClient>) => {
		const client = getClient();
		if (!client)
			throw new Error(`${name} not initialized. Call initFetch() first.`);
		return client(...args);
	};
	// SAFETY: forward passes its arguments to the initialized client unchanged, so it shares the client's generic signature.
	return forward as FetchClient;
};

export const $fetch = lazyClient("$fetch", () => _baseFetch);

export const $tokenFetch = lazyClient("$tokenFetch", () => _tokenFetch);
