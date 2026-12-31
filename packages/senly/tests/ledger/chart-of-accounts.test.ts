import {
	Currency,
	LedgerAccount,
	LedgerDirection,
	parseCurrency,
} from "@senly/shared";
import { describe, expect, it } from "vitest";

import { checkInvariants, perCurrencyConservation } from "@/core/invariants";
import {
	CHART_OF_ACCOUNTS,
	isChartAccount,
	type LedgerAccountType,
} from "@/core/ledger/chart-of-accounts";
import { LedgerGroupInvalidError } from "@/core/ledger/ledger-error";
import {
	type LedgerGroup,
	type LedgerLeg,
	postLedgerGroup,
} from "@/core/ledger/ledger-writer";
import * as postings from "@/core/ledger/postings";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { postSettledPayout } from "@/core/payouts/payout-ledger";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbRevenueRecognitionSliceInsert } from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";

const FIXTURE_CURRENCIES = [Currency.KES, Currency.USD] as const;
type FixtureCurrency = (typeof FIXTURE_CURRENCIES)[number];

const NETWORK_BY_CURRENCY: Record<FixtureCurrency, postings.LedgerNetwork> = {
	[Currency.KES]: { provider: "DARAJA", name: "M-PESA" },
	[Currency.USD]: { provider: "STABLECOIN", name: "USDC" },
};

interface RecordedLedgerRow {
	id: string;
	entry_group_id: string;
	account: string;
	direction: string;
	amount: number;
	currency: string;
	source_type: string;
	source_id: string;
	provider: string | null;
}

const assertBalancedChartGroup = (
	group: {
		sourceType: string;
		sourceId: string;
		legs: ReadonlyArray<{
			account: string;
			direction: LedgerDirection;
			amount: number;
			currency: Currency;
			provider?: string | null;
		}>;
	},
	expectedCurrency: Currency,
	entryGroupId = "grp_test",
): void => {
	expect(group.legs.length).toBeGreaterThanOrEqual(2);
	const currencies = new Set<string>();
	let debitTotal = 0;
	let creditTotal = 0;
	for (const leg of group.legs) {
		expect(
			isChartAccount(leg.account),
			`leg account ${leg.account} must exist in CHART_OF_ACCOUNTS`,
		).toBe(true);
		expect(Number.isInteger(leg.amount) && leg.amount > 0).toBe(true);
		currencies.add(leg.currency);
		if (leg.direction === LedgerDirection.DEBIT) debitTotal += leg.amount;
		else creditTotal += leg.amount;
	}
	expect([...currencies]).toEqual([expectedCurrency]);
	expect(debitTotal).toBe(creditTotal);
	expect(
		checkInvariants(
			{
				ledgerLegs: group.legs.map((leg) => ({
					entryGroupId,
					account: leg.account,
					direction: leg.direction,
					amount: leg.amount,
					currency: leg.currency,
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					provider: leg.provider ?? null,
				})),
			},
			[perCurrencyConservation],
		),
	).toEqual([]);
};

const createRecordingAdapter = () => {
	const rows: RecordedLedgerRow[] = [];
	const adapter = partialFake<DBAdapter>({
		create: async <T extends Record<string, unknown>>({
			data,
		}: {
			model: string;
			data: T;
		}) => {
			const row: RecordedLedgerRow = {
				id: `ledg_${rows.length}`,
				entry_group_id: String(data.entry_group_id),
				account: String(data.account),
				direction: String(data.direction),
				amount: Number(data.amount),
				currency: String(data.currency),
				source_type: String(data.source_type),
				source_id: String(data.source_id),
				provider: data.provider == null ? null : String(data.provider),
			};
			rows.push(row);
			// SAFETY: recording adapter returns the written row matching the caller's T shape.
			return { ...data, id: row.id } as T;
		},
		sumBy: async () => [],
		findMany: async () => [],
		findOne: async () => null,
	});
	return { adapter, rows };
};

