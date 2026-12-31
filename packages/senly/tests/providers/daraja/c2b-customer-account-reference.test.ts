import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Daraja account reference validation and settlement",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([
			["1", "0"],
			["250000.00", "0"],
			["250001", "C2B00013"],
			["100.01", "C2B00013"],
		])(
			"validates KES %s before recording a customer payment",
			async (amount, code) => {
				const { customer, post, counts } = fixture();
				const owner = await customer();
				const body = paybill(
					"QKACCT0001",
					owner.account_reference!.toLowerCase(),
					amount,
				);
				expect(await post(body, "c2bValidation")).toMatchObject({
					ResultCode: code,
				});
				expect(await counts()).toMatchObject({ receipts: 0, transactions: 0 });
			},
		);
		test("refuses a missing reference and records nothing", async () => {
			const { post, counts } = fixture();
			for (const route of ["c2bConfirmation", "c2bValidation"] as const)
				await post(paybill("QKACCT0002", " "), route, 403);
			expect(await counts()).toMatchObject({ receipts: 0, transactions: 0 });
		});
		test("does not turn a valid but unknown account into a payment", async () => {
			const { post, settle, counts } = fixture();
			const body = paybill("QKACCT0003", "ACC-ZZZZZZZZ");
			await post(body, "c2bValidation");
			expect(await settle(body)).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
			});
			expect(await counts()).toMatchObject({ receipts: 1, transactions: 0 });
		});
		test("an account match credits only after Pull confirms, even on replay", async () => {
			const { customer, post, receive, ledger, counts } = fixture();
			const owner = await customer();
			const body = paybill(
				"QKACCT0004",
				owner.account_reference!.toLowerCase(),
			);
			await post(body, "c2bValidation");
			const { verify, row } = await receive(body);
			expect(row).toMatchObject({
				status: "NEEDS_REVIEW",
				payment_intent_id: null,
			});
			await expect(verify()).rejects.toThrow();
			ledger.set(body.TransID, body);
			expect(await verify()).toEqual({ status: "credited" });
			await post(body);
			expect(await verify()).toEqual({ status: "unchanged" });
			expect(await counts()).toEqual({
				receipts: 1,
				transactions: 1,
				intents: 1,
				credits: 1,
				paid: 0,
			});
		});
	},
);
