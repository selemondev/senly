import { DatabaseTransactionsRequiredError } from "@senly/errors";

import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks";
import type { HookContext } from "../types/context";
import type { DBAdapter, DBTransactionAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async () => {
	const senlyGlobal = __getSenlyGlobal();
	if (!senlyGlobal.context.adapterAsyncStorage) {
		const AsyncLocalStorage = await getAsyncLocalStorage().catch(() => {
			throw new DatabaseTransactionsRequiredError("async_local_storage");
		});
		senlyGlobal.context.adapterAsyncStorage ??= new AsyncLocalStorage();
	}
	return senlyGlobal.context
		.adapterAsyncStorage as AsyncLocalStorage<HookContext>;
};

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

const DEADLOCK_ATTEMPTS = 8;
const DEADLOCK_BACKOFF_MS = 5;

const DEADLOCK_CODES: Record<string, true> = {
	ER_LOCK_DEADLOCK: true,
	"40P01": true,
};

const isDeadlock = (error: unknown): boolean => {
	let current = error;
	for (let depth = 0; depth < 8; depth++) {
		if (!current || typeof current !== "object") return false;
		const code = "code" in current ? current.code : undefined;
		if (typeof code === "string" && DEADLOCK_CODES[code]) return true;
		current = "cause" in current ? current.cause : undefined;
	}
	return false;
};

export type RunWithTransactionOptions = {
	nested?: "join" | "savepoint";
	requireTransaction?: boolean;
};

const opensTransactions = (adapter: DBAdapter): boolean => {
	const config = adapter.options?.adapterConfig;
	return !config || typeof config.transaction === "function";
};

const runsWithoutTransaction = (
	store: HookContext | undefined,
	adapter: DBAdapter,
): boolean =>
	store?.inTransaction
		? store.withoutTransaction === true
		: !opensTransactions(adapter);

export const requireDatabaseTransaction = async (
	adapter: DBAdapter,
): Promise<void> => {
	const store = (await ensureAsyncStorage()).getStore();
	if (runsWithoutTransaction(store, adapter)) {
		throw new DatabaseTransactionsRequiredError("adapter_transactions");
	}
};

export const runWithTransaction = async <R>(
	adapter: DBAdapter,
	fn: () => R,
	options: RunWithTransactionOptions = {},
): Promise<R> => {
	const als = await ensureAsyncStorage();

	const existingStore = als.getStore();
	if (
		options.requireTransaction &&
		runsWithoutTransaction(existingStore, adapter)
	) {
		throw new DatabaseTransactionsRequiredError("adapter_transactions");
	}
	if (existingStore?.inTransaction) {
		const savepoint =
			options.nested === "savepoint"
				? existingStore.adapter.savepoint
				: undefined;
		return savepoint ? savepoint(async () => fn()) : fn();
	}

	const withoutTransaction = !opensTransactions(adapter);

	for (let attempt = 1; ; attempt++) {
		const pendingHooks: Array<() => Promise<void>> = [];
		let result: Awaited<R>;
		try {
			result = await adapter.transaction(async (trx) => {
				return als.run(
					{
						adapter: trx,
						pendingHooks,
						inTransaction: true,
						withoutTransaction,
					},
					fn,
				);
			});
		} catch (error) {
			if (attempt >= DEADLOCK_ATTEMPTS || !isDeadlock(error)) throw error;
			await new Promise((resolve) =>
				setTimeout(resolve, Math.random() * DEADLOCK_BACKOFF_MS * 2 ** attempt),
			);
			continue;
		}
		for (const hook of pendingHooks) {
			await hook();
		}
		return result;
	}
};

export const runInSavepoint = async <R>(fn: () => Promise<R>): Promise<R> => {
	const store = (await ensureAsyncStorage()).getStore();
	const savepoint = store?.inTransaction ? store.adapter.savepoint : undefined;
	return savepoint ? savepoint(fn) : fn();
};

export const queueAfterTransactionHook = async (
	hook: () => Promise<void>,
): Promise<void> => {
	const als = await ensureAsyncStorage().catch(() => null);
	const store = als?.getStore();
	if (store?.inTransaction) {
		store.pendingHooks.push(hook);
		return;
	}
	return hook();
};
