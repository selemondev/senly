import { expect, vi } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import { createTestClockApp } from "@/test-support/test-clock-harness";

export const clockProviders = () => ({
	daraja: testDarajaProvider(darajaFixtureEnv()),
});

type Prompt = { phone: string; amount: number };

export async function createClockBillingApp(
	observe?: (prompt: Prompt) => void,
	refuse?: (prompt: Prompt) => boolean,
) {
	const app = await createTestClockApp({
		providers: clockProviders(),
		baseURL: "https://merchant.example",
	});
	const port = app.context.paymentRegistry.adapter("daraja", "clock").collect;
	if (!port?.send) throw new Error("Expected the simulated payment port");
	const send = port.send;
	const spy = vi
		.spyOn(port, "send")
		.mockImplementation(async (input, signal) => {
			if (input.assetId !== "KES" || input.amount % 100n !== 0n)
				throw new Error("Expected a whole-shilling prompt");
			const prompt = {
				phone: input.payer.replace(/^\+/, ""),
				amount: Number(input.amount / 100n),
			};
			observe?.(prompt);
			if (refuse?.(prompt))
				return { kind: "refused" as const, providerCode: "400.008.01" };
			return send(input, signal);
		});
	return {
		...app,
		teardown: async () => {
			spy.mockRestore();
			const calls = app.safaricomCalls();
			await app.teardown();
			expect(calls).toHaveLength(0);
		},
	};
}
