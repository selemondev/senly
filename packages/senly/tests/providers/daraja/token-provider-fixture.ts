import { vi } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

import { callOptions } from "./client-fixture";

export const token = (value = "fixture") =>
	Response.json({ access_token: value, expires_in: 3599 });

export async function connectDaraja(
	fetch: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
		fetch(String(url), init),
	);
	const provider = await testDarajaProvider(darajaFixtureEnv()).connect({
		mode: "test",
		key: "shop",
		baseURL: "https://shop.example/api/billing",
	});
	const money = { amount: 10_000, currency: "KES" as const };
	const prompt = (reference: string, phone = "254712345678") =>
		provider.collect!.send(
			{
				reference,
				idempotencyKey: reference,
				method: "mpesa",
				payer: { phone },
				money,
			},
			callOptions.signal,
		);
	const reverse = () =>
		provider.refund!.send(
			{
				reference: "refund_1",
				idempotencyKey: "refund_1",
				originalTransactionId: "SKC82PACB8",
				money,
			},
			callOptions.signal,
		);
	return { provider, prompt, reverse };
}
