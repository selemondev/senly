import { describe, expect, it } from "vitest";

import { ledgerEntriesCsv, listLedgerEntryPage } from "@/core/ledger/entries";
import {
	ledgerEntryExportRequestSchema,
	ledgerEntryListRequestSchema,
} from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

const PAYMENT = "11111111-1111-4111-8111-111111111111";
const OTHER_PAYMENT = "22222222-2222-4222-8222-222222222222";
const REFUND = "33333333-3333-4333-8333-333333333333";

type Row = {
	id: string;
	entry_group_id: string;
	account: string;
	direction: string;
	amount: number;
	currency: string;
	source_type: string;
	source_id: string;
	transaction_id: string | null;
	description: string | null;
	created_at: Date;
};

let sequence = 0;
const leg = (
	sourceType: string,
	sourceId: string,
	account: string,
	direction: string,
): Row => {
	sequence += 1;
	return {
		id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
		entry_group_id: `99999999-9999-4999-8999-${sourceId.slice(-12)}`,
		account,
		direction,
		amount: 4_000,
		currency: "KES",
		source_type: sourceType,
		source_id: sourceId,
		transaction_id: null,
		description: null,
		created_at: new Date("2026-11-13T12:00:00.000Z"),
	};
};

const rows: Row[] = [
	leg("payment_intent", PAYMENT, "PROVIDER_CLEARING", "DEBIT"),
	leg("payment_intent", PAYMENT, "REVENUE", "CREDIT"),
	leg("payment_intent", OTHER_PAYMENT, "PROVIDER_CLEARING", "DEBIT"),
	leg("payment_intent", OTHER_PAYMENT, "REVENUE", "CREDIT"),
	leg("refund", REFUND, "PROVIDER_CLEARING", "CREDIT"),
	leg("refund", REFUND, "REVENUE", "DEBIT"),
];

const adapter = partialFake<DBAdapter>({
	countBy: async () => [{ key: "KES", count: rows.length }],
	findMany: async (input) => {
		const eq = (input.where ?? []).filter(
			(clause) => clause.operator === undefined || clause.operator === "eq",
		);
		const ordered = rows
			.filter((row) =>
				eq.every(
					(clause) =>
						Object.entries(row).find(([key]) => key === clause.field)?.[1] ===
						clause.value,
				),
			)
			.sort((a, b) =>
				input.sortBy?.direction === "asc"
					? a.id.localeCompare(b.id)
					: b.id.localeCompare(a.id),
			);
		return ordered.slice(0, input.limit);
	},
});

const page = { limit: 100 };

const readCsv = async (stream: ReadableStream<Uint8Array>) => {
	const text = await new Response(stream).text();
	return text.trim().split("\r\n").slice(1);
};

describe("ledger entry source filters", () => {
	it("lists only the capture entries of one payment", async () => {
		const list = await listLedgerEntryPage(
			adapter,
			{ source_type: "payment_intent", source_id: PAYMENT },
			page,
		);

		expect(list.data).toHaveLength(2);
		expect(list.data.map((entry) => entry.account).sort()).toEqual([
			"PROVIDER_CLEARING",
			"REVENUE",
		]);
		expect(
			list.data.every(
				(entry) =>
					entry.source_type === "payment_intent" && entry.source_id === PAYMENT,
			),
		).toBe(true);
	});

	it("accepts a prefixed payment id", async () => {
		const list = await listLedgerEntryPage(
			adapter,
			{ source_type: "payment_intent", source_id: `pi_${PAYMENT}` },
			page,
		);

		expect(list.data).toHaveLength(2);
	});

	it("lists only the settlement entries of one refund", async () => {
		const list = await listLedgerEntryPage(
			adapter,
			{ source_type: "refund", source_id: REFUND },
			page,
		);

		expect(list.data.map((entry) => entry.direction).sort()).toEqual([
			"CREDIT",
			"DEBIT",
		]);
		expect(list.data.every((entry) => entry.source_type === "refund")).toBe(
			true,
		);
	});

	it("lists every entry of one source type without a source id", async () => {
		const list = await listLedgerEntryPage(
			adapter,
			{ source_type: "payment_intent" },
			page,
		);

		expect(list.data).toHaveLength(4);
	});

	it("exports the same entries as the list", async () => {
		const lines = await readCsv(
			await ledgerEntriesCsv(adapter, {
				source_type: "payment_intent",
				source_id: PAYMENT,
			}),
		);

		expect(lines).toHaveLength(2);
		expect(lines.every((line) => line.includes(`,${PAYMENT},`))).toBe(true);
	});

	it("refuses to begin a CSV with an unknown currency", async () => {
		const invalid = partialFake<DBAdapter>({
			countBy: async () => [{ key: "ZZZ", count: 1 }],
		});
		await expect(
			ledgerEntriesCsv(invalid, {}, "2026-12-27"),
		).rejects.toMatchObject({
			errorCode: "LEDGER_CURRENCY_INVALID",
			statusCode: 500,
		});
	});

	it("aborts the stream if a new unsupported currency appears after the export begins", async () => {
		const concurrent = partialFake<DBAdapter>({
			countBy: async () => [{ key: "KES", count: 1 }],
			findMany: async () => [rows[0]!, { ...rows[1]!, currency: "JPY" }],
		});
		const stream = await ledgerEntriesCsv(concurrent, {}, "2026-11-26");
		const reader = stream.getReader();
		expect((await reader.read()).done).toBe(false);
		await expect(reader.read()).rejects.toMatchObject({
			errorCode: "LEDGER_CURRENCY_UNSUPPORTED",
			context: { currency: "JPY", api_version: "2026-11-26" },
		});
	});
});

describe("ledger entry source filter validation", () => {
	it("refuses a source_id without a source_type on the list", () => {
		const result = ledgerEntryListRequestSchema.safeParse({
			source_id: PAYMENT,
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["source_id"]);
	});

	it("refuses a source_id without a source_type on the export", () => {
		const result = ledgerEntryExportRequestSchema.safeParse({
			source_id: PAYMENT,
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["source_id"]);
	});

	it("accepts the pair on both calls", () => {
		const query = { source_type: "refund", source_id: REFUND };

		expect(ledgerEntryListRequestSchema.safeParse(query).success).toBe(true);
		expect(ledgerEntryExportRequestSchema.safeParse(query).success).toBe(true);
	});
});
