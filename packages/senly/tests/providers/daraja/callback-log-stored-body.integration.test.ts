import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"signed STK callback storage",
	() => {
		const pay = darajaRefundFixture();
		test("a repeated callback stores no raw phone, request body or token, including when refused", async () => {
			const { billing, callback, callbackBody, database } = await pay(1000);
			const url = new URL(callback);
			const token = url.searchParams.get("t");
			expect(token).toBeTruthy();
			const rows = async () =>
				(await database.pool.query("select * from provider_event_records"))
					.rows;
			const before = await rows();
			expect(before.length).toBeGreaterThan(0);
			for (const accepted of [true, false]) {
				if (!accepted) url.searchParams.set("t", "not-a-signed-token");
				const result = await billing.handler(
					new Request(url, { method: "POST", body: callbackBody }),
					{ remoteAddress: "196.201.214.200" },
				);
				expect(result.status).toBe(accepted ? 200 : 403);
				const stored = await rows();
				expect(stored).toHaveLength(before.length);
				for (const secret of [
					token!,
					"254712345678",
					"CallbackMetadata",
					"not-a-signed-token",
				])
					expect(JSON.stringify(stored)).not.toContain(secret);
			}
		});
		test.each(["x", "é"])(
			"caps callback bytes at 65536 with %s padding",
			async (char) => {
				const { billing, callback, callbackBody, database } = await pay(1000);
				const raw = JSON.stringify({ ...JSON.parse(callbackBody), pad: "" });
				const n = 65536 - Buffer.byteLength(raw);
				const pad =
					char.repeat(Math.floor(n / Buffer.byteLength(char))) +
					" ".repeat(n % Buffer.byteLength(char));
				const count = async () =>
					(await database.pool.query("select id from provider_event_records"))
						.rowCount;
				const original = await count();
				for (const extra of ["", "x"]) {
					const body = JSON.stringify({
						...JSON.parse(callbackBody),
						pad: pad + extra,
					});
					expect(Buffer.byteLength(body)).toBe(65536 + extra.length);
					const result = await billing.handler(
						new Request(callback, { method: "POST", body }),
						{ remoteAddress: "196.201.214.200" },
					);
					expect(result.status).toBe(extra ? 413 : 200);
					expect(await count()).toBe(original);
				}
			},
		);
	},
);
describe.skipIf(paybillUnavailable !== null)("Paybill callback storage", () => {
	const fixture = usePaybill();
	test.each(["254700000001", "f".repeat(64)])(
		"keeps the payer and names private for %s",
		async (payer) => {
			const { kit, receive } = fixture();
			await receive(paybill("QKLOG00001", "INV-000001", "100", payer));
			for (const table of ["provider_event_records", "payment_receipts"]) {
				const rows = (await kit.pool.query("select * from " + table)).rows;
				expect(rows.length).toBeGreaterThan(0);
				for (const secret of [payer, "Wanjiru", "Akinyi", "Otieno"])
					expect(JSON.stringify(rows)).not.toContain(secret);
			}
		},
	);
});
