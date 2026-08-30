/**
 * Refactor notes:
 * - Removed a redundant token wrapper when configuring the shared fetch client.
 * - Kept fetch initialization and call behavior unchanged.
 */
import { createFetch } from "@better-fetch/fetch";

let _baseFetch: ReturnType<typeof createFetch> | null = null;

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
};

type FetchClient = ReturnType<typeof createFetch>;

export const $fetch: FetchClient = ((...args: unknown[]) => {
	if (!_baseFetch)
		throw new Error("$fetch not initialized. Call initFetch() first.");
	return (_baseFetch as (...callArgs: unknown[]) => unknown)(...args);
}) as FetchClient;
