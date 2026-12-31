import { Currency, LedgerAccount, LedgerDirection } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { ModelMap } from "@/core/db/hooks/model-map";
import { conservation } from "@/core/invariants";
import {
	LedgerGroupInvalidError,
	LedgerGroupUnbalancedError,
} from "@/core/ledger/ledger-error";
import { type LedgerLeg, postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	creditsGrantedPosting,
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import type { DBAdapter } from "@/core/types/db/adapter";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";

type RecordedLedgerRow = ModelMap["ledger_entries"]["insert"] & { id: string };

const createRecordingAdapter = () => {
	const rows: RecordedLedgerRow[] = [];
	const adapter = partialFake<DBAdapter>({
		create: async ({ data }) => {
			// SAFETY: postLedgerGroup only inserts ledger_entries rows through this recording adapter.
			const entry = data as ModelMap["ledger_entries"]["insert"];
			const row: RecordedLedgerRow = { id: `ledg_${rows.length}`, ...entry };
			rows.push(row);
			return row;
		},
	});
	return { adapter, rows };
};

const balancedLegs: LedgerLeg[] = [
	{
		account: LedgerAccount.PROVIDER_CLEARING,
		direction: LedgerDirection.DEBIT,
		amount: 1500,
		currency: Currency.KES,
		provider: "DARAJA",
	},
	{
		account: LedgerAccount.REVENUE,
		direction: LedgerDirection.CREDIT,
		amount: 1500,
		currency: Currency.KES,
	},
];

describe("postLedgerGroup validation", () => {
	it("reconciles one-unit differences beyond safe totals exactly", () => {
		const ledgerLegs = [
			Number.MAX_SAFE_INTEGER,
			1,
			Number.MAX_SAFE_INTEGER,
			2,
		].map((amount, index) => ({
			...balancedLegs[index < 2 ? 0 : 1]!,
			amount,
			entryGroupId: "group",
			sourceId: "source",
			sourceType: "test",
		}));
		expect(conservation.check({ ledgerLegs })).toMatchObject([
			{
				evidence: {
					debitTotal: "9007199254740992",
					creditTotal: "9007199254740993",
				},
			},
		]);
	});

	it.each([
		[Number.MAX_SAFE_INTEGER + 1, 0, 0],
		[Number.MAX_SAFE_INTEGER, 1, 1],
		[Number.MAX_SAFE_INTEGER, 1, 2],
	])(
		"rejects unsafe legs or totals before writing (%s + %s vs additional %s)",
		async (amount, debit, credit) => {
			const { adapter, rows } = createRecordingAdapter();
			const legs = balancedLegs.map((leg) => ({ ...leg, amount }));
			if (debit)
				legs.push(
					...balancedLegs.map((leg) => ({
						...leg,
						amount: leg.direction === LedgerDirection.DEBIT ? debit : credit,
					})),
				);
			await expect(
				postLedgerGroup(adapter, {
					sourceType: "test",
					sourceId: "unsafe",
					legs,
				}),
			).rejects.toBeInstanceOf(LedgerGroupInvalidError);
			expect(rows).toHaveLength(0);
		},
	);

	it("throws LedgerGroupUnbalancedError when debits != credits", async () => {
		const { adapter, rows } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 1000,
						currency: Currency.KES,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupUnbalancedError);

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
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
						currency: Currency.KES,
						provider: "DARAJA",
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
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 0,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 0,
						currency: Currency.KES,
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
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 15.5,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 15.5,
						currency: Currency.KES,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});

	it("refuses a balanced group in an unknown currency before writing any legs", async () => {
		const { adapter, rows } = createRecordingAdapter();
		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				// @ts-expect-error An untyped caller can send an unknown currency.
				legs: balancedLegs.map((leg) => ({ ...leg, currency: "ZZZ" })),
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
		expect(rows).toHaveLength(0);
	});

	it("throws LedgerGroupInvalidError for mixed currencies", async () => {
		const { adapter } = createRecordingAdapter();

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					{
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
						currency: Currency.KES,
						provider: "DARAJA",
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 1500,
						// SAFETY: intentionally supply a second currency to test mixed-currency rejection.
						currency: "USD" as Currency,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
	});

	it("refuses at compile time a leg without a currency or a provider leg without a provider", async () => {
		const { adapter, rows } = createRecordingAdapter();
		const revenue = {
			account: LedgerAccount.REVENUE,
			direction: LedgerDirection.CREDIT,
			amount: 1500,
			currency: Currency.KES,
		} as const;

		await expect(
			postLedgerGroup(adapter, {
				sourceType: "payment_intent",
				sourceId: "pi_1",
				legs: [
					// @ts-expect-error every leg names its currency
					{
						account: LedgerAccount.CUSTOMER_RECEIVABLE,
						direction: LedgerDirection.DEBIT,
						amount: 1500,
					},
					revenue,
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);

		const providerLeg = {
			account: LedgerAccount.PROVIDER_CLEARING,
			direction: LedgerDirection.DEBIT,
			amount: 1500,
			currency: Currency.KES,
		} as const;
		// @ts-expect-error a provider account leg names its provider
		const unnamed: LedgerLeg = providerLeg;
		expect(unnamed.account).toBe(LedgerAccount.PROVIDER_CLEARING);
		expect(rows).toHaveLength(0);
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
		expect(debit?.account).toBe(LedgerAccount.PROVIDER_CLEARING);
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

	it("paymentCapturedPosting is balanced: DEBIT PROVIDER_CLEARING / CREDIT REVENUE", () => {
		const group = paymentCapturedPosting({
			...KES_MPESA,
			amount: 2000,
			sourceId: "pi_1",
			transactionId: "txn_1",
		});
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.PROVIDER_CLEARING);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
		expect(group.transactionId).toBe("txn_1");
	});

	it("refundSettledPosting is balanced: DEBIT REVENUE / CREDIT PROVIDER_CLEARING", () => {
		const group = refundSettledPosting({
			...KES_DARAJA,
			amount: 2000,
			sourceId: "re_1",
		});
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.PROVIDER_CLEARING);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
	});

	it("creditsGrantedPosting is balanced: DEBIT REVENUE / CREDIT CUSTOMER_BALANCE", () => {
		const group = creditsGrantedPosting({
			currency: Currency.KES,
			amount: 500,
			sourceId: "cg_1",
		});
		const { debit, credit } = sumByDirection(group);
		expect(debit).toBe(credit);
		expect(group.legs[0]!.account).toBe(LedgerAccount.REVENUE);
		expect(group.legs[0]!.direction).toBe(LedgerDirection.DEBIT);
		expect(group.legs[1]!.account).toBe(LedgerAccount.CUSTOMER_BALANCE);
		expect(group.legs[1]!.direction).toBe(LedgerDirection.CREDIT);
	});

	it("builders feed postLedgerGroup without a balance error", async () => {
		const { adapter, rows } = createRecordingAdapter();
		await postLedgerGroup(
			adapter,
			paymentCapturedPosting({ ...KES_MPESA, amount: 2000, sourceId: "pi_1" }),
		);
		expect(rows).toHaveLength(2);
	});
});
