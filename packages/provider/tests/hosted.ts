import { createHmac } from "node:crypto";

import { vi } from "vitest";

import {
	createProviderRegistry,
	type PaymentMoney,
	type PaymentProvider,
	type Payments,
	type ProviderRegistry,
} from "../src";

export const signal = new AbortController().signal;
export const reference = "order-123";
export const refundReference = "return-123";
export const secret = "whsec_shop";
const timestamp = 1791633600;

const registries: ProviderRegistry[] = [];

export async function closeShops() {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	for (const registry of registries.splice(0)) await registry.shutdown();
}

export async function shop(
	provider: PaymentProvider,
	env: Record<string, string>,
	respond: (path: string, body: string) => Response,
) {
	for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		const { pathname, search } = new URL(url);
		return respond(init.method + " " + pathname + search, String(init.body));
	});
	const registry = await createProviderRegistry({
		mode: "test",
		baseURL: "https://shop.example/api",
		providers: [provider],
	});
	registries.push(registry);
	return registry;
}

export async function checkout(payments: Payments, money: PaymentMoney) {
	const quote = { sessionId: "first", money };
	const plan = await payments.prepare({
		...quote,
		optionId: payments.options(quote)[0]!.id,
		reference,
		idempotencyKey: "once",
		payer: { email: "buyer@example.com" },
	});
	if (plan.type !== "ready") throw new Error("Missing payment attempt.");
	return plan.attempt;
}

export function signature(raw: string) {
	const mac = createHmac("sha256", secret)
		.update(timestamp + "." + raw)
		.digest("hex");
	return "t=" + timestamp + ",v1=" + mac;
}

export function webhook(
	registry: ProviderRegistry,
	raw: string,
	headers: Record<string, string>,
	age = 0,
) {
	return registry.dispatch(
		{
			method: "POST",
			path: new URL(registry.callbacks[0]!.url).pathname,
			headers: new Headers(headers),
			query: new URLSearchParams(),
			sourceIp: null,
			receivedAt: new Date((timestamp + age) * 1000),
			body: new TextEncoder().encode(raw),
		},
		signal,
	);
}
