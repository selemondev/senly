import { describe, expect, test } from "vitest";

import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
	requestPrompt,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

const phone = "+254712345678";

describe.skipIf(integrationUnavailableReason() !== null)(
	"STK callback payer verification",
	() => {
		const merchant = callbackFixture();

		test.each([
			[phone, 254712345678, "TKPHONE001"],
			["0712345678", 254712345678, "TKPHONE002"],
			["254712345678", 254712345678, "TKPHONE003"],
			[phone, "0712345678", "TKPHONE004"],
		] as const)(
			"matches the prompted phone %s to a callback naming %s",
			async (prompted, reported, receipt) => {
				const h = merchant();
				const reference = "ws_CO_" + receipt;
				const id = await requestPrompt(h, prompted, reference);
				const body = stkCallbackBody(reference, 0, phone, receipt);
				body.Body.stkCallback.CallbackMetadata!.Item.find(
					(item) => item.Name === "PhoneNumber",
				)!.Value = reported;
				await h.deliverStkCallback(body);
				expect(await h.intentOf(id)).toMatchObject({
					status: "SUCCEEDED",
					amount_received: 150000,
					currency: "KES",
				});
				expect(
					await h.db.internal.findPaymentReceiptByProviderTransactionId(
						"daraja",
						"mpesa",
						receipt,
					),
				).toMatchObject({ status: "SETTLED", payer_phone_number: phone });
			},
		);

		test.each([254733999000, "0733999000", undefined])(
			"a callback identifying the payer as %s cannot settle the prompt",
			async (reported) => {
				const h = merchant();
				const reference = "ws_CO_payer_" + reported;
				const id = await requestPrompt(h, phone, reference);
				const body = stkCallbackBody(reference, 0, phone, "TKPHONE005");
				const metadata = body.Body.stkCallback.CallbackMetadata!;
				if (reported === undefined)
					metadata.Item = metadata.Item.filter(
						(item) => item.Name !== "PhoneNumber",
					);
				else
					metadata.Item.find((item) => item.Name === "PhoneNumber")!.Value =
						reported;
				await h.deliverStkCallback(body);
				expect((await h.intentOf(id)).status).toBe("PROCESSING");
				expect(await h.attemptsOf(id)).toMatchObject([
					{
						status: "PENDING",
						receipt_id: null,
						reconciliation_required_at: expect.any(Date),
					},
				]);
				await expectNoCapture(h, id);
			},
		);

		test("a confirmed cancellation needs no payer in the callback", async () => {
			const h = merchant();
			const ref = "ws_CO_canceled";
			const id = await requestPrompt(h, phone, ref);
			h.queryResults.set(ref, "1032");
			await h.deliverStkCallback(stkCallbackBody(ref, 1032, phone));
			expect((await h.intentOf(id)).status).toBe("REQUIRES_CONFIRMATION");
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "FAILED", receipt_id: null },
			]);
			await expectNoCapture(h, id);
		});
	},
);
