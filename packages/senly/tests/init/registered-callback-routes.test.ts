import { describe, expect, it } from "vitest";

import { configuredCallbacks } from "@/core/payments/inbound/configured";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

const allowed = "196.201.214.200";
const payment = {
	...paybill("QKA1234567", "INV-1"),
	TransTime: "20250101120000",
};
const body = JSON.stringify(payment);

describe.skipIf(paybillUnavailable !== null)(
	"registered paybill callback boundaries",
	() => {
		const fixture = usePaybill();
		const send = async (ip: string, payload = body, trustProxy = true) => {
			const { context } = fixture();
			const registry = context.paymentRegistry.configured;
			const route = registry?.callbacks.find(
				(callback) => callback.name === "c2bValidation",
			);
			if (!registry || !route)
				throw new Error("Expected the registered validation callback");
			const request = new Request(route.url, {
				method: "POST",
				body: payload,
				headers: { "content-type": "application/json", "x-real-ip": ip },
			});
			const response = await configuredCallbacks(registry)(
				{
					...context,
					options: {
						...context.options,
						trustedIpHeaders: trustProxy ? ["x-real-ip"] : [],
					},
				},
				request,
			);
			if (!response) throw new Error("The callback route did not respond");
			return { request, response };
		};
		it("blocks the eleventh rejected callback before reading its body and keeps other senders independent", async () => {
			for (let i = 0; i < 10; i++) {
				const { response } = await send("203.0.113.19");
				expect(response.status).toBe(403);
			}
			const blocked = await send("203.0.113.19");
			expect(blocked.response.status).toBe(429);
			expect(blocked.request.bodyUsed).toBe(false);
			expect((await send("203.0.113.21")).response.status).toBe(403);
			for (let i = 0; i < 12; i++) {
				const { request, response } = await send(allowed);
				expect(response.status).toBe(200);
				expect(request.bodyUsed).toBe(true);
				expect(await response.json()).toMatchObject({ ResultCode: "0" });
			}
		});
		it("refuses spoofed source headers, malformed payloads, wrong accounts and oversized requests before recording money", async () => {
			expect((await send(allowed, body, false)).response.status).toBe(403);
			expect((await send(allowed, "{")).response.status).toBe(403);
			expect(
				(
					await send(
						allowed,
						JSON.stringify({ ...payment, BusinessShortCode: "600123" }),
					)
				).response.status,
			).toBe(403);
			expect((await send(allowed, "x".repeat(65_537))).response.status).toBe(
				413,
			);
			const { rows } = await fixture().kit.pool.query(
				"select count(*)::int as receipts from payment_receipts",
			);
			expect(rows).toEqual([{ receipts: 0 }]);
		});
	},
);
