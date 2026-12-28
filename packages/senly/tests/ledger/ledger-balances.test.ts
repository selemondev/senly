import { describe, expect, it } from "vitest";

import { buildLedgerBalances } from "@/core/ledger/balances";
import { ledgerBalanceRequestSchema } from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

it("refuses a partial balance report when stored entries include an unknown currency", async () => {
	const adapter = partialFake<DBAdapter>({
		selectRows: async () =>
			["KES", "ZZZ"].flatMap((currency) => [
				{
					currency,
					account: "CUSTOMER_RECEIVABLE",
					direction: "DEBIT",
					total: 100,
				},
				{ currency, account: "REVENUE", direction: "CREDIT", total: 100 },
			]),
	});
	await expect(buildLedgerBalances(adapter, {})).rejects.toMatchObject({
		errorCode: "LEDGER_CURRENCY_INVALID",
		statusCode: 500,
		context: { currency: "ZZZ" },
	});
});

describe("ledgerBalanceRequestSchema", () => {
	it("refuses a range that ends before it starts", () => {
		const result = ledgerBalanceRequestSchema.safeParse({
			created_gte: 200,
			created_lt: 100,
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["created_gte"]);
	});

	it("accepts a missing range", () => {
		expect(ledgerBalanceRequestSchema.safeParse({}).success).toBe(true);
	});
});
