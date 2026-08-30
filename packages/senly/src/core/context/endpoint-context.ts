/**
 * Refactor notes:
 * - Collapsed small async helper wrappers to single-expression returns.
 * - Kept endpoint-context behavior unchanged.
 */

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

/**
 * This is for internal use only. Most users should use `getCurrentPaymentContext` instead.
 *
 * It is exposed for advanced use cases where you need direct access to the AsyncLocalStorage instance.
 */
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
