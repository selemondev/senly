import { Currency, LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	addUtcMonths,
	planInvoiceRecognition,
	recognitionSchedule,
} from "@/core/ledger/accrual";
import { LedgerGroupInvalidError } from "@/core/ledger/ledger-error";
import {
	invoiceFinalizedPosting,
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";

const at = (iso: string) => new Date(iso);

describe("addUtcMonths", () => {
	it("keeps the day of the month", () => {
		expect(addUtcMonths(at("2026-03-15T08:00:00Z"), 12).toISOString()).toBe(
			"2027-03-15T08:00:00.000Z",
		);
	});

	it("clamps to the last day of a shorter month", () => {
		expect(addUtcMonths(at("2026-01-31T00:00:00Z"), 1).toISOString()).toBe(
			"2026-02-28T00:00:00.000Z",
		);
	});
});

describe("recognitionSchedule", () => {
	it("gives a period of whole months one equal share for each month", () => {
		const parts = recognitionSchedule(
			at("2026-01-01T00:00:00Z"),
			at("2027-01-01T00:00:00Z"),
		);

		expect(parts).toHaveLength(12);
		expect(new Set(parts.map((part) => part.weight))).toEqual(new Set([1]));
		expect(parts[11]!.at.toISOString()).toBe("2026-12-01T00:00:00.000Z");
	});

	it("weights a period that is not whole months by days", () => {
		const parts = recognitionSchedule(
			at("2026-01-01T00:00:00Z"),
			at("2026-02-16T00:00:00Z"),
		);

		expect(parts).toHaveLength(2);
		expect(parts[0]!.weight).toBeGreaterThan(parts[1]!.weight);
	});

	it("gives a period under one day a single share", () => {
		expect(
			recognitionSchedule(
				at("2026-01-01T00:00:00Z"),
				at("2026-01-01T06:00:00Z"),
			),
		).toHaveLength(1);
	});
});

describe("planInvoiceRecognition", () => {
	const finalizedAt = at("2026-01-01T01:00:00Z");

	it("earns the first month and defers the other 11 of a 12 month plan", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 12_000_000,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: at("2026-01-01T00:00:00Z"),
					period_end: at("2027-01-01T00:00:00Z"),
					rounding: false,
				},
			],
			finalizedAt,
		);

		expect(plan).toMatchObject({
			receivable: 12_000_000,
			revenue: 1_000_000,
			deferred: 11_000_000,
		});
		expect(plan.slices).toHaveLength(11);
		expect(
			plan.slices.every(
				(slice) =>
					slice.amount === 1_000_000 && slice.currency === Currency.KES,
			),
		).toBe(true);
	});

	it("splits an indivisible USD schedule cleanly with applyRatio and subtractMoney", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 10_000,
					discount_amount: 0,
					currency: Currency.USD,
					period_start: at("2026-01-01T00:00:00Z"),
					period_end: at("2026-04-01T00:00:00Z"),
					rounding: false,
				},
			],
			finalizedAt,
		);

		expect(plan.receivable).toBe(10_000);
		expect(plan.revenue + plan.deferred).toBe(10_000);
		expect(plan.slices).toHaveLength(2);
		expect(plan.slices.every((slice) => slice.currency === Currency.USD)).toBe(
			true,
		);
		expect(plan.slices.reduce((sum, slice) => sum + slice.amount, 0)).toBe(
			plan.deferred,
		);
	});

	it("earns a line with no period at once", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 3_000_000,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: null,
					period_end: null,
					rounding: false,
				},
			],
			finalizedAt,
		);

		expect(plan).toEqual({
			receivable: 3_000_000,
			revenue: 3_000_000,
			deferred: 0,
			rounding: 0,
			slices: [],
		});
	});

	it("takes the discount off the line before it splits", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 13_000_000,
					discount_amount: 1_000_000,
					currency: Currency.KES,
					period_start: at("2026-01-01T00:00:00Z"),
					period_end: at("2027-01-01T00:00:00Z"),
					rounding: false,
				},
			],
			finalizedAt,
		);

		expect(plan.receivable).toBe(12_000_000);
		expect(plan.deferred).toBe(11_000_000);
	});

	it("takes a negative line out of the deferred amount", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 1_200_000,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: at("2026-02-01T00:00:00Z"),
					period_end: at("2026-05-01T00:00:00Z"),
					rounding: false,
				},
				{
					amount: -300_000,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: null,
					period_end: null,
					rounding: false,
				},
			],
			finalizedAt,
		);

		expect(plan.receivable).toBe(900_000);
		expect(plan.revenue + plan.deferred).toBe(900_000);
		expect(plan.slices.reduce((sum, slice) => sum + slice.amount, 0)).toBe(
			plan.deferred,
		);
	});

	it("posts nothing for an invoice with no net amount", () => {
		expect(
			planInvoiceRecognition(
				[
					{
						amount: 0,
						discount_amount: 0,
						currency: Currency.KES,
						period_start: null,
						period_end: null,
						rounding: false,
					},
				],
				finalizedAt,
			),
		).toEqual({
			receivable: 0,
			revenue: 0,
			deferred: 0,
			rounding: 0,
			slices: [],
		});
	});

	it("keeps a Rounding line out of revenue and the recognition slices", () => {
		const plan = planInvoiceRecognition(
			[
				{
					amount: 1_200,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: at("2026-01-01T00:00:00Z"),
					period_end: at("2026-04-01T00:00:00Z"),
					rounding: false,
				},
				{
					amount: 40,
					discount_amount: 0,
					currency: Currency.KES,
					period_start: at("2026-01-01T00:00:00Z"),
					period_end: at("2026-04-01T00:00:00Z"),
					rounding: true,
				},
			],
			finalizedAt,
		);

		expect(plan).toEqual({
			receivable: 1_240,
			revenue: 400,
			deferred: 800,
			rounding: 40,
			slices: [
				{
					at: at("2026-02-01T00:00:00Z"),
					amount: 400,
					currency: Currency.KES,
				},
				{
					at: at("2026-03-01T00:00:00Z"),
					amount: 400,
					currency: Currency.KES,
				},
			],
		});
	});
});

