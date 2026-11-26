import { describe, expect, test } from "vitest";

import { testClockTransferSchema } from "@/core/schemas";

const transfer = (payer: string) =>
	testClockTransferSchema.safeParse({
		network: "mpesa",
		account: "INV-1",
		amount: 100,
		payer,
	});

describe("testClockTransferSchema", () => {
	test.each(["254708000001", "+254708000001", "0712 345 678"])(
		"accepts payer %s on mpesa network",
		(payer) => {
			expect(transfer(payer).data?.payer).toBe(payer);
			expect(transfer(payer).data?.network).toBe("mpesa");
		},
	);

	test("requires network", () => {
		expect(
			testClockTransferSchema.safeParse({
				account: "INV-1",
				amount: 100,
				payer: "254708000001",
			}).success,
		).toBe(false);
	});
});
