import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { LedgerGroupInvalidError } from "@/core/ledger/ledger-error";
import {
	PAYOUT_FEE_SOURCE,
	PAYOUT_SOURCE,
	payoutFeePosting,
	payoutSettledPosting,
} from "@/core/ledger/postings";

const total = (
	group: ReturnType<typeof payoutSettledPosting>,
	direction: LedgerDirection,
) =>
	group.legs.reduce(
		(sum, leg) => (leg.direction === direction ? sum + leg.amount : sum),
		0,
	);

describe("payoutSettledPosting", () => {
	it("debits PAYOUTS_PAYABLE and credits MPESA_B2C_UTILITY for the payout amount", () => {
		const group = payoutSettledPosting({ amount: 250_000, sourceId: "po_1" });

		expect(group.sourceType).toBe("payout");
		expect(group.sourceType).toBe(PAYOUT_SOURCE);
		expect(group.sourceId).toBe("po_1");
		expect(group.legs).toEqual([
			{
				account: LedgerAccount.PAYOUTS_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount: 250_000,
			},
			{
				account: LedgerAccount.MPESA_B2C_UTILITY,
				direction: LedgerDirection.CREDIT,
				amount: 250_000,
			},
		]);
	});

	it("balances its legs", () => {
		const group = payoutSettledPosting({ amount: 12_300, sourceId: "po_2" });
		expect(total(group, LedgerDirection.DEBIT)).toBe(
			total(group, LedgerDirection.CREDIT),
		);
	});

	it.each([0, -100, 100.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects the amount %s",
		(amount) => {
			expect(() => payoutSettledPosting({ amount, sourceId: "po_3" })).toThrow(
				LedgerGroupInvalidError,
			);
		},
	);

	it("debits CUSTOMER_BALANCE for the portion paid from the balance", () => {
		const group = payoutSettledPosting({
			amount: 100_000,
			fromBalance: 100_000,
			sourceId: "po_4",
		});

		expect(group.legs).toEqual([
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.DEBIT,
				amount: 100_000,
			},
			{
				account: LedgerAccount.MPESA_B2C_UTILITY,
				direction: LedgerDirection.CREDIT,
				amount: 100_000,
			},
		]);
	});

	it("splits the debit between CUSTOMER_BALANCE and PAYOUTS_PAYABLE when the balance covered only part", () => {
		const group = payoutSettledPosting({
			amount: 100_000,
			fromBalance: 40_000,
			sourceId: "po_5",
		});

		expect(group.legs).toEqual([
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.DEBIT,
				amount: 40_000,
			},
			{
				account: LedgerAccount.PAYOUTS_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount: 60_000,
			},
			{
				account: LedgerAccount.MPESA_B2C_UTILITY,
				direction: LedgerDirection.CREDIT,
				amount: 100_000,
			},
		]);
		expect(total(group, LedgerDirection.DEBIT)).toBe(
			total(group, LedgerDirection.CREDIT),
		);
	});

	it.each([-1, 100_001, 0.5])(
		"rejects a balance portion of %s",
		(fromBalance) => {
			expect(() =>
				payoutSettledPosting({
					amount: 100_000,
					fromBalance,
					sourceId: "po_6",
				}),
			).toThrow(LedgerGroupInvalidError);
		},
	);
});

describe("payoutFeePosting", () => {
	it("debits MPESA_FEES and credits MPESA_B2C_UTILITY under the payout_fee source", () => {
		const group = payoutFeePosting({ amount: 3_300, sourceId: "po_1" });

		expect(group.sourceType).toBe("payout_fee");
		expect(group.sourceType).toBe(PAYOUT_FEE_SOURCE);
		expect(group.sourceId).toBe("po_1");
		expect(group.legs).toEqual([
			{
				account: LedgerAccount.MPESA_FEES,
				direction: LedgerDirection.DEBIT,
				amount: 3_300,
			},
			{
				account: LedgerAccount.MPESA_B2C_UTILITY,
				direction: LedgerDirection.CREDIT,
				amount: 3_300,
			},
		]);
		expect(total(group, LedgerDirection.DEBIT)).toBe(
			total(group, LedgerDirection.CREDIT),
		);
	});

	it.each([0, -1, 0.5, Number.NaN])("rejects the fee %s", (amount) => {
		expect(() => payoutFeePosting({ amount, sourceId: "po_4" })).toThrow(
			LedgerGroupInvalidError,
		);
	});

	it("uses a different source type than the settled posting so both keep their own B2C credit", () => {
		expect(PAYOUT_SOURCE).not.toBe(PAYOUT_FEE_SOURCE);
	});
});
