import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";
describe.skipIf(paybillUnavailable !== null)(
	"registered Paybill callbacks",
	() => {
		const fixture = usePaybill();
		test("validating a payable amount creates no receipt, a confirmed transfer still needs proof", async () => {
			const { post, receive, ledger, invoice, counts } = fixture();
			const { number } = await invoice();
			const payload = paybill("QKROUTE001", number);
			expect(await post(payload, "c2bValidation")).toMatchObject({
				ResultCode: "0",
			});
			expect(await counts()).toMatchObject({ receipts: 0, paid: 0 });
			const { verify } = await receive(payload);
			expect(await counts()).toMatchObject({ receipts: 1, paid: 0 });
			await expect(verify()).rejects.toThrow();
			ledger.set(payload.TransID, payload);
			await verify();
			await post(payload);
			await verify();
			expect(await counts()).toMatchObject({
				receipts: 1,
				paid: 1,
				intents: 1,
				transactions: 1,
			});
		});
		test("a validated unknown reference cannot settle a different invoice", async () => {
			const { settle, post, invoice, counts } = fixture();
			await invoice();
			const body = paybill("QKROUTE002", "INV-999999");
			await post(body, "c2bValidation");
			expect(await settle(body)).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
			});
			expect(await counts()).toMatchObject({ paid: 0, transactions: 0 });
		});
		test.each(["c2bValidation", "c2bConfirmation"] as const)(
			"%s rejects another merchant, a forged IP and malformed JSON",
			async (name) => {
				const { app, context, counts, post } = fixture();
				const body = paybill("QKROUTE003", "INV-000001");
				await post({ ...body, BusinessShortCode: "654321" }, name, 403);
				const url = context.paymentRegistry.configured!.callbacks.find(
					(c) => c.name === name,
				)!.url;
				for (const [remoteAddress, raw] of [
					[
						"203.0.113.7",
						JSON.stringify({ ...body, TransTime: "20261222120000" }),
					],
					["196.201.214.200", "{"],
				] as const) {
					const response = await app.handler(
						new Request(url, {
							method: "POST",
							headers: {
								"x-real-ip": "196.201.214.200",
								"content-type": "application/json",
							},
							body: raw,
						}),
						{ remoteAddress },
					);
					expect(response.status).toBe(403);
				}
				expect(await counts()).toMatchObject({ receipts: 0, transactions: 0 });
			},
		);
	},
);
