import { describe, expect, it } from "vitest";

import {
	computeInflowReconciliation,
	type InflowReconciliationRange,
} from "@/core/ledger/ledger-reconciliation";

const DAY_ONE = new Date("2026-11-23T12:00:00.000Z");
const DAY_TWO = new Date("2026-11-24T15:30:00.000Z");
const RANGE_ONE: InflowReconciliationRange = {
	from: new Date("2026-11-23T00:00:00.000Z"),
	to: new Date("2026-11-24T00:00:00.000Z"),
};
const RANGE_TWO: InflowReconciliationRange = {
	from: new Date("2026-11-23T00:00:00.000Z"),
	to: new Date("2026-11-25T00:00:00.000Z"),
};

const BASE_USDC =
	"eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

describe("computeInflowReconciliation", () => {
	it("returns a zero difference on a day with settled, held, ignored, and dropped receipts", () => {
		const rows = computeInflowReconciliation(
			{
				receipts: [
					{
						id: "rcpt-settled",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "1000000",
						amount: 100,
						currency: "USD",
						status: "SETTLED",
						occurredAt: DAY_ONE,
						settledAt: DAY_ONE,
						settledAmount: 100,
						settledCurrency: "USD",
					},
					{
						id: "rcpt-held",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "400000",
						amount: 40,
						currency: "USD",
						status: "HELD",
						occurredAt: new Date("2026-11-23T09:00:00.000Z"),
						settledAt: null,
						settledAmount: null,
						settledCurrency: null,
					},
					{
						id: "rcpt-ignored",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "1000",
						amount: 1,
						currency: "USD",
						status: "IGNORED",
						occurredAt: DAY_ONE,
						settledAt: null,
						settledAmount: null,
						settledCurrency: null,
					},
					{
						id: "rcpt-dropped",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "200000",
						amount: 20,
						currency: "USD",
						status: "DROPPED",
						occurredAt: DAY_ONE,
						settledAt: null,
						settledAmount: null,
						settledCurrency: null,
					},
				],
				allocations: [
					{
						receiptId: "rcpt-settled",
						paymentIntentId: "pi-1",
						amount: 100,
						currency: "USD",
					},
				],
				clearingEntries: [
					{
						id: "le-capture-1",
						direction: "DEBIT",
						amount: 100,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-1",
						provider: "EVM",
						createdAt: DAY_ONE,
					},
				],
				correctionRefunds: [],
			},
			RANGE_ONE,
		);

		expect(rows).toEqual([
			{
				provider: "EVM",
				network: "base",
				assetId: BASE_USDC,
				currency: "USD",
				day: "2026-11-23",
				receipts: {
					settled: { count: 1, baseUnits: 1_000_000n },
					ignored: { count: 1, baseUnits: 1_000n },
					dropped: { count: 1, baseUnits: 200_000n },
					suspense: {
						count: 1,
						baseUnits: 400_000n,
						oldestOccurredAt: new Date("2026-11-23T09:00:00.000Z"),
					},
				},
				settled: 100,
				clearingDebits: 100,
				difference: 0,
				receiptIds: ["rcpt-settled"],
				entryIds: ["le-capture-1"],
			},
		]);
	});

	it("flags an orphan capture inserted without a receipt and names the entry id", () => {
		const rows = computeInflowReconciliation(
			{
				receipts: [],
				allocations: [],
				clearingEntries: [
					{
						id: "le-orphan-999",
						direction: "DEBIT",
						amount: 2500,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-orphan",
						provider: "EVM",
						createdAt: DAY_ONE,
					},
				],
				correctionRefunds: [],
				attempts: [
					{
						paymentIntentId: "pi-orphan",
						network: "base",
						assetId: BASE_USDC,
					},
				],
			},
			RANGE_ONE,
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			provider: "EVM",
			network: "base",
			assetId: BASE_USDC,
			currency: "USD",
			day: "2026-11-23",
			settled: 0,
			clearingDebits: 2500,
			difference: -2500,
			receiptIds: [],
			entryIds: ["le-orphan-999"],
		});
	});

	it("nets reassign_credit allocations and RESOLUTION_CORRECTION clearing credits to zero across days", () => {
		const rows = computeInflowReconciliation(
			{
				receipts: [
					{
						id: "rcpt-reassign",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "5000000",
						amount: 500,
						currency: "USD",
						status: "SETTLED",
						occurredAt: DAY_ONE,
						settledAt: DAY_ONE,
						settledAmount: 500,
						settledCurrency: "USD",
					},
				],
				allocations: [
					{
						receiptId: "rcpt-reassign",
						paymentIntentId: "pi-initial",
						amount: 500,
						currency: "USD",
					},
					{
						receiptId: "rcpt-reassign",
						paymentIntentId: "pi-reassigned",
						amount: 500,
						currency: "USD",
					},
				],
				clearingEntries: [
					{
						id: "le-capture-initial",
						direction: "DEBIT",
						amount: 500,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-initial",
						provider: "EVM",
						createdAt: DAY_ONE,
					},
					{
						id: "le-correction-credit",
						direction: "CREDIT",
						amount: 500,
						currency: "USD",
						sourceType: "refund",
						sourceId: "ref-correction",
						provider: "EVM",
						createdAt: DAY_TWO,
					},
					{
						id: "le-capture-reassigned",
						direction: "DEBIT",
						amount: 500,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-reassigned",
						provider: "EVM",
						createdAt: DAY_TWO,
					},
				],
				correctionRefunds: [
					{
						id: "ref-correction",
						paymentIntentId: "pi-initial",
					},
				],
			},
			RANGE_TWO,
		);

		expect(
			rows.map((row) => ({
				day: row.day,
				settled: row.settled,
				clearingDebits: row.clearingDebits,
				difference: row.difference,
			})),
		).toEqual([
			{ day: "2026-11-23", settled: 500, clearingDebits: 500, difference: 0 },
			{ day: "2026-11-24", settled: 0, clearingDebits: 0, difference: 0 },
		]);
	});

	it("keeps reassign_credit at zero difference even when the original settlement day precedes the window", () => {
		const rows = computeInflowReconciliation(
			{
				receipts: [
					{
						id: "rcpt-earlier",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "5000000",
						amount: 500,
						currency: "USD",
						status: "SETTLED",
						occurredAt: new Date("2026-11-20T10:00:00.000Z"),
						settledAt: new Date("2026-11-20T10:00:00.000Z"),
						settledAmount: 500,
						settledCurrency: "USD",
					},
				],
				allocations: [
					{
						receiptId: "rcpt-earlier",
						paymentIntentId: "pi-initial",
						amount: 500,
						currency: "USD",
					},
					{
						receiptId: "rcpt-earlier",
						paymentIntentId: "pi-reassigned",
						amount: 500,
						currency: "USD",
					},
				],
				clearingEntries: [
					{
						id: "le-correction-credit",
						direction: "CREDIT",
						amount: 500,
						currency: "USD",
						sourceType: "refund",
						sourceId: "ref-correction",
						provider: "EVM",
						createdAt: DAY_TWO,
					},
					{
						id: "le-capture-reassigned",
						direction: "DEBIT",
						amount: 500,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-reassigned",
						provider: "EVM",
						createdAt: DAY_TWO,
					},
				],
				correctionRefunds: [
					{
						id: "ref-correction",
						paymentIntentId: "pi-initial",
					},
				],
			},
			{
				from: new Date("2026-11-24T00:00:00.000Z"),
				to: new Date("2026-11-25T00:00:00.000Z"),
			},
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			day: "2026-11-24",
			provider: "EVM",
			network: "base",
			assetId: BASE_USDC,
			currency: "USD",
			settled: 0,
			clearingDebits: 0,
			difference: 0,
		});
	});

	it("excludes records at or after the exclusive upper bound so open UTC days stay out", () => {
		const rows = computeInflowReconciliation(
			{
				receipts: [
					{
						id: "rcpt-open-day",
						provider: "EVM",
						network: "base",
						assetId: BASE_USDC,
						assetAmount: "1000000",
						amount: 100,
						currency: "USD",
						status: "SETTLED",
						occurredAt: new Date("2026-11-24T00:00:00.000Z"),
						settledAt: new Date("2026-11-24T00:00:00.000Z"),
						settledAmount: 100,
						settledCurrency: "USD",
					},
				],
				allocations: [],
				clearingEntries: [
					{
						id: "le-open-day",
						direction: "DEBIT",
						amount: 100,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi-open",
						provider: "EVM",
						createdAt: new Date("2026-11-24T00:00:00.000Z"),
					},
				],
				correctionRefunds: [],
			},
			RANGE_ONE,
		);

		expect(rows).toEqual([]);
	});
});
