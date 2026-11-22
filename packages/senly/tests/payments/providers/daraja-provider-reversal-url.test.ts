import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import type { $fetch } from "@/core/utils/fetch";
import { createTestDarajaAdapter } from "@/test-support/daraja";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

describe("Daraja provider reversal ResultURL", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("SENLY_URL", "");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600638");
		vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
		fetchMock.mockResolvedValue({
			data: {
				ResponseCode: "0",
				OriginatorConversationID: "oc_1",
				ConversationID: "c_1",
			},
		});
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fetchMock.mockReset();
	});

	it("sends Safaricom the instance callback route, not SENLY_URL", async () => {
		const adapter = createTestDarajaAdapter(
			createDarajaClient({ baseURL: "https://acme.test/api/billing", fetch }),
		);

		await adapter.gaps.reversalWithSecondaryReferences({
			transaction_id: "QKA1234567",
			amount: 10000,
		});

		const [path, init] = fetchMock.mock.calls[0]!;
		expect(path).toBe("/mpesa/reversal/v1/request");
		const body = JSON.parse(init.body);
		expect(body.ResultURL).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
		expect(body.QueueTimeOutURL).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
	});
});
