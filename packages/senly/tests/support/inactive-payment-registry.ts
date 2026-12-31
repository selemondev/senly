import { ApiError } from "@senly/errors";
import { createProviderRegistry } from "@senly/provider";

import {
	createPaymentRegistry,
	type ProviderRegistry,
} from "@/core/payments/provider-registry";
import { inspectConfigured } from "@/core/providers/configured";

import { testDarajaProvider } from "./daraja";

const registry = await createProviderRegistry({
	providers: {},
	mode: "test",
	baseURL: "https://merchant.example/api/billing",
});

export const createInactivePaymentRegistry = (): ProviderRegistry => {
	const { input, report } = inspectConfigured({
		providers: { daraja: testDarajaProvider({}) },
	});
	return createPaymentRegistry({ report, registry }, input.providers);
};

export const inactiveRefusal = async <T>(
	run: () => Promise<T>,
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
