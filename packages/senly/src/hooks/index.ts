import type { AsyncLocalStorage } from "node:async_hooks";

import { createAppLogger } from "@senly/logger";

export type { AsyncLocalStorage };

interface GlobalWithAsyncLocalStorage {
	AsyncLocalStorage?: typeof AsyncLocalStorage;
}

const AsyncLocalStoragePromise: Promise<typeof AsyncLocalStorage | null> =
	import(
		/* @vite-ignore */
		/* webpackIgnore: true */
		"node:async_hooks"
	)
		.then((mod) => mod.AsyncLocalStorage)
		.catch((err) => {
			// SAFETY: Cloudflare Workers and compatible runtimes expose AsyncLocalStorage on globalThis when node:async_hooks cannot be imported.
			const globalWithAls = globalThis as GlobalWithAsyncLocalStorage;
			if (globalWithAls.AsyncLocalStorage) {
				return globalWithAls.AsyncLocalStorage;
			}
			if (typeof window !== "undefined") {
				return null;
			}
			createAppLogger({ domain: "runtime" }).logWarning(
				"AsyncLocalStorage is not available in this environment. Some features may not work as expected. If you are using Cloudflare Workers, see: https://developers.cloudflare.com/workers/configuration/compatibility-flags/#nodejs-compatibility-flag",
				{
					action: "async_local_storage.unavailable",
					outcome: "degraded",
				},
			);
			throw err;
		});

export const getAsyncLocalStorage = async (): Promise<
	typeof AsyncLocalStorage
> => {
	const mod = await AsyncLocalStoragePromise;
	if (mod === null) {
		throw new Error("getAsyncLocalStorage is only available in server code");
	} else {
		return mod;
	}
};