const groupsFromRows = (rows: readonly RecordedLedgerRow[]) => {
	const byGroup = new Map<string, RecordedLedgerRow[]>();
	for (const row of rows) {
		const bucket = byGroup.get(row.entry_group_id);
		if (bucket) bucket.push(row);
		else byGroup.set(row.entry_group_id, [row]);
	}
	return [...byGroup.entries()].map(([entryGroupId, groupRows]) => ({
		entryGroupId,
		sourceType: groupRows[0]!.source_type,
		sourceId: groupRows[0]!.source_id,
		legs: groupRows.map((row) => ({
			account: row.account,
			direction:
				row.direction === LedgerDirection.DEBIT
					? LedgerDirection.DEBIT
					: LedgerDirection.CREDIT,
			amount: row.amount,
			currency: parseCurrency(row.currency),
			provider: row.provider,
		})),
	}));
};

describe("CHART_OF_ACCOUNTS", () => {
	it("assigns a type and normalSide to every LedgerAccount value", () => {
		const accountValues = Object.values(LedgerAccount);
		const chartKeys = Object.keys(CHART_OF_ACCOUNTS);
		for (const account of accountValues) {
			expect(
				Object.hasOwn(CHART_OF_ACCOUNTS, account),
				`LedgerAccount.${account} must have an entry in CHART_OF_ACCOUNTS`,
			).toBe(true);
			const entry = CHART_OF_ACCOUNTS[account];
			const expectedSide: Record<LedgerAccountType, LedgerDirection> = {
				ASSET: LedgerDirection.DEBIT,
				EXPENSE: LedgerDirection.DEBIT,
				LIABILITY: LedgerDirection.CREDIT,
				REVENUE: LedgerDirection.CREDIT,
			};
			expect(entry.normalSide).toBe(expectedSide[entry.type]);
		}
		expect(chartKeys.sort()).toEqual([...accountValues].sort());
	});

	it("classifies core provider, receivable, fee and liability accounts", () => {
		expect(CHART_OF_ACCOUNTS[LedgerAccount.PROVIDER_CLEARING]).toEqual({
			type: "ASSET",
			normalSide: LedgerDirection.DEBIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.PROVIDER_PAYOUT_FLOAT]).toEqual({
			type: "ASSET",
			normalSide: LedgerDirection.DEBIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.CUSTOMER_RECEIVABLE]).toEqual({
			type: "ASSET",
			normalSide: LedgerDirection.DEBIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.PROVIDER_FEES]).toEqual({
			type: "EXPENSE",
			normalSide: LedgerDirection.DEBIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.VAT_PAYABLE]).toEqual({
			type: "LIABILITY",
			normalSide: LedgerDirection.CREDIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.CUSTOMER_BALANCE]).toEqual({
			type: "LIABILITY",
			normalSide: LedgerDirection.CREDIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.CREDITS_LIABILITY]).toEqual({
			type: "LIABILITY",
			normalSide: LedgerDirection.CREDIT,
		});
		expect(CHART_OF_ACCOUNTS[LedgerAccount.PAYOUTS_PAYABLE]).toEqual({
			type: "LIABILITY",
			normalSide: LedgerDirection.CREDIT,
		});
	});

	it("rejects an account outside CHART_OF_ACCOUNTS in postLedgerGroup", async () => {
		const { adapter, rows } = createRecordingAdapter();
		const invalidLeg: LedgerLeg = partialFake<LedgerLeg>({
			// SAFETY: intentionally exercises runtime rejection of an unlisted account.
			account: "UNKNOWN_ACCOUNT" as Exclude<
				LedgerAccount,
				| LedgerAccount.PROVIDER_CLEARING
				| LedgerAccount.PROVIDER_PAYOUT_FLOAT
				| LedgerAccount.PROVIDER_FEES
			>,
			direction: LedgerDirection.DEBIT,
			amount: 1000,
			currency: Currency.KES,
		});
		await expect(
			postLedgerGroup(adapter, {
				sourceType: "manual",
				sourceId: "bad_1",
				legs: [
					invalidLeg,
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 1000,
						currency: Currency.KES,
					},
				],
			}),
		).rejects.toBeInstanceOf(LedgerGroupInvalidError);
		expect(rows).toHaveLength(0);
	});

	it("requires currency on DbRevenueRecognitionSliceInsert at compile time", () => {
		// @ts-expect-error currency is required on revenue_recognition_slices inserts
		const missingCurrency: DbRevenueRecognitionSliceInsert = {
			invoice_id: "00000000-0000-4000-8000-000000000001",
			recognize_at: new Date("2026-06-01T00:00:00Z"),
			amount: 1000,
		};
		expect(missingCurrency.amount).toBe(1000);
	});
});

