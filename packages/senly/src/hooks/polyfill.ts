import type { AsyncLocalStorage } from "node:async_hooks";

/**
 * Single-context fallback for runtimes without AsyncLocalStorage (e.g. Convex);
 * assumes short-lived, single-threaded execution.
 */
class AsyncLocalStoragePolyfill<T> {
	#current: T | undefined = undefined;

	// STRUCTURAL: `run` relays the callback's own result untouched, and callers
	// only ever see this class through node's `typeof AsyncLocalStorage`, so
	// restating node's generics here would buy nothing but a cast.
	run(store: T, fn: () => unknown): unknown {
		const prev = this.#current;
		this.#current = store;
		const result = fn();
		if (result instanceof Promise) {
			return result.finally(() => {
				this.#current = prev;
			});
		}
		this.#current = prev;
		return result;
	}

	getStore(): T | undefined {
		return this.#current;
	}
}

const AsyncLocalStoragePromise: Promise<typeof AsyncLocalStorage | null> =
	Promise.resolve().then(async () => {
		// Prefer the real AsyncLocalStorage (a named export of node:async_hooks, not a
		// global): the polyfill has no isolation, so concurrent transactions would clobber
		// each other. It is a last resort for runtimes without node:async_hooks.
		try {
			const mod = await import("node:async_hooks");
			if (mod?.AsyncLocalStorage) {
				return mod.AsyncLocalStorage;
			}
		} catch {
			// node:async_hooks unavailable — fall through to globalThis / polyfill.
		}
		if ("AsyncLocalStorage" in globalThis) {
			return (
				globalThis as unknown as {
					AsyncLocalStorage: typeof AsyncLocalStorage;
				}
			).AsyncLocalStorage;
		}
		// The polyfill is structurally interchangeable with the native class at
		// runtime but not nominally assignable to `typeof AsyncLocalStorage`.
		return AsyncLocalStoragePolyfill as unknown as typeof AsyncLocalStorage;
	});

export const getAsyncLocalStorage = async (): Promise<
	typeof AsyncLocalStorage
> => {
	const mod = await AsyncLocalStoragePromise;
	if (mod === null) {
		throw new Error("getAsyncLocalStorage is only available in server code");
	}
	return mod;
};
