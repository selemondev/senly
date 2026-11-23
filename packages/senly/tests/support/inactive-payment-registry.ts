import { ApiError } from "@senly/errors";

import { ProviderRegistry } from "@/core/payments/provider-registry";
import { activate } from "@/core/providers/activation";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import {
	createInactiveDarajaAdapter,
	DARAJA_PROVIDER_ID,
} from "@/core/providers/daraja";

export const createInactivePaymentRegistry = (): ProviderRegistry =>
	new ProviderRegistry(
		activate({
			catalog: PROVIDER_CATALOG,
			env: { NODE_ENV: "test" },
			baseURL: null,
			storedMode: null,
			peers: {},
			pins: {},
		}),
	);

export const createRetiredDarajaRegistry = (): ProviderRegistry => {
	const registry = createInactivePaymentRegistry();
	return registry.registerRetired(
		createInactiveDarajaAdapter(() =>
			registry.refusal(DARAJA_PROVIDER_ID, "operator"),
		),
	);
};

export const inactiveRefusal = async (
	run: () => Promise<unknown>,
): Promise<{
	status: number;
	code: string;
	audience: "buyer" | "operator";
} | null> => {
	try {
		await run();
		return null;
	} catch (thrown) {
		const error =
			thrown instanceof Error && !(thrown instanceof ApiError)
				? thrown.cause
				: thrown;
		if (!(error instanceof ApiError)) throw thrown;
		return {
			status: Number(error.statusCode),
			code: error.errorCode,
			audience: error.context?.networks === undefined ? "buyer" : "operator",
		};
	}
};