interface PostingBuilderCase {
	readonly builderName: string;
	readonly variant: string;
	readonly build: (currency: FixtureCurrency) => LedgerGroup;
}

const POSTING_BUILDER_CASES: readonly PostingBuilderCase[] = [
	{
		builderName: "paymentCapturedPosting",
		variant: "direct capture with tax and excess",
		build: (currency) =>
			postings.paymentCapturedPosting({
				amount: 11_600,
				tax: 1_600,
				settlementExcess: 40,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "pi_direct",
				effectiveAt: new Date("2026-06-01T12:00:00Z"),
			}),
	},
	{
		builderName: "paymentCapturedPosting",
		variant: "applied to invoice with unapplied remainder",
		build: (currency) =>
			postings.paymentCapturedPosting({
				amount: 15_000,
				applied: 10_000,
				tax: 1_000,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "pi_invoice",
			}),
	},
	{
		builderName: "x402KeptPosting",
		variant: "default",
		build: (currency) =>
			postings.x402KeptPosting({
				amount: 2_500,
				currency,
				sourceId: "x402_kept",
			}),
	},
	{
		builderName: "refundSettledPosting",
		variant: "split across balance, unapplied, tax, net and excess",
		build: (currency) =>
			postings.refundSettledPosting({
				amount: 10_000,
				fromBalance: 2_000,
				fromUnapplied: 1_000,
				tax: 1_000,
				settlementExcess: 50,
				currency,
				provider: NETWORK_BY_CURRENCY[currency].provider,
				sourceId: "re_split",
			}),
	},
	{
		builderName: "balanceFundedPosting",
		variant: "with settlement excess",
		build: (currency) =>
			postings.balanceFundedPosting({
				amount: 5_000,
				settlementExcess: 25,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "pi_fund",
			}),
	},
	{
		builderName: "prorationCreditedPosting",
		variant: "positive tax",
		build: (currency) =>
			postings.prorationCreditedPosting({
				amount: 2_320,
				tax: 320,
				currency,
				sourceId: "cbt_pror_pos",
			}),
	},
	{
		builderName: "prorationCreditedPosting",
		variant: "negative tax",
		build: (currency) =>
			postings.prorationCreditedPosting({
				amount: 2_000,
				tax: -100,
				currency,
				sourceId: "cbt_pror_neg",
			}),
	},
	{
		builderName: "balanceAppliedPosting",
		variant: "with tax",
		build: (currency) =>
			postings.balanceAppliedPosting({
				amount: 5_800,
				tax: 800,
				currency,
				sourceId: "cbt_applied",
			}),
	},
	{
		builderName: "balanceReturnedPosting",
		variant: "with tax",
		build: (currency) =>
			postings.balanceReturnedPosting({
				amount: 5_800,
				tax: 800,
				currency,
				sourceId: "cbt_returned",
			}),
	},
	{
		builderName: "creditNoteCreditedPosting",
		variant: "with tax",
		build: (currency) =>
			postings.creditNoteCreditedPosting({
				amount: 3_480,
				tax: 480,
				currency,
				sourceId: "cbt_cn",
			}),
	},
	{
		builderName: "creditNoteVoidedPosting",
		variant: "with tax",
		build: (currency) =>
			postings.creditNoteVoidedPosting({
				amount: 3_480,
				tax: 480,
				currency,
				sourceId: "cbt_cn_void",
			}),
	},
	{
		builderName: "creditsGrantedPosting",
		variant: "default",
		build: (currency) =>
			postings.creditsGrantedPosting({
				amount: 4_000,
				currency,
				sourceId: "cbt_grant",
			}),
	},
	{
		builderName: "providerCreditedToBalancePosting",
		variant: "default",
		build: (currency) =>
			postings.providerCreditedToBalancePosting({
				amount: 4_000,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "cbt_provider",
			}),
	},
	{
		builderName: "creditsDebitedPosting",
		variant: "default",
		build: (currency) =>
			postings.creditsDebitedPosting({
				amount: 1_500,
				currency,
				sourceId: "cbt_debit",
			}),
	},
	{
		builderName: "refundReclaimedPosting",
		variant: "default",
		build: (currency) =>
			postings.refundReclaimedPosting({
				amount: 1_500,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "cbt_reclaim",
			}),
	},
	{
		builderName: "invoiceFinalizedPosting",
		variant: "revenue, deferred and positive rounding",
		build: (currency) =>
			postings.invoiceFinalizedPosting({
				receivable: 12_040,
				revenue: 1_000,
				deferred: 11_000,
				rounding: 40,
				currency,
				sourceId: "inv_pos",
			}),
	},
	{
		builderName: "invoiceFinalizedPosting",
		variant: "negative rounding",
		build: (currency) =>
			postings.invoiceFinalizedPosting({
				receivable: 9_960,
				revenue: 10_000,
				deferred: 0,
				rounding: -40,
				currency,
				sourceId: "inv_neg",
			}),
	},
	{
		builderName: "revenueRecognizedPosting",
		variant: "default",
		build: (currency) =>
			postings.revenueRecognizedPosting({
				amount: 1_000,
				currency,
				sourceId: "slice_1",
			}),
	},
	{
		builderName: "invoiceVoidedPosting",
		variant: "positive rounding",
		build: (currency) =>
			postings.invoiceVoidedPosting({
				amount: 5_040,
				rounding: 40,
				currency,
				sourceId: "inv_void_pos",
			}),
	},
	{
		builderName: "invoiceVoidedPosting",
		variant: "negative rounding",
		build: (currency) =>
			postings.invoiceVoidedPosting({
				amount: 4_960,
				rounding: -40,
				currency,
				sourceId: "inv_void_neg",
			}),
	},
	{
		builderName: "creditNoteReducedPosting",
		variant: "default",
		build: (currency) =>
			postings.creditNoteReducedPosting({
				amount: 2_500,
				currency,
				sourceId: "cn_red",
			}),
	},
	{
		builderName: "creditNoteReductionVoidedPosting",
		variant: "default",
		build: (currency) =>
			postings.creditNoteReductionVoidedPosting({
				amount: 2_500,
				currency,
				sourceId: "cn_red:void",
			}),
	},
	{
		builderName: "creditNoteVatAdjustmentPosting",
		variant: "default",
		build: (currency) =>
			postings.creditNoteVatAdjustmentPosting({
				amount: 400,
				currency,
				sourceId: "cn_vat",
			}),
	},
	{
		builderName: "vatBadDebtReliefPosting",
		variant: "default",
		build: (currency) =>
			postings.vatBadDebtReliefPosting({
				amount: 1_600,
				currency,
				sourceId: "inv_bdr",
			}),
	},
	{
		builderName: "payoutSettledPosting",
		variant: "mixed balance and payable",
		build: (currency) =>
			postings.payoutSettledPosting({
				amount: 8_000,
				fromBalance: 3_000,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "po_mix",
			}),
	},
	{
		builderName: "payoutFeePosting",
		variant: "default",
		build: (currency) =>
			postings.payoutFeePosting({
				amount: 350,
				currency,
				network: NETWORK_BY_CURRENCY[currency],
				sourceId: "po_fee",
			}),
	},
];

