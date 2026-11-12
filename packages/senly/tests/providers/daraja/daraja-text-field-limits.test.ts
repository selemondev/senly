import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import type { $fetch } from "@/core/utils/fetch";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

const client = () =>
	createDarajaClient({
		baseURL: "http://localhost:3000/api/billing",
		getTunnelURL: () => "https://t.acme.test",
		fetch,
	});

const sentBody = (): Record<string, unknown> => {
	const [, init] = fetchMock.mock.calls[0]!;
	return JSON.parse(init.body);
};

beforeEach(() => {
	vi.stubEnv("NODE_ENV", "development");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "precomputed-credential");
	fetchMock.mockResolvedValue({
		data: {
			ResponseCode: "0",
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
			OriginatorConversationID: "oc_1",
			ConversationID: "AG_1",
		},
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

describe("STK Push TransactionDesc", () => {
	test("a description with an emoji at character 13 sends well-formed text of at most 13 characters", async () => {
		await client().stkPush({
			amount: 100,
			phone_number: "0712345678",
			account_reference: "0f3c9a1b2d4e",
			transaction_desc: "Payment for 🎉 party",
		});

		const desc = String(sentBody().TransactionDesc);
		expect(desc.isWellFormed()).toBe(true);
		expect([...desc].length).toBeLessThanOrEqual(13);
	});
});

describe("Reversal Remarks", () => {
	test("a refund description with an emoji at character 100 sends well-formed Remarks", async () => {
		await client().reversalRequest({
			transaction_id: "OEI2AK4Q16",
			amount: 10000,
			remarks: `${"r".repeat(99)}😀 refund`,
		});

		const remarks = String(sentBody().Remarks);
		expect(remarks.isWellFormed()).toBe(true);
	});
});

describe("STK Push AccountReference", () => {
	test("a reference with an emoji at character 12 sends well-formed text of at most 12 characters", async () => {
		await client().stkPush({
			amount: 100,
			phone_number: "0712345678",
			account_reference: `${"a".repeat(11)}🎉tail`,
		});

		const reference = String(sentBody().AccountReference);
		expect(reference.isWellFormed()).toBe(true);
		expect([...reference].length).toBeLessThanOrEqual(12);
	});
});
