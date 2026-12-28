import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { prompt } from "@/test-support/configured-stk";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"Daraja receipt verification",
	() => {
		const merchant = callbackFixture();
		let seq = 0;
		const request = () =>
			prompt(merchant(), "TKL" + String(++seq).padStart(7, "0"));
		test.each([
			"PhoneNumber",
			"MpesaReceiptNumber",
			"TransactionDate",
			"Amount",
		])(
			"a late callback missing %s waits for matching evidence and captures once",
			async (field) => {
				const h = merchant();
				const charge = await request();
				await charge.check();
				await expectNoCapture(h, charge.id);
				const incomplete = charge.success();
				const metadata = incomplete.Body.stkCallback.CallbackMetadata!;
				metadata.Item = metadata.Item.filter((item) => item.Name !== field);
				await charge.accept(incomplete);
				await charge.check();
				expect(await charge.receipts()).toEqual([]);
				expect(await charge.attempts()).toMatchObject([
					{ reconciliation_required_at: expect.any(Date) },
				]);
				await charge.accept();
				await charge.check();
				await charge.check();
				await charge.verifyCapture();
			},
		);
		test.each([
			["PhoneNumber", 254733111000],
			["Amount", 11],
			["TransactionDate", 20261120090001],
			["MpesaReceiptNumber", "TKOTHER001"],
		] as const)(
			"conflicting %s in two notifications cannot authorize a capture",
			async (field, value) => {
				const h = merchant();
				const charge = await request();
				const conflict = charge.success();
				conflict.Body.stkCallback.CallbackMetadata!.Item.find(
					(item) => item.Name === field,
				)!.Value = value;
				await charge.accept();
				await charge.accept(conflict);
				await charge.check();
				expect(await charge.receipts()).toEqual([]);
				await expectNoCapture(h, charge.id);
			},
		);
		test.each([
			["TransactionDate", 20260230090000],
			["PhoneNumber", "254733***222"],
			["PhoneNumber", "0733***222"],
			["PhoneNumber", "+254202345678"],
		] as const)(
			"malformed %s = %s is rejected before any evidence is stored",
			async (field, value) => {
				const h = merchant();
				const charge = await request();
				const malformed = charge.success();
				malformed.Body.stkCallback.CallbackMetadata!.Item.find(
					(item) => item.Name === field,
				)!.Value = value;
				const response = await charge.notify(malformed);
				expect(response.ok).toBe(false);
				await charge.check();
				expect(await charge.receipts()).toEqual([]);
				await expectNoCapture(h, charge.id);
				await charge.accept();
				await charge.check();
				await charge.verifyCapture();
			},
		);
		test.each([
			["0", 1032],
			["1032", 0],
		] as const)(
			"server status %s cannot settle a contradictory callback %i",
			async (status, code) => {
				const h = merchant();
				const charge = await request();
				h.queryResults.set(charge.reference, status);
				await charge.accept(
					stkCallbackBody(charge.reference, code, charge.phone, charge.receipt),
				);
				await charge.check();
				expect(await charge.attempts()).toMatchObject([
					{ status: "PENDING", reconciliation_required_at: expect.any(Date) },
				]);
				expect(await charge.receipts()).toHaveLength(0);
				await expectNoCapture(h, charge.id);
			},
		);
		test("a provider receipt is linked only after verification and public payment events hide callback details", async () => {
			const h = merchant();
			const charge = await request();
			await charge.accept();
			await expectNoCapture(h, charge.id);
			expect(await charge.receipts()).toHaveLength(0);
			await charge.check();
			await charge.verifyCapture();
			const [event] = await h.db.select("events", {
				object_id: stripPrefix(charge.id),
				type: "payment_intent.succeeded",
			});
			const payload = JSON.stringify(event!.data);
			for (const secret of [
				charge.phone.slice(1),
				charge.url,
				charge.receipt,
				"configured_charge",
				"CallbackMetadata",
			])
				expect(payload).not.toContain(secret);
		});
		test("a modified callback token cannot authorize a payment", async () => {
			const h = merchant();
			const charge = await request();
			const url = new URL(charge.url);
			url.searchParams.set("t", url.searchParams.get("t") + "x");
			const response = await h.deliverStkCallback(
				charge.success(),
				url.toString(),
			);
			expect(response.ok).toBe(false);
			await charge.check();
			await expectNoCapture(h, charge.id);
			await charge.accept();
			await charge.check();
			await charge.verifyCapture();
		});
	},
);
