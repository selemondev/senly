import { describe, expect, test } from "vitest";

import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	requestPrompt,
} from "../../payments/attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "../../payments/attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"STK callback prompt time",
	() => {
		const merchant = callbackFixture();
		test("a cancellation and its replay preserve the matched prompt's original send time", async () => {
			const h = merchant();
			const phone = "+254712345678";
			const reference = "ws_CO_cancel";
			const id = await requestPrompt(h, phone, reference);
			const [prompt] = await h.attemptsOf(id);
			expect(prompt?.sent_at).toBeInstanceOf(Date);
			const other = await requestPrompt(h, phone, "ws_CO_other");
			h.queryResults.set(reference, "1032");
			const cancelled = stkCallbackBody(reference, 1032, phone);
			await h.deliverStkCallback(cancelled);
			await h.deliverStkCallback(cancelled);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ id: prompt!.id, status: "FAILED", sent_at: prompt!.sent_at },
			]);
			expect(await h.attemptsOf(other)).toMatchObject([
				{ status: "PENDING", provider_reference: "ws_CO_other" },
			]);
		});
	},
);
