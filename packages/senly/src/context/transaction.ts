import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks/polyfill";
import type { HookContext } from "../types/context";
import type { DBAdapter, DBTransactionAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async () => {
	const senlyGlobal = __getSenlyGlobal();
	if (!senlyGlobal.context.adapterAsyncStorage) {
		const AsyncLocalStorage = await getAsyncLocalStorage();
		senlyGlobal.context.adapterAsyncStorage = new AsyncLocalStorage();
	}
	return senlyGlobal.context
		.adapterAsyncStorage as AsyncLocalStorage<HookContext>;
};

/** Internal; prefer `getCurrentAdapter`. */
export const getCurrentDBAdapterAsyncLocalStorage = () => ensureAsyncStorage();

export const getCurrentAdapter = async (
	fallback: DBTransactionAdapter,
): Promise<DBTransactionAdapter> => {
	return ensureAsyncStorage()
		.then((als) => {
			const store = als.getStore();
			return store?.adapter || fallback;
		})
		.catch(() => {
			return fallback;
		});
};

export const runWithAdapter = async <R, O extends SenlyOptions = SenlyOptions>(
	adapter: DBAdapter<O>,
	fn: () => R,
): Promise<R> => {
	let called = false;
	return ensureAsyncStorage()
		.then(async (als) => {
			called = true;
			const pendingHooks: Array<() => Promise<void>> = [];
			let result: Awaited<R>;
			let error: unknown;
			let hasError = false;
			try {
				result = await als.run(
					{ adapter: adapter as DBAdapter, pendingHooks, inTransaction: false },
					fn,
				);
			} catch (err) {
				error = err;
				hasError = true;
			}
			if (!hasError) {
				for (const hook of pendingHooks) {
					await hook();
				}
			}
			if (hasError) {
				throw error;
			}
			return result!;
		})
		.catch((err) => {
			if (!called) {
				return fn();
			}
			throw err;
		});
};

export const runWithTransaction = async <R>(
	adapter: DBAdapter,
	fn: () => R,
): Promise<R> => {
	let called = false;
	return ensureAsyncStorage()
		.then(async (als) => {
			called = true;

			// Already inside a transaction: the outer one controls commit/rollback and
			// receives any hooks registered here.
			const existingStore = als.getStore();
			if (existingStore?.inTransaction) {
				return fn();
			}

			const pendingHooks: Array<() => Promise<void>> = [];
			let result: Awaited<R>;
			let error: unknown;
			let hasError = false;
			try {
				result = await adapter.transaction(async (trx) => {
					return als.run(
						{ adapter: trx, pendingHooks, inTransaction: true },
						fn,
					);
				});
			} catch (e) {
				hasError = true;
				error = e;
			}
			if (!hasError) {
				for (const hook of pendingHooks) {
					await hook();
				}
			}
			if (hasError) {
				throw error;
			}
			return result!;
		})
		.catch((err) => {
			if (!called) {
				return fn();
			}
			throw err;
		});
};

/** Runs the hook after the current transaction commits, or immediately outside one. */
export const queueAfterTransactionHook = async (
	hook: () => Promise<void>,
): Promise<void> => {
	return ensureAsyncStorage()
		.then((als) => {
			const store = als.getStore();
			if (store?.inTransaction) {
				store.pendingHooks.push(hook);
				return;
			}
			return hook();
		})
		.catch(() => {
			return hook();
		});
};
