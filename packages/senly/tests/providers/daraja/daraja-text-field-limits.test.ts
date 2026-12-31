import {
	createDarajaClient,
	type DarajaClientOptions,
} from "@senly/provider/daraja/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NO_CANCEL, darajaClientOptions } from "@/test-support/daraja";

interface DarajaSentBody {
	TransactionDesc?: string;
	Remarks?: string;
	Occasion?: string;
	AccountReference?: string;
}

const fetchMock = vi.fn<DarajaClientOptions["request"]>();

const client = () => createDarajaClient(darajaClientOptions(fetchMock));

const sentBody = (): DarajaSentBody => {
	const [init] = fetchMock.mock.calls[0]!;
	return JSON.parse(init.body);
};

beforeEach(() => {
	vi.stubEnv("NODE_ENV", "development");
	fetchMock.mockResolvedValue({
		error: null,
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
		await client().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "0f3c9a1b2d4e",
				transaction_desc: "Payment for 🎉 party",
			},
			NO_CANCEL,
		);

		const desc = String(sentBody().TransactionDesc);
		expect(desc.isWellFormed()).toBe(true);
		expect([...desc].length).toBeLessThanOrEqual(13);
	});
});

describe("Reversal Remarks", () => {
	test("a refund description with an emoji at character 100 sends well-formed Remarks", async () => {
		await client().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
				remarks: `${"r".repeat(99)}😀 refund`,
			},
			NO_CANCEL,
		);

		const remarks = String(sentBody().Remarks);
		expect(remarks.isWellFormed()).toBe(true);
	});
});

describe("STK Push AccountReference", () => {
	test("a reference with an emoji at character 12 sends well-formed text of at most 12 characters", async () => {
		await client().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: `${"a".repeat(11)}🎉tail`,
			},
			NO_CANCEL,
		);

		const reference = String(sentBody().AccountReference);
		expect(reference.isWellFormed()).toBe(true);
		expect([...reference].length).toBeLessThanOrEqual(12);
	});
});

describe("Daraja text limits for plain text", () => {
	test("a 40-character TransactionDesc is cut to its first 13 characters", async () => {
		await client().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "0f3c9a1b2d4e",
				transaction_desc: "Monthly subscription payment for Acme Gym",
			},
			NO_CANCEL,
		);

		expect(sentBody().TransactionDesc).toBe("Monthly subsc");
	});

	test("a TransactionDesc of exactly 13 characters is sent unchanged", async () => {
		await client().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "0f3c9a1b2d4e",
				transaction_desc: "Invoice INV-1",
			},
			NO_CANCEL,
		);

		expect(sentBody().TransactionDesc).toBe("Invoice INV-1");
	});

	test("an omitted TransactionDesc sends Payment", async () => {
		await client().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "0f3c9a1b2d4e",
			},
			NO_CANCEL,
		);

		expect(sentBody().TransactionDesc).toBe("Payment");
	});

	test("long invoice references with one prefix produce distinct stable 12-character identifiers", async () => {
		const reference = async (account_reference: string) => {
			fetchMock.mockClear();
			await client().stkPush(
				{ amount: 100, phone_number: "0712345678", account_reference },
				NO_CANCEL,
			);
			return sentBody().AccountReference;
		};
		const original = "INVOICE0123456789012345678901";
		const first = await reference(original);
		expect(first).toMatch(/^[a-zA-Z0-9]{12}$/);
		expect(await reference(original)).toBe(first);
		expect(await reference(original + "2")).not.toBe(first);
		expect(await reference("INVOICE01234")).toBe("INVOICE01234");
	});
	test("a 250-character reversal remark is cut to 100 characters on Remarks and Occasion", async () => {
		await client().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
				remarks: "r".repeat(250),
				occasion: "o".repeat(250),
			},
			NO_CANCEL,
		);

		expect(sentBody()).toMatchObject({
			Remarks: "r".repeat(100),
			Occasion: "o".repeat(100),
		});
	});

	test("a blank or one-character reversal remark is sent as Refund", async () => {
		await client().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
				remarks: "   ",
				occasion: "x",
			},
			NO_CANCEL,
		);

		expect(sentBody()).toMatchObject({ Remarks: "Refund", Occasion: "Refund" });
	});
});