const NON_BUILDER_EXPORTS = new Set(["PAYOUT_SOURCE", "PAYOUT_FEE_SOURCE"]);

interface PayoutCase {
	currency: FixtureCurrency;
	fee: number | null;
	fromBalance: number;
	expectedGroups: number;
	label: string;
}

describe("posting builders balance and name only chart accounts", () => {
	it("covers every exported builder function in postings.ts", () => {
		const exportedBuilders = Object.keys(postings)
			.filter((name) => !NON_BUILDER_EXPORTS.has(name))
			.sort();
		const testedBuilders = [
			...new Set(POSTING_BUILDER_CASES.map((entry) => entry.builderName)),
		].sort();
		expect(testedBuilders).toEqual(exportedBuilders);
	});

	it.each(
		FIXTURE_CURRENCIES.flatMap((currency) =>
			POSTING_BUILDER_CASES.map((testCase) => ({
				...testCase,
				currency,
				label: `${testCase.builderName} (${testCase.variant}) [${currency}]`,
			})),
		),
	)("$label nets to zero in one currency with chart accounts", (entry) => {
		const group = entry.build(entry.currency);
		assertBalancedChartGroup(group, entry.currency);
	});

	it.each(
		FIXTURE_CURRENCIES.flatMap((currency) => [
			{ currency, fromBalance: 0, label: `direct refund [${currency}]` },
			{
				currency,
				fromBalance: 2_000,
				label: `partial balance refund [${currency}]`,
			},
		]),
	)("postSettledRefund $label nets to zero in one currency", async (entry) => {
		const { adapter, rows } = createRecordingAdapter();
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentIntentById: async () =>
				partialFake<PaymentIntentResponse>({
					id: "pi_refund_src",
					amount: 10_000,
					invoice_id: null,
				}),
			findRefundsByPaymentIntent: async () => [],
			sumReversedStepUnitsByPaymentIntent: async () => 0,
			findTransactionsByPaymentIntent: async () => [],
		});

		await postSettledRefund(
			adapter,
			internalAdapter,
			{
				id: `re_${entry.currency}`,
				amount: 5_000,
				currency: entry.currency,
				provider: NETWORK_BY_CURRENCY[entry.currency].provider,
				payment_intent_id: "pi_refund_src",
			},
			entry.fromBalance,
		);

		const groups = groupsFromRows(rows);
		expect(groups).toHaveLength(1);
		for (const group of groups) {
			assertBalancedChartGroup(group, entry.currency, group.entryGroupId);
		}
	});

	const payoutCases: PayoutCase[] = FIXTURE_CURRENCIES.flatMap((currency) => [
		{
			currency,
			fee: null,
			fromBalance: 0,
			expectedGroups: 1,
			label: `payout without fee [${currency}]`,
		},
		{
			currency,
			fee: 250,
			fromBalance: 2_000,
			expectedGroups: 2,
			label: `payout with fee and balance [${currency}]`,
		},
	]);

	it.each(payoutCases)(
		"postSettledPayout $label nets to zero in one currency",
		async (entry) => {
			const { adapter, rows } = createRecordingAdapter();
			await postSettledPayout(
				adapter,
				{
					id: `po_${entry.currency}`,
					amount: 6_000,
					currency: entry.currency,
					provider: NETWORK_BY_CURRENCY[entry.currency].provider,
					fee: entry.fee,
				},
				entry.fromBalance,
			);

			const groups = groupsFromRows(rows);
			expect(groups).toHaveLength(entry.expectedGroups);
			for (const group of groups) {
				assertBalancedChartGroup(group, entry.currency, group.entryGroupId);
			}
		},
	);
});
