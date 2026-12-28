import { createProviderRegistry } from "@senly/provider";
import { expect, test, vi } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

import {
	acceptedPush,
	stkCallbackBody,
} from "../../payments/attempt-dual-write/stk-harness";

test("an unverified callback never replaces the submitted prompt or its server check", async () => {
	const checkout = "ws_CO_PENDING";
	let callback = "";
	const queries: string[] = [];
	let status = "1001";
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
			throw new Error("Unexpected host");
		if (init.method === "GET")
			return Response.json({ access_token: "token", expires_in: 3600 });
		const body = JSON.parse(String(init.body));
		if (url.endsWith("/query")) {
			queries.push(body.CheckoutRequestID);
			return Response.json({ ...acceptedPush(checkout), ResultCode: status });
		}
		callback = body.CallBackURL;
		return Response.json(acceptedPush(checkout));
	});
	try {
		const env = darajaFixtureEnv();
		const registry = await createProviderRegistry({
			providers: { mobile: testDarajaProvider(env) },
			mode: "test",
			baseURL: "https://merchant.example/api",
		});
		const quote = {
			sessionId: "session",
			money: { amount: 150000, currency: "KES" as const },
		};
		const phone = "+254712345678";
		const request = await registry.payments.prepare({
			...quote,
			optionId: registry.payments.options(quote)[0]!.id,
			reference: "attempt.with.a.long.reference",
			idempotencyKey: "first",
			payer: { phone },
		});
		if (request.kind !== "ready") throw new Error("Missing payment plan");
		const signal = new AbortController().signal;

		const accepted = await registry.payments.collect(request.attempt, signal);
		if (accepted.kind !== "started" || !accepted.evidence)
			throw new Error("Missing acceptance");
		const query = (...evidence: string[]) =>
			registry.payments.query(
				{
					...request.attempt,
					providerReference: accepted.providerReference,
					evidence,
				},
				signal,
			);
		const url = new URL(callback);
		const notification = await registry.dispatch(
			{
				path: url.pathname,
				method: "POST",
				sourceIp: "203.0.113.8",
				receivedAt: new Date(),
				headers: new Headers(),
				query: url.searchParams,
				body: new TextEncoder().encode(
					JSON.stringify(stkCallbackBody(checkout, 0, phone, "TKRETRY001")),
				),
			},
			signal,
		);
		if (notification.kind !== "event" || !notification.event.evidence)
			throw new Error("Missing event");
		const evidence = notification.event.evidence;
		expect(await query(evidence)).toMatchObject({ status: "review" });
		expect(queries).toEqual([]);
		expect(await query(accepted.evidence)).toMatchObject({ status: "pending" });
		expect(await query(accepted.evidence, evidence)).toMatchObject({
			status: "review",
		});
		status = "0";
		expect(await query(accepted.evidence, evidence)).toMatchObject({
			status: "succeeded",
			transactionId: "TKRETRY001",
			money: quote.money,
		});
		expect(queries).toEqual([checkout, checkout, checkout]);
	} finally {
		vi.unstubAllGlobals();
	}
});
