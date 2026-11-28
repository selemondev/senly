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
			expect(transfer(payer).data).toMatchObject({ payer, network: "mpesa" });
		},
	);

	test("accepts an outbound transfer with a destination", () => {
		expect(
			testClockTransferSchema.safeParse({
				direction: "outbound",
				network: "base",
				destination: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
				amount: 775,
				status: "pending",
			}).data,
		).toMatchObject({ direction: "outbound", status: "pending" });
	});

	test("rejects an outbound transfer without a destination", () => {
		expect(
			testClockTransferSchema.safeParse({
				direction: "outbound",
				network: "base",
				account: "INV-1",
				amount: 775,
				payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
			}).success,
		).toBe(false);
	});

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
