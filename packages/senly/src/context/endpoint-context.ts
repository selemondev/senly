import type { AsyncLocalStorage } from "../hooks";
import { getAsyncLocalStorage } from "../hooks";
import type { PaymentEndpointContext } from "../types/context";
import { __getSenlyGlobal } from "./global";

const ensureAsyncStorage = async () => {
	const senlyGlobal = __getSenlyGlobal();
	if (!senlyGlobal.context.endpointContextAsyncStorage) {
		const AsyncLocalStorage = await getAsyncLocalStorage();
		senlyGlobal.context.endpointContextAsyncStorage =
			new AsyncLocalStorage<PaymentEndpointContext>();
	}
	return senlyGlobal.context
		.endpointContextAsyncStorage as AsyncLocalStorage<PaymentEndpointContext>;
};

/** Internal; prefer `getCurrentPaymentContext`. */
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
): Promise<T> => (await ensureAsyncStorage()).run(context, fn);