describe("accrual postings", () => {
	it("debits the receivable and credits revenue and deferred revenue", () => {
		const group = invoiceFinalizedPosting({
			currency: Currency.KES,
			receivable: 12_000_000,
			revenue: 1_000_000,
			deferred: 11_000_000,
			rounding: 0,
			sourceId: "inv",
		});

		expect(group.sourceType).toBe("invoice");
		expect(group.legs).toEqual([
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.DEBIT,
				amount: 12_000_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.CREDIT,
				amount: 1_000_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.DEFERRED_REVENUE,
				direction: LedgerDirection.CREDIT,
				amount: 11_000_000,
				currency: Currency.KES,
			},
		]);
	});

	it("credits rounding up and debits rounding down to ROUNDING_DIFFERENCES", () => {
		const up = invoiceFinalizedPosting({
			currency: Currency.KES,
			receivable: 1_040,
			revenue: 1_000,
			deferred: 0,
			rounding: 40,
			sourceId: "inv",
		});
		const down = invoiceFinalizedPosting({
			currency: Currency.KES,
			receivable: 960,
			revenue: 1_000,
			deferred: 0,
			rounding: -40,
			sourceId: "inv",
		});

		expect(up.legs).toContainEqual({
			account: LedgerAccount.ROUNDING_DIFFERENCES,
			direction: LedgerDirection.CREDIT,
			amount: 40,
			currency: Currency.KES,
		});
		expect(down.legs).toContainEqual({
			account: LedgerAccount.ROUNDING_DIFFERENCES,
			direction: LedgerDirection.DEBIT,
			amount: 40,
			currency: Currency.KES,
		});
	});

	it("refuses a finalized invoice whose parts do not add up", () => {
		expect(() =>
			invoiceFinalizedPosting({
				currency: Currency.KES,
				receivable: 100,
				revenue: 40,
				deferred: 40,
				rounding: 0,
				sourceId: "inv",
			}),
		).toThrow(LedgerGroupInvalidError);
	});

	it("credits the receivable for the part of a payment an invoice takes and refunds payable for the rest", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 1_500_000,
			applied: 1_000_000,
			tax: 100_000,
			sourceId: "pi",
		});

		expect(group.legs).toEqual([
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.DEBIT,
				amount: 1_500_000,
				currency: Currency.KES,
				provider: "DARAJA",
			},
			{
				account: LedgerAccount.CUSTOMER_RECEIVABLE,
				direction: LedgerDirection.CREDIT,
				amount: 900_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.REFUNDS_PAYABLE,
				direction: LedgerDirection.CREDIT,
				amount: 500_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.VAT_PAYABLE,
				direction: LedgerDirection.CREDIT,
				amount: 100_000,
				currency: Currency.KES,
			},
		]);
	});

	it("credits revenue for a payment with no invoice", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 1_000,
			sourceId: "pi",
		});

		expect(group.legs.map((leg) => leg.account)).toEqual([
			LedgerAccount.PROVIDER_CLEARING,
			LedgerAccount.REVENUE,
		]);
	});

	it("refuses an applied amount above the payment", () => {
		expect(() =>
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 100,
				applied: 200,
				sourceId: "pi",
			}),
		).toThrow(LedgerGroupInvalidError);
	});

	it("debits refunds payable for the unapplied part of a refund", () => {
		const group = refundSettledPosting({
			...KES_DARAJA,
			amount: 1_500_000,
			fromUnapplied: 500_000,
			tax: 100_000,
			sourceId: "ref",
		});

		expect(group.legs).toEqual([
			{
				account: LedgerAccount.REFUNDS_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount: 500_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.REVENUE,
				direction: LedgerDirection.DEBIT,
				amount: 900_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.VAT_PAYABLE,
				direction: LedgerDirection.DEBIT,
				amount: 100_000,
				currency: Currency.KES,
			},
			{
				account: LedgerAccount.PROVIDER_CLEARING,
				direction: LedgerDirection.CREDIT,
				amount: 1_500_000,
				currency: Currency.KES,
				provider: "DARAJA",
			},
		]);
	});

	it("refuses an unapplied part above the refund", () => {
		expect(() =>
			refundSettledPosting({
				...KES_DARAJA,
				amount: 100,
				fromUnapplied: 200,
				sourceId: "ref",
			}),
		).toThrow(LedgerGroupInvalidError);
	});
});
