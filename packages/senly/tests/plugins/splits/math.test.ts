import { ApiError } from "@senly/errors";
import { DEFAULT_CURRENCY } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { SenlyPluginError } from "@/core/plugins";
import {
	calculateRefundOffsets,
	calculateSplitAllocations,
	computeSplitBalance,
	planSplitPayoutAmount,
	prorateLineBase,
	validateRuleShares,
} from "@/core/plugins/splits/math";

const expectPluginErrorCode = (fn: () => void, code: string) => {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(SenlyPluginError);
	if (caught instanceof SenlyPluginError) {
		expect(caught.code).toBe(code);
	}
};

describe("splits math", () => {
	describe("validateRuleShares", () => {
		it("accepts valid basis-point, fixed, and mixed shares", () => {
			expect(() =>
				validateRuleShares([
					{ recipientId: "rcpt_1", basisPoints: 5000 },
					{ recipientId: "rcpt_2", basisPoints: 5000 },
				]),
			).not.toThrow();

			expect(() =>
				validateRuleShares([
					{ recipientId: "rcpt_1", fixedAmount: 500 },
					{ recipientId: "rcpt_2", basisPoints: 3000 },
				]),
			).not.toThrow();
		});

		it("rejects empty shares, duplicate recipients, and invalid numbers", () => {
			expect(() => validateRuleShares([])).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "  ", basisPoints: 1000 }]),
			).toThrow();
			expect(() =>
				validateRuleShares([
					{ recipientId: "rcpt_1", basisPoints: 5000 },
					{ recipientId: "rcpt_1", fixedAmount: 100 },
				]),
			).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "rcpt_1", basisPoints: 0 }]),
			).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "rcpt_1", basisPoints: 12.5 }]),
			).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "rcpt_1", fixedAmount: 0 }]),
			).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "rcpt_1", fixedAmount: -50 }]),
			).toThrow();
			expect(() =>
				validateRuleShares([{ recipientId: "rcpt_1", fixedAmount: 10.5 }]),
			).toThrow();
		});

		it("rejects basisPoints exceeding 10000 with SPLIT_SHARES_EXCEED_TOTAL", () => {
			expectPluginErrorCode(
				() =>
					validateRuleShares([{ recipientId: "rcpt_1", basisPoints: 10001 }]),
				"SPLIT_SHARES_EXCEED_TOTAL",
			);
			expectPluginErrorCode(
				() =>
					validateRuleShares([
						{ recipientId: "rcpt_1", basisPoints: 6000 },
						{ recipientId: "rcpt_2", basisPoints: 4001 },
					]),
				"SPLIT_SHARES_EXCEED_TOTAL",
			);
		});
	});

	describe("calculateSplitAllocations", () => {
		it("leaves unallocated remainder with platform when basis-point sum < 10000", () => {
			const allocations = calculateSplitAllocations(100, [
				{ recipientId: "rcpt_1", basisPoints: 3333 },
				{ recipientId: "rcpt_2", basisPoints: 3333 },
			]);

			expect(allocations).toEqual([
				{ recipientId: "rcpt_1", amount: 33 },
				{ recipientId: "rcpt_2", amount: 33 },
			]);
		});

		it("allocates 100% via largest-remainder rounding when basis-point sum === 10000", () => {
			expect(
				calculateSplitAllocations(100, [
					{ recipientId: "rcpt_1", basisPoints: 3333 },
					{ recipientId: "rcpt_2", basisPoints: 3333 },
					{ recipientId: "rcpt_3", basisPoints: 3334 },
				]),
			).toEqual([
				{ recipientId: "rcpt_1", amount: 33 },
				{ recipientId: "rcpt_2", amount: 33 },
				{ recipientId: "rcpt_3", amount: 34 },
			]);

			expect(
				calculateSplitAllocations(1, [
					{ recipientId: "rcpt_1", basisPoints: 5000 },
					{ recipientId: "rcpt_2", basisPoints: 5000 },
				]),
			).toEqual([
				{ recipientId: "rcpt_1", amount: 1 },
				{ recipientId: "rcpt_2", amount: 0 },
			]);
		});

		it("allocates fixed shares first and applies basis points to remaining amount", () => {
			const allocations = calculateSplitAllocations(10_000, [
				{ recipientId: "rcpt_fixed", fixedAmount: 2000 },
				{ recipientId: "rcpt_bp_1", basisPoints: 5000 },
				{ recipientId: "rcpt_bp_2", basisPoints: 5000 },
			]);

			expect(allocations).toEqual([
				{ recipientId: "rcpt_fixed", amount: 2000 },
				{ recipientId: "rcpt_bp_1", amount: 4000 },
				{ recipientId: "rcpt_bp_2", amount: 4000 },
			]);
		});

		it("scales fixed shares proportionally on overflow and gives 0 to basis-point shares", () => {
			expect(
				calculateSplitAllocations(1000, [
					{ recipientId: "rcpt_1", fixedAmount: 800 },
					{ recipientId: "rcpt_bp", basisPoints: 10_000 },
					{ recipientId: "rcpt_2", fixedAmount: 400 },
				]),
			).toEqual([
				{ recipientId: "rcpt_1", amount: 667 },
				{ recipientId: "rcpt_bp", amount: 0 },
				{ recipientId: "rcpt_2", amount: 333 },
			]);

			expect(
				calculateSplitAllocations(100, [
					{ recipientId: "rcpt_1", fixedAmount: 100 },
					{ recipientId: "rcpt_2", fixedAmount: 100 },
					{ recipientId: "rcpt_3", fixedAmount: 100 },
				]),
			).toEqual([
				{ recipientId: "rcpt_1", amount: 34 },
				{ recipientId: "rcpt_2", amount: 33 },
				{ recipientId: "rcpt_3", amount: 33 },
			]);
		});

		it("allocates 0 to all shares when baseAmount is 0", () => {
			expect(
				calculateSplitAllocations(0, [
					{ recipientId: "rcpt_1", fixedAmount: 500 },
					{ recipientId: "rcpt_2", basisPoints: 10_000 },
				]),
			).toEqual([
				{ recipientId: "rcpt_1", amount: 0 },
				{ recipientId: "rcpt_2", amount: 0 },
			]);
		});
	});

	describe("prorateLineBase", () => {
		it("returns exact lineBase on full payment and floors partial payments", () => {
			expect(prorateLineBase(3333, 10_000, 10_000)).toBe(3333);
			expect(prorateLineBase(3333, 5000, 10_000)).toBe(1666);
			expect(prorateLineBase(3333, 0, 10_000)).toBe(0);
			expect(prorateLineBase(0, 5000, 10_000)).toBe(0);
			expect(prorateLineBase(3333, 5000, 0)).toBe(0);
		});
	});

	describe("planSplitPayoutAmount", () => {
		it("floors netAmount to whole shillings in automatic mode and returns null below minimum", () => {
			expect(
				planSplitPayoutAmount({
					available: 5590,
					feeAmount: 500,
					minimumPayout: 1000,
				}),
			).toEqual({
				grossAmount: 5500,
				feeAmount: 500,
				netAmount: 5000,
			});

			expect(
				planSplitPayoutAmount({
					available: 1490,
					feeAmount: 500,
					minimumPayout: 1000,
				}),
			).toBeNull();

			expect(
				planSplitPayoutAmount({
					available: -200,
					feeAmount: 0,
					minimumPayout: 1000,
				}),
			).toBeNull();
		});

		it("validates explicit amount against available balance, minimum payout, and step", () => {
			expect(
				planSplitPayoutAmount({
					available: 5000,
					feeAmount: 500,
					minimumPayout: 1000,
					explicitAmount: 3500,
				}),
			).toEqual({
				grossAmount: 3500,
				feeAmount: 500,
				netAmount: 3000,
			});

			expectPluginErrorCode(() => {
				planSplitPayoutAmount({
					available: 3000,
					feeAmount: 500,
					minimumPayout: 1000,
					explicitAmount: 3500,
				});
			}, "SPLIT_INSUFFICIENT_AVAILABLE_BALANCE");

			expectPluginErrorCode(() => {
				planSplitPayoutAmount({
					available: 5000,
					feeAmount: 500,
					minimumPayout: 1000,
					explicitAmount: 1400,
				});
			}, "SPLIT_BELOW_MINIMUM_PAYOUT");

			let caught: unknown;
			try {
				planSplitPayoutAmount({
					available: 5000,
					feeAmount: 500,
					minimumPayout: 1000,
					explicitAmount: 2550,
				});
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ApiError);
			expect(caught).toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});
		});
	});

	describe("computeSplitBalance", () => {
		const now = new Date("2026-12-10T12:00:00.000Z");

		it("separates pending, available, reserved, and paidTotal without double-deducting fees", () => {
			const balance = computeSplitBalance({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				now,
				entries: [
					{
						id: "le_imm",
						kind: "allocation_credit",
						amount: 5000,
						paymentIntentId: "pi_1",
						availableAt: null,
					},
					{
						id: "le_elapsed",
						kind: "allocation_credit",
						amount: 2000,
						paymentIntentId: "pi_2",
						availableAt: "2026-12-10T11:00:00.000Z",
					},
					{
						id: "le_manual_rel",
						kind: "allocation_credit",
						amount: 3000,
						paymentIntentId: "pi_3",
						availableAt: "2026-12-11T12:00:00.000Z",
					},
					{
						id: "le_manual_rel_marker",
						kind: "allocation_released",
						amount: 0,
						paymentIntentId: "pi_3",
						availableAt: null,
						idempotencyKey: "release:le_manual_rel",
					},
					{
						id: "le_manual_prefund",
						kind: "pending_refund_debit",
						amount: -500,
						paymentIntentId: "pi_3",
						availableAt: null,
					},
					{
						id: "le_pending",
						kind: "allocation_credit",
						amount: 4000,
						paymentIntentId: "pi_4",
						availableAt: "2026-12-11T12:00:00.000Z",
					},
					{
						id: "le_pending_refund",
						kind: "pending_refund_debit",
						amount: -1200,
						paymentIntentId: "pi_4",
						availableAt: null,
					},
					{
						id: "le_refund",
						kind: "refund_debit",
						amount: -1000,
						paymentIntentId: "pi_1",
						availableAt: null,
					},
					{
						id: "le_po_1_res",
						kind: "payout_reserved",
						amount: -2500,
						paymentIntentId: null,
						availableAt: null,
					},
					{
						id: "le_po_1_settle",
						kind: "payout_settled",
						amount: 0,
						paymentIntentId: null,
						availableAt: null,
					},
					{
						id: "le_po_2_res",
						kind: "payout_reserved",
						amount: -1500,
						paymentIntentId: null,
						availableAt: null,
					},
					{
						id: "le_po_2_rel",
						kind: "payout_released",
						amount: 1500,
						paymentIntentId: null,
						availableAt: null,
					},
					{
						id: "le_po_3_res",
						kind: "payout_reserved",
						amount: -1200,
						paymentIntentId: null,
						availableAt: null,
					},
				],
				payouts: [
					{ status: "succeeded", grossAmount: 2500, netAmount: 2000 },
					{ status: "failed", grossAmount: 1500, netAmount: 1000 },
					{ status: "processing", grossAmount: 1200, netAmount: 1000 },
					{ status: "pending", grossAmount: 800, netAmount: 600 },
				],
			});

			expect(balance).toEqual({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				pending: 2800,
				available: 4800,
				reserved: 2000,
				paidTotal: 2000,
			});
		});

		it("floors pending at 0 and allows negative available", () => {
			const balance = computeSplitBalance({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				now,
				entries: [
					{
						id: "le_pending",
						kind: "allocation_credit",
						amount: 1000,
						paymentIntentId: "pi_1",
						availableAt: "2026-12-11T12:00:00.000Z",
					},
					{
						id: "le_pending_refund",
						kind: "pending_refund_debit",
						amount: -1500,
						paymentIntentId: "pi_1",
						availableAt: null,
					},
					{
						id: "le_refund",
						kind: "refund_debit",
						amount: -800,
						paymentIntentId: "pi_0",
						availableAt: null,
					},
				],
				payouts: [],
			});

			expect(balance).toEqual({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				pending: 0,
				available: -800,
				reserved: 0,
				paidTotal: 0,
			});
		});

		it("spills excess pending_refund_debit onto partially released allocations of the same payment intent", () => {
			const balance = computeSplitBalance({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				now,
				entries: [
					{
						id: "le_rel",
						kind: "allocation_credit",
						amount: 1000,
						paymentIntentId: "pi_multi",
						availableAt: "2026-12-10T10:00:00.000Z",
					},
					{
						id: "le_pend",
						kind: "allocation_credit",
						amount: 1000,
						paymentIntentId: "pi_multi",
						availableAt: "2026-12-11T12:00:00.000Z",
					},
					{
						id: "le_prefund",
						kind: "pending_refund_debit",
						amount: -1500,
						paymentIntentId: "pi_multi",
						availableAt: null,
					},
				],
				payouts: [],
			});

			expect(balance).toEqual({
				recipientId: "rcpt_1",
				currency: DEFAULT_CURRENCY,
				pending: 0,
				available: 500,
				reserved: 0,
				paidTotal: 0,
			});
		});

		it("rejects invalid NaN timestamps on input.now and entry.availableAt with 400 VALIDATION_ERROR", () => {
			expect(() =>
				computeSplitBalance({
					recipientId: "rcpt_1",
					currency: DEFAULT_CURRENCY,
					now: new Date("not-a-date"),
					entries: [],
					payouts: [],
				}),
			).toThrow(ApiError);

			let caughtEntryError: unknown;
			try {
				computeSplitBalance({
					recipientId: "rcpt_1",
					currency: DEFAULT_CURRENCY,
					now,
					entries: [
						{
							id: "le_bad_ts",
							kind: "allocation_credit",
							amount: 1000,
							paymentIntentId: "pi_bad",
							availableAt: "not-a-timestamp",
						},
					],
					payouts: [],
				});
			} catch (error) {
				caughtEntryError = error;
			}
			expect(caughtEntryError).toBeInstanceOf(ApiError);
			expect(caughtEntryError).toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});
		});
	});

	describe("calculateRefundOffsets", () => {
		it("consumes pendingCredit first and leaves available untouched when covered", () => {
			const offsets = calculateRefundOffsets({
				originalPaymentAmount: 10_000,
				refundAmount: 5000,
				recipients: [
					{
						recipientId: "rcpt_1",
						originalCredit: 6000,
						alreadyRefunded: 0,
						pendingCredit: 6000,
						availableBalance: 0,
						refundPolicy: "carry_negative",
					},
				],
			});

			expect(offsets).toEqual([
				{
					recipientId: "rcpt_1",
					pendingOffset: 3000,
					availableOffset: 0,
					resultingAvailable: 0,
				},
			]);
		});

		it("applies carry_negative and unpaid_only policies to remaining offset", () => {
			const offsets = calculateRefundOffsets({
				originalPaymentAmount: 10_000,
				refundAmount: 10_000,
				recipients: [
					{
						recipientId: "rcpt_carry",
						originalCredit: 5000,
						alreadyRefunded: 0,
						pendingCredit: 1000,
						availableBalance: 1500,
						refundPolicy: "carry_negative",
					},
					{
						recipientId: "rcpt_unpaid",
						originalCredit: 5000,
						alreadyRefunded: 0,
						pendingCredit: 1000,
						availableBalance: 1500,
						refundPolicy: "unpaid_only",
					},
					{
						recipientId: "rcpt_already_neg",
						originalCredit: 2000,
						alreadyRefunded: 0,
						pendingCredit: 0,
						availableBalance: -500,
						refundPolicy: "unpaid_only",
					},
				],
			});

			expect(offsets).toEqual([
				{
					recipientId: "rcpt_carry",
					pendingOffset: 1000,
					availableOffset: 4000,
					resultingAvailable: -2500,
				},
				{
					recipientId: "rcpt_unpaid",
					pendingOffset: 1000,
					availableOffset: 1500,
					resultingAvailable: 0,
				},
				{
					recipientId: "rcpt_already_neg",
					pendingOffset: 0,
					availableOffset: 0,
					resultingAvailable: -500,
				},
			]);
		});

		it("caps multiple partial refunds at originalCredit - alreadyRefunded", () => {
			const offsets = calculateRefundOffsets({
				originalPaymentAmount: 10_000,
				refundAmount: 5000,
				recipients: [
					{
						recipientId: "rcpt_1",
						originalCredit: 4000,
						alreadyRefunded: 3500,
						pendingCredit: 0,
						availableBalance: 2000,
						refundPolicy: "carry_negative",
					},
				],
			});

			expect(offsets).toEqual([
				{
					recipientId: "rcpt_1",
					pendingOffset: 0,
					availableOffset: 500,
					resultingAvailable: 1500,
				},
			]);
		});
	});
});
