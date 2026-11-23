import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { LedgerGroupInvalidError } from "@/core/ledger/ledger-error";
import {
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";

const legFor = (
	group: ReturnType<typeof paymentCapturedPosting>,
	account: LedgerAccount,
) => group.legs.find((leg) => leg.account === account);

describe("paymentCapturedPosting", () => {
	it("splits gross into PROVIDER_CLEARING debit, REVENUE net, VAT_PAYABLE tax", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 11700,
			tax: 1608,
			sourceId: "pi_1",
		});
		expect(group.legs).toHaveLength(3);
		expect(legFor(group, LedgerAccount.PROVIDER_CLEARING)).toMatchObject({
			direction: LedgerDirection.DEBIT,
			amount: 11700,
		});
		expect(legFor(group, LedgerAccount.REVENUE)).toMatchObject({
			direction: LedgerDirection.CREDIT,
			amount: 10092,
		});
		expect(legFor(group, LedgerAccount.VAT_PAYABLE)).toMatchObject({
			direction: LedgerDirection.CREDIT,
			amount: 1608,
		});
		const debits = group.legs
			.filter((l) => l.direction === LedgerDirection.DEBIT)
			.reduce((s, l) => s + l.amount, 0);
		const credits = group.legs
			.filter((l) => l.direction === LedgerDirection.CREDIT)
			.reduce((s, l) => s + l.amount, 0);
		expect(debits).toBe(credits);
	});

	it("is the classic two-leg capture when tax is zero or omitted", () => {
		for (const group of [
			paymentCapturedPosting({ ...KES_MPESA, amount: 5000, sourceId: "pi_2" }),
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 5000,
				tax: 0,
				sourceId: "pi_2",
			}),
		]) {
			expect(group.legs).toHaveLength(2);
			expect(legFor(group, LedgerAccount.VAT_PAYABLE)).toBeUndefined();
			expect(legFor(group, LedgerAccount.REVENUE)?.amount).toBe(5000);
		}
	});

	it("emits a two-leg MPESA/VAT group when the whole amount is tax (net = 0)", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 1600,
			tax: 1600,
			sourceId: "pi_3",
		});
		expect(group.legs).toHaveLength(2);
		expect(legFor(group, LedgerAccount.REVENUE)).toBeUndefined();
		expect(legFor(group, LedgerAccount.VAT_PAYABLE)?.amount).toBe(1600);
	});

	it("rejects tax that is negative, non-integer, or exceeds the gross", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1000,
				tax: -1,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1000,
				tax: 10.5,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1000,
				tax: 1001,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
	});

	it("books a whole-shilling over-collection as a customer credit (settlement difference)", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 1050,
			tax: 0,
			settlementExcess: 50,
			sourceId: "pi_excess",
		});
		expect(legFor(group, LedgerAccount.PROVIDER_CLEARING)).toMatchObject({
			direction: LedgerDirection.DEBIT,
			amount: 1100,
		});
		expect(legFor(group, LedgerAccount.REVENUE)?.amount).toBe(1050);
		expect(legFor(group, LedgerAccount.CREDITS_LIABILITY)).toMatchObject({
			direction: LedgerDirection.CREDIT,
			amount: 50,
		});
		const debits = group.legs
			.filter((l) => l.direction === LedgerDirection.DEBIT)
			.reduce((s, l) => s + l.amount, 0);
		const credits = group.legs
			.filter((l) => l.direction === LedgerDirection.CREDIT)
			.reduce((s, l) => s + l.amount, 0);
		expect(debits).toBe(credits);
	});

	it("keeps the classic capture when the over-collection is zero", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 5000,
			settlementExcess: 0,
			sourceId: "pi_whole",
		});
		expect(group.legs).toHaveLength(2);
		expect(legFor(group, LedgerAccount.CREDITS_LIABILITY)).toBeUndefined();
	});

	it("rejects a negative or non-integer settlement excess", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1000,
				settlementExcess: -1,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1000,
				settlementExcess: 12.5,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
	});
});

describe("refundSettledPosting", () => {
	it("mirrors the split: REVENUE net + VAT_PAYABLE tax debited, PROVIDER_CLEARING credited", () => {
		const group = refundSettledPosting({
			...KES_DARAJA,
			amount: 11700,
			tax: 1608,
			sourceId: "re_1",
		});
		expect(group.legs).toHaveLength(3);
		expect(
			group.legs.find(
				(l) =>
					l.account === LedgerAccount.VAT_PAYABLE &&
					l.direction === LedgerDirection.DEBIT,
			)?.amount,
		).toBe(1608);
		expect(
			group.legs.find(
				(l) =>
					l.account === LedgerAccount.REVENUE &&
					l.direction === LedgerDirection.DEBIT,
			)?.amount,
		).toBe(10092);
		expect(
			group.legs.find((l) => l.account === LedgerAccount.PROVIDER_CLEARING)
				?.direction,
		).toBe(LedgerDirection.CREDIT);
	});

	it("is the classic two-leg refund when tax is zero", () => {
		const group = refundSettledPosting({
			...KES_DARAJA,
			amount: 5000,
			sourceId: "re_2",
		});
		expect(group.legs).toHaveLength(2);
		expect(
			group.legs.some((l) => l.account === LedgerAccount.VAT_PAYABLE),
		).toBe(false);
	});
});

describe("assertTaxWithinGross — gross amount integrity (regression)", () => {
	it("rejects a fractional gross amount (integer-money invariant)", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 100.5,
				tax: 0,
				sourceId: "pi_frac",
			}),
		).toThrow();
	});

	it("rejects a negative gross amount", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: -100,
				tax: 0,
				sourceId: "pi_neg",
			}),
		).toThrow();
	});
});
