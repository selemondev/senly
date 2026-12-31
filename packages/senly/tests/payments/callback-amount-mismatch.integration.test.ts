import { describe, expect, it } from "vitest";

import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
	requestPrompt,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"STK callback amount mismatch",
	() => {
		const merchant = callbackFixture();
		it.each([1499, 1501])(
			"holds a KES %i callback for review against a KES 1500 prompt",
			async (amount) => {
				const h = merchant();
				const phone = "+254700000000";
				const reference = "ws_CO_amount_" + amount;
				const id = await requestPrompt(h, phone, reference);
				const body = stkCallbackBody(reference, 0, phone, "TKAMNT" + amount);
				body.Body.stkCallback.CallbackMetadata!.Item.find(
					(item) => item.Name === "Amount",
				)!.Value = amount;
				await h.deliverStkCallback(body);
				expect(await h.intentOf(id)).toMatchObject({
					status: "PROCESSING",
					currency: "KES",
					amount: 150000,
				});
				expect(await h.attemptsOf(id)).toMatchObject([
					{
						status: "PENDING",
						receipt_id: null,
						reconciliation_required_at: expect.any(Date),
					},
				]);
				await expectNoCapture(h, id);
				expect(
					await h.db.select("provider_event_records", {
						event_type: "provider.payment",
					}),
				).toEqual([]);
			},
		);
	},
);
