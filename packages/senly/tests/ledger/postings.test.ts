import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { LedgerGroupInvalidError } from "@/core/ledger/ledger-error";
import {
	balanceAppliedPosting,
	balanceReturnedPosting,
	paymentCapturedPosting,
	prorationCreditedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";

const legFor = (
	group: ReturnType<typeof paymentCapturedPosting>,
	account: LedgerAccount,
) => group.legs.find((leg) => leg.account === account);

describe("paymentCapturedPosting", () => {
	it("rejects settlement excess that pushes a valid payment past the safe limit", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: Number.MAX_SAFE_INTEGER,
				settlementExcess: 1,
				sourceId: "pi_overflow",
			}),
		).toThrow(LedgerGroupInvalidError);
	});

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

describe("vatCollectionAccount routing in postings", () => {
	it("posts identical KES 1,500 invoice capture legs on cash basis", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 150_000,
			applied: 150_000,
			tax: 20_690,
			vatInvoice: { vatBasis: "cash" },
			sourceId: "pi_cash_1500",
		});
		expect(group.legs).toEqual([
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount: 150_000,
				currency: KES_MPESA.currency,
				provider: KES_MPESA.network.provider,
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.CREDIT,
				amount: 129_310,
				currency: KES_MPESA.currency,
			},
			{
				account: LedgerAccount.VAT_PAYABLE,
				direction: LedgerDirection.CREDIT,
				amount: 20_690,
				currency: KES_MPESA.currency,
			},
		]);
	});

	it("routes accrual capture and balance application tax to CUSTOMER_RECEIVABLE when no relief is recorded, and back to VAT_PAYABLE with relief", () => {
		const accrualCapture = paymentCapturedPosting({
			...KES_MPESA,
			amount: 150_000,
			applied: 150_000,
			tax: 20_690,
			vatInvoice: { vatBasis: "accrual", hasRelief: false },
			sourceId: "pi_accrual_no_relief",
		});
		expect(accrualCapture.legs).toEqual([
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount: 150_000,
				currency: KES_MPESA.currency,
				provider: KES_MPESA.network.provider,
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.CREDIT,
				amount: 150_000,
				currency: KES_MPESA.currency,
			},
		]);

		const reliefCapture = paymentCapturedPosting({
			...KES_MPESA,
			amount: 150_000,
			applied: 150_000,
			tax: 20_690,
			vatInvoice: { vatBasis: "accrual", hasRelief: true },
			sourceId: "pi_accrual_relief",
		});
		expect(legFor(reliefCapture, LedgerAccount.VAT_PAYABLE)).toMatchObject({
			direction: LedgerDirection.CREDIT,
			amount: 20_690,
		});
		expect(
			legFor(reliefCapture, LedgerAccount.CUSTOMER_RECEIVABLE),
		).toMatchObject({
			direction: LedgerDirection.CREDIT,
			amount: 129_310,
		});

		const accrualBalance = balanceAppliedPosting({
			amount: 150_000,
			currency: KES_MPESA.currency,
			tax: 20_690,
			vatInvoice: { vatBasis: "accrual" },
			sourceId: "cbt_accrual",
		});
		expect(accrualBalance.legs).toEqual([
			{
				account: LedgerAccount.CUSTOMER_BALANCE,
				direction: LedgerDirection.DEBIT,
				amount: 150_000,
				currency: KES_MPESA.currency,
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.CREDIT,
				amount: 150_000,
				currency: KES_MPESA.currency,
			},
		]);

		const accrualRefund = refundSettledPosting({
			...KES_DARAJA,
			amount: 150_000,
			tax: 20_690,
			vatInvoice: { vatBasis: "accrual" },
			sourceId: "re_accrual",
		});
		expect(
			accrualRefund.legs.some(
				(leg) => leg.account === LedgerAccount.VAT_PAYABLE,
			),
		).toBe(false);
		expect(
			accrualRefund.legs.find(
				(leg) => leg.account === LedgerAccount.CUSTOMER_RECEIVABLE,
			),
		).toMatchObject({ direction: LedgerDirection.DEBIT, amount: 20_690 });

		const accrualReturned = balanceReturnedPosting({
			amount: 150_000,
			currency: KES_MPESA.currency,
			tax: 20_690,
			vatInvoice: { vatBasis: "accrual" },
			sourceId: "cbt_ret_accrual",
		});
		expect(
			accrualReturned.legs.find(
				(leg) => leg.account === LedgerAccount.CUSTOMER_RECEIVABLE,
			),
		).toMatchObject({ direction: LedgerDirection.DEBIT, amount: 20_690 });

		const proration = prorationCreditedPosting({
			amount: 150_000,
			currency: KES_MPESA.currency,
			tax: 20_690,
			sourceId: "cbt_pror_vat",
		});
		expect(
			proration.legs.find((leg) => leg.account === LedgerAccount.VAT_PAYABLE),
		).toMatchObject({ direction: LedgerDirection.DEBIT, amount: 20_690 });
	});

	it("posts no VAT on a held unapplied part payment", () => {
		const held = paymentCapturedPosting({
			...KES_MPESA,
			amount: 50_000,
			applied: 0,
			tax: 0,
			vatInvoice: { vatBasis: "cash" },
			sourceId: "pi_held_part",
		});
		expect(held.legs).toEqual([
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount: 50_000,
				currency: KES_MPESA.currency,
				provider: KES_MPESA.network.provider,
			},
			{
				account: LedgerAccount.REFUNDS_PAYABLE,
				direction: LedgerDirection.CREDIT,
				amount: 50_000,
				currency: KES_MPESA.currency,
			},
		]);
		expect(legFor(held, LedgerAccount.VAT_PAYABLE)).toBeUndefined();
	});
});
