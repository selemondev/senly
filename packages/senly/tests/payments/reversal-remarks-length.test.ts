import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	createDarajaClient,
	type DarajaFetch,
} from "@/core/providers/daraja/client";
import {
	createTestDarajaAdapter,
	NO_CANCEL,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

const fetchMock = vi.fn<DarajaFetch>();

describe("Daraja reversal Remarks", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("SENLY_URL", "");
		fetchMock.mockResolvedValue({
			data: {
				ResponseCode: "0",
				OriginatorConversationID: "oc_1",
				ConversationID: "c_1",
			},
			error: null,
		});
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fetchMock.mockReset();
	});

	it("sends Remarks of at least 2 characters when the refund description is one character", async () => {
		const adapter = createTestDarajaAdapter(
			createDarajaClient({
				baseURL: "https://acme.test/api/billing",
				fetch: fetchMock,
				settings: () => TEST_DARAJA_SETTINGS,
			}),
		);

		await adapter.directClient.reversalRequest(
			{
				transaction_id: "QKA1234567",
				amount: 10000,
				remarks: "x",
			},
			NO_CANCEL,
		);

		const [, init] = fetchMock.mock.calls[0]!;
		// SAFETY: reversalRequest serializes its JSON request body with Remarks.
		const body = JSON.parse(init.body) as { Remarks: string };
		expect(body.Remarks.length).toBeGreaterThanOrEqual(2);
	});

	it.each([
		["x", "Refund"],
		[" x ", "Refund"],
		["   ", "Refund"],
		["", "Refund"],
		["ok", "ok"],
		["  ok  ", "ok"],
		["🎉", "Refund"],
		["🎉🎉", "🎉🎉"],
	])("sends Remarks and Occasion %j as %j", async (description, expected) => {
		await createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch: fetchMock,
			settings: () => TEST_DARAJA_SETTINGS,
		}).reversalRequest(
			{
				transaction_id: "QKA1234567",
				amount: 10000,
				remarks: description,
				occasion: description,
			},
			NO_CANCEL,
		);

		const [, init] = fetchMock.mock.calls[0]!;
		// SAFETY: reversalRequest serializes its JSON request body with Remarks and Occasion.
		const body = JSON.parse(init.body) as {
			Remarks: string;
			Occasion: string;
		};
		expect(body.Remarks).toBe(expected);
		expect(body.Occasion).toBe(expected);
	});
});
