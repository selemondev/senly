import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createDarajaRegistry } from "@/test-support/daraja";

describe("Daraja STK account references", () => {
	const requests: { AccountReference: string }[] = [];
	beforeEach(() => {
		requests.length = 0;
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
				throw new Error("Unexpected host");
			if (init.method === "GET")
				return Response.json({ access_token: "token", expires_in: 3600 });
			requests.push(JSON.parse(String(init.body)));
			return Response.json({
				ResponseCode: "0",
				CheckoutRequestID: "checkout",
				MerchantRequestID: "merchant",
			});
		});
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});
	const send = async (reference: string, sessionId = "invoice") => {
		const registry = await createDarajaRegistry();
		try {
			const payments = registry.configured!.payments;
			const quote = {
				sessionId,
				money: { amount: 12000, currency: "KES" as const },
			};
			const plan = await payments.prepare({
				...quote,
				optionId: payments.options(quote)[0]!.id,
				reference,
				idempotencyKey: reference,
				payer: { phone: "0712345678" },
			});
			if (plan.type !== "ready") throw new Error("Expected STK attempt");
			const started = await payments.collect(
				plan.attempt,
				new AbortController().signal,
			);
			expect(started.type).toBe("started");
			return requests.at(-1)!.AccountReference;
		} finally {
			registry.shutdown();
		}
	};
	test("two payment intents created a minute apart get different references", async () => {
		expect(
			await send("pi_01923f3a-7c2e-7000-8000-000000000050", "first"),
		).not.toBe(await send("pi_01923f3a-d901-7000-8000-000000000051", "second"));
	});
	test("two payments on one invoice with a shared prefix get distinct references", async () => {
		expect(await send("pi_01923f3a-7c2e-7000-8000-c3a1f0e2d4b6")).not.toBe(
			await send("pi_01923f3a-7c2e-7000-8000-9b8a7c6d5e4f"),
		);
	});
	test("a UUID shortens to 12 stable alphanumeric characters", async () => {
		const id = "01923f3a-7c2e-7000-8000-c3a1f0e2d4b6";
		const reference = await send(id);
		expect(reference).toMatch(/^[0-9a-z]{12}$/);
		expect(await send(id)).toBe(reference);
	});
	test("a short alphanumeric merchant reference is preserved", async () => {
		expect(await send("Order123")).toBe("Order123");
	});
});
