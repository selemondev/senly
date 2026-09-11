import type { AsyncLocalStorage } from "node:async_hooks";

/**
 * Due to the lack of AsyncLocalStorage in some environments (like Convex),
 *
 * We assume serverless functions are short-lived and single-threaded, so we can use a simple polyfill.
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
		// Prefer the REAL AsyncLocalStorage. It is a named export of `node:async_hooks`
		// in both Node and Bun — NOT a `globalThis` property — and it is the only
		// implementation that isolates concurrent async contexts. The single-variable
		// polyfill below has no isolation: concurrent `runWithTransaction` flows would
		// overwrite each other's active transaction, breaking settlement atomicity and
		// deadlocking the pool. So the polyfill is a last resort for runtimes (e.g.
		// Convex/edge) that genuinely cannot load node:async_hooks — never the default.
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
