import { DatabaseTransactionsRequiredError } from "@senly/errors";
import * as z from "zod";

import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks";
import type { HookContext } from "../types/context";
import type { DBAdapter, DBTransactionAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async (): Promise<
	AsyncLocalStorage<HookContext>
> => {
	const senlyGlobal = __getSenlyGlobal();
	const existing = senlyGlobal.context.adapterAsyncStorage;
	if (existing) {
		return existing;
	}
	const AsyncLocalStorage = await getAsyncLocalStorage().catch(() => {
		throw new DatabaseTransactionsRequiredError("async_local_storage");
	});
	const storage =
		senlyGlobal.context.adapterAsyncStorage ??
		new AsyncLocalStorage<HookContext>();
	senlyGlobal.context.adapterAsyncStorage = storage;
	return storage;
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
				// SAFETY: `O extends SenlyOptions` only narrows `createSchema(options)`, which transaction-scoped adapter calls do not invoke.
				const scopedAdapter = adapter as DBAdapter;
				result = await als.run(
					{ adapter: scopedAdapter, pendingHooks, inTransaction: false },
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

const DEADLOCK_CODES = new Set(["ER_LOCK_DEADLOCK", "40P01"]);

const errorCauseSchema = z.object({
	code: z.unknown().optional(),
	cause: z.unknown().optional(),
});

const stringCodeSchema = z.string();

// STRUCTURAL: walks arbitrary thrown database errors and their cause chains to detect deadlock SQLSTATE/driver codes.
const isDeadlock = (error: unknown): boolean => {
	let current = error;
	for (let depth = 0; depth < 8; depth++) {
		const parsed = errorCauseSchema.safeParse(current);
		if (!parsed.success) return false;
		const code = stringCodeSchema.safeParse(parsed.data.code);
		if (code.success && DEADLOCK_CODES.has(code.data)) return true;
		current = parsed.data.cause;
	}
	return false;
};

export type RunWithTransactionOptions = {
	nested?: "join" | "savepoint";
	requireTransaction?: boolean;
};

const opensTransactions = (adapter: DBAdapter): boolean => {
	const config = adapter.options?.adapterConfig;
	return !config || config.transaction instanceof Function;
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
