import { Currency, LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	LedgerGroupInvalidError,
	LedgerGroupUnbalancedError,
} from "@/core/ledger/ledger-error";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	creditsGrantedPosting,
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import type { DBAdapter } from "@/core/types/db/adapter";

// A minimal adapter that records every `create` call and echoes the row back.
// `postLedgerGroup` resolves the current adapter via AsyncLocalStorage and,
// outside a transaction, falls back to the one passed in — so this fake sees
// exactly the rows the writer would insert.
const createRecordingAdapter = () => {
	const rows: Array<Record<string, unknown>> = [];
	const adapter = {
		create: async ({
			data,
		}: {
			model: string;
			data: Record<string, unknown>;
		}) => {
			const row = { id: `ledg_${rows.length}`, ...data };
			rows.push(row);
			return row;
		},
	} as unknown as DBAdapter;
	return { adapter, rows };
};

const balancedLegs = [
	{
		account: LedgerAccount.MPESA_CLEARING,
		direction: LedgerDirection.DEBIT,
		amount: 1500,
	},
	{
		account: LedgerAccount.REVENUE,
		direction: LedgerDirection.CREDIT,
		amount: 1500,
	},
];

describe("postLedgerGroup validation", () => {
	it("throws LedgerGroupUnbalancedError when debits != credits", async () => {
		const { adapter, rows } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.MPESA_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 1000,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupUnbalancedError);

		// Nothing written when validation fails.
		expect(rows).toHaveLength(0);
	});

	it("throws LedgerGroupInvalidError for a single-leg group", async () => {
		const { adapter } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.MPESA_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});

	it("throws LedgerGroupInvalidError for a non-positive amount", async () => {
		const { adapter } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.MPESA_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 0,
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 0,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});

	it("throws LedgerGroupInvalidError for a non-integer amount", async () => {
		const { adapter } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.MPESA_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 15.5,
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 15.5,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});

	it("throws LedgerGroupInvalidError for mixed currencies", async () => {
		const { adapter } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.MPESA_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
						currency: Currency.KES,
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 1500,
						currency: "USD" as Currency,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});
});

describe("postLedgerGroup writing", () => {
	it("writes one row per leg sharing a generated entry_group_id", async () => {
		const { adapter, rows } = createRecordingAdapter();

		const result = await postLedgerGroup(adapter, {
			sourceType: "payment_intent",
			sourceId: "pi_1",
			transactionId: "txn_1",
			description: "captured",
			legs: balancedLegs,
		});

		expect(result).toHaveLength(2);
		expect(rows).toHaveLength(2);

		const groupIds = new Set(rows.map((r) => r.entry_group_id));
		expect(groupIds.size).toBe(1);
		expect([...groupIds][0]).toBeTruthy();

		const debit = rows.find((r) => r.direction === LedgerDirection.DEBIT);
		const credit = rows.find((r) => r.direction === LedgerDirection.CREDIT);
		expect(debit?.account).toBe(LedgerAccount.MPESA_CLEARING);
		expect(debit?.amount).toBe(1500);
		expect(credit?.account).toBe(LedgerAccount.REVENUE);
		expect(credit?.amount).toBe(1500);

		for (const row of rows) {
			expect(row.source_type).toBe("payment_intent");
			expect(row.source_id).toBe("pi_1");
			expect(row.transaction_id).toBe("txn_1");
			expect(row.currency).toBe(Currency.KES);
		}
	});

	it("honors a caller-supplied entry_group_id", async () => {
		const { adapter, rows } = createRecordingAdapter();

		await postLedgerGroup(adapter, {
			entryGroupId: "grp_fixed",
			sourceType: "payment_intent",
			sourceId: "pi_1",
			legs: balancedLegs,
		});

		expect(rows.every((r) => r.entry_group_id === "grp_fixed")).toBe(true);
	});
});

describe("posting builders", () => {
	const sumByDirection = (group: {
		legs: Array<{ direction: LedgerDirection; amount: number }>;
	}) => {
		let debit = 0;
		let credit = 0;
		for (const leg of group.legs) {
			if (leg.direction === LedgerDirection.DEBIT) debit += leg.amount;
			else credit += leg.amount;
		}
		return { debit, credit };
	};

	it("paymentCapturedPosting is balanced: DEBIT MPESA_CLEARING / CREDIT REVENUE", () => {
		const group = paymentCapturedPosting({
			amount: 2000,
			sourceId: "pi_1",
			transactionId: "txn_1",
		});
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.MPESA_CLEARING);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
		expect(group.transactionId).toBe("txn_1");
	});

	it("refundSettledPosting is balanced: DEBIT REVENUE / CREDIT MPESA_CLEARING", () => {
		const group = refundSettledPosting({ amount: 2000, sourceId: "re_1" });
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.MPESA_CLEARING);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
	});

	it("creditsGrantedPosting is balanced: DEBIT REVENUE / CREDIT CREDITS_LIABILITY", () => {
		const group = creditsGrantedPosting({ amount: 500, sourceId: "cg_1" });
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.CREDITS_LIABILITY);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
	});

	it("builders feed postLedgerGroup without a balance error", async () => {
		const { adapter, rows } = createRecordingAdapter();
		await postLedgerGroup(
			adapter,
			paymentCapturedPosting({ amount: 2000, sourceId: "pi_1" }),
		);
		expect(rows).toHaveLength(2);
	});
});
