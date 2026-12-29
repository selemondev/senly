import { afterEach, expect, it, vi } from "vitest";
import * as z from "zod";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it("signs separate result and timeout URLs on the configured instance for each registration", async () => {
	vi.stubEnv("SENLY_URL", "https://other.example");
	const requests: URL[][] = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "test", expires_in: 3600 });
		expect(url).toBe(
			"https://sandbox.safaricom.co.ke/mpesa/reversal/v1/request",
		);
		const body = z
			.object({ ResultURL: z.url(), QueueTimeOutURL: z.url() })
			.parse(JSON.parse(String(init.body)));
		requests.push([new URL(body.ResultURL), new URL(body.QueueTimeOutURL)]);
		return Response.json({
			ResponseCode: "0",
			ResponseDescription: "Accepted",
			OriginatorConversationID: "oc_1",
			ConversationID: "c_1",
		});
	});
	for (const key of ["mobile", "backup"]) {
		const provider = await testDarajaProvider(darajaFixtureEnv()).connect({
			key,
			mode: "test",
			baseURL: "https://acme.test/api/billing",
		});
		expect(
			await provider.refund!.send(
				{
					originalTransactionId: "QKA1234567",
					money: { currency: "KES", amount: 10000 },
					reference: "reference",
					idempotencyKey: "reference",
				},
				AbortSignal.timeout(3000),
			),
		).toMatchObject({ type: "started" });
		const urls = requests.at(-1)!;
		for (const target of urls) {
			expect(target.origin + target.pathname).toBe(
				"https://acme.test/api/billing/providers/" + key + "/reversal",
			);
			expect(target.searchParams.get("t")).toBeTruthy();
		}
	}
	expect(
		new Set(requests.flat().map((url) => url.searchParams.get("t"))).size,
	).toBe(4);
});
