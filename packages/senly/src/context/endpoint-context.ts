import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks";
import { withProviderScope } from "../providers/scope";
import type { PaymentEndpointContext } from "../types/context";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async (): Promise<
	AsyncLocalStorage<PaymentEndpointContext>
> => {
	const senlyGlobal = __getSenlyGlobal();
	const existing = senlyGlobal.context.endpointContextAsyncStorage;
	if (existing) {
		return existing;
	}
	const AsyncLocalStorage = await getAsyncLocalStorage();
	const storage =
		senlyGlobal.context.endpointContextAsyncStorage ??
		new AsyncLocalStorage<PaymentEndpointContext>();
	senlyGlobal.context.endpointContextAsyncStorage = storage;
	return storage;
};

export const getCurrentPaymentContextAsyncLocalStorage = () =>
	ensureAsyncStorage();

export const getCurrentPaymentContext =
	async (): Promise<PaymentEndpointContext> => {
		const als = await ensureAsyncStorage();
		const context = als.getStore();
		if (!context) {
			throw new Error(
				"No payment context found. Please make sure you are calling this function within a `runWithEndpointContext` callback.",
			);
		}
		return context;
	};

export const runWithEndpointContext = async <T>(
	context: PaymentEndpointContext,
	fn: () => T,
): Promise<T> =>
	(await ensureAsyncStorage()).run(context, () =>
		withProviderScope(context.context.paymentRegistry, fn),
	);
