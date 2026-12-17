import { describe, expect, test } from "vitest";

import {
	createTestDarajaAdapter,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

const payWithReference = (stkTarget: typeof TEST_DARAJA_SETTINGS.stkTarget) => {
	const network = createTestDarajaAdapter(undefined, {
		...TEST_DARAJA_SETTINGS,
		stkTarget,
	}).describe().networks[0];
	return network?.flow === "PUSH_PROMPT" ? network.payWithReference : null;
};

describe("Daraja paybill instructions follow the STK target", () => {
	test("a paybill short code offers pay_with_reference", () => {
		expect(payWithReference({ transactionType: "paybill" })).toEqual({
			expiresAfterMs: 900_000,
			minExpiresAfterMs: 300_000,
			watchGraceMs: 3_600_000,
			minWatchGraceMs: 600_000,
		});
	});

	test("a Buy Goods till offers no pay_with_reference", () => {
		expect(
			payWithReference({ transactionType: "till", tillNumber: "123456" }),
		).toBeUndefined();
	});
});
