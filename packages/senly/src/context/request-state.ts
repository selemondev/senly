import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks";
import type { RequestStateWeakMap } from "../types/context";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async (): Promise<
	AsyncLocalStorage<RequestStateWeakMap>
> => {
	const senlyGlobal = __getSenlyGlobal();
	const existing = senlyGlobal.context.requestStateAsyncStorage;
	if (existing) {
		return existing;
	}
	const AsyncLocalStorage = await getAsyncLocalStorage();
	const storage =
		senlyGlobal.context.requestStateAsyncStorage ??
		new AsyncLocalStorage<RequestStateWeakMap>();
	senlyGlobal.context.requestStateAsyncStorage = storage;
	return storage;
};

export const getRequestStateAsyncLocalStorage = () => ensureAsyncStorage();

export const hasRequestState = async () => {
	const als = await ensureAsyncStorage();
	return als.getStore() !== undefined;
};

export const getCurrentRequestState =
	async (): Promise<RequestStateWeakMap> => {
		const als = await ensureAsyncStorage();
		const store = als.getStore();
		if (!store) {
			throw new Error(
				"No request state found. Please make sure you are calling this function within a `runWithRequestState` callback.",
			);
		}
		return store;
	};

export const runWithRequestState = async <T>(
	store: RequestStateWeakMap,
	fn: () => T,
): Promise<T> => {
	return (await ensureAsyncStorage()).run(store, fn);
};

export interface RequestState<T> {
	get(): Promise<T>;
	set(value: T): Promise<void>;

	readonly ref: Readonly<object>;
}

export function defineRequestState<T>(
	initFn: () => T | Promise<T>,
): RequestState<T>;
export function defineRequestState(
	initFn: () => any | Promise<any>,
): RequestState<any> {
	const ref = Object.freeze({});
	return {
		get ref(): Readonly<object> {
			return ref;
		},
		async get() {
			const store = await getCurrentRequestState();
			if (!store.has(ref)) {
				const initialValue = await initFn();
				store.set(ref, initialValue);
				return initialValue;
			}
			return store.get(ref);
		},

		async set(value) {
			const store = await getCurrentRequestState();
			store.set(ref, value);
		},
	};
}
