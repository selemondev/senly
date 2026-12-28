import {
	createDarajaClient,
	type DarajaClientOptions,
} from "@senly/provider/daraja/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { darajaClientOptions, NO_CANCEL } from "@/test-support/daraja";

const fetchMock = vi.fn<DarajaClientOptions["request"]>();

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
		await createDarajaClient(darajaClientOptions(fetchMock)).reversalRequest(
			{
				transaction_id: "QKA1234567",
				amount: 10000,
				remarks: "x",
			},
			NO_CANCEL,
		);

		const [init] = fetchMock.mock.calls[0]!;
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
		await createDarajaClient(darajaClientOptions(fetchMock)).reversalRequest(
			{
				transaction_id: "QKA1234567",
				amount: 10000,
				remarks: description,
				occasion: description,
			},
			NO_CANCEL,
		);

		const [init] = fetchMock.mock.calls[0]!;
		// SAFETY: reversalRequest serializes its JSON request body with Remarks and Occasion.
		const body = JSON.parse(init.body) as {
			Remarks: string;
			Occasion: string;
		};
		expect(body.Remarks).toBe(expected);
		expect(body.Occasion).toBe(expected);
	});
});
