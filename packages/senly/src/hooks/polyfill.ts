import type { AsyncLocalStorage } from "node:async_hooks";

// Fallback for runtimes without AsyncLocalStorage (e.g. Convex); it holds one context, so runs must not overlap.
class AsyncLocalStoragePolyfill<T> {
	#current: T | undefined = undefined;

	// STRUCTURAL: `run` relays the callback's result, and callers only see node's `typeof AsyncLocalStorage`.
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
		// The polyfill has no isolation, so concurrent transactions would clobber each other.
		try {
			const mod = await import("node:async_hooks");
			if (mod?.AsyncLocalStorage) {
				return mod.AsyncLocalStorage;
			}
		} catch {
			// Fall through to globalThis or the polyfill.
		}
		if ("AsyncLocalStorage" in globalThis) {
			return (
				globalThis as unknown as {
					AsyncLocalStorage: typeof AsyncLocalStorage;
				}
			).AsyncLocalStorage;
		}
		// Interchangeable at runtime, but not nominally assignable to `typeof AsyncLocalStorage`.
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
