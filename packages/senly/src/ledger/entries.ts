import { createCursorPager } from "@/core/db/adapters/internal/pagination";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	type LedgerEntryListResponse,
	type LedgerEntryResponse,
	ledgerAccountFromPublished,
	type PublishedLedgerAccount,
	publishedLedgerAccount,
} from "@/core/schemas";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { DbLedgerEntry } from "@/core/types/db/schema/db";
import type { ApiVersion } from "@/core/utils/version";

import { ledgerCurrency } from "./ledger-currency";

export type LedgerEntryFilter = {
	account?: PublishedLedgerAccount | undefined;
	created_gte?: number | undefined;
	created_lt?: number | undefined;
	source_type?: string | undefined;
	source_id?: string | undefined;
};

const filterWhere = (filter: LedgerEntryFilter): Where[] => {
	const where: Where[] = [];
	if (filter.account) {
		where.push({
			field: "account",
			value: ledgerAccountFromPublished(filter.account),
		});
	}
	if (filter.created_gte !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(filter.created_gte * 1000),
			operator: "gte",
		});
	}
	if (filter.created_lt !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(filter.created_lt * 1000),
			operator: "lt",
		});
	}
	if (filter.source_type) {
		where.push({ field: "source_type", value: filter.source_type });
	}
	if (filter.source_id) {
		where.push({ field: "source_id", value: filter.source_id });
	}
	return where;
};

export const ledgerEntryResponse = (
	row: DbLedgerEntry,
): LedgerEntryResponse => ({
	id: addPrefix("ledger_entries", row.id),
	object: "ledger_entry",
	entry_group_id: row.entry_group_id,
	account: publishedLedgerAccount(row.account),
	direction: row.direction,
	amount: row.amount,
	currency: row.currency,
	source_type: row.source_type,
	source_id: row.source_id,
	transaction_id: row.transaction_id
		? addPrefix("transactions", row.transaction_id)
		: null,
	description: row.description,
	created_at: Math.floor(row.created_at.getTime() / 1000),
	effective_at: Math.floor(
		(row.effective_at ?? row.created_at).getTime() / 1000,
	),
});

const validatePageCurrencies = (
	rows: DbLedgerEntry[],
	version?: ApiVersion,
) => {
	for (const currency of new Set(rows.map((row) => row.currency))) {
		ledgerCurrency(currency, version);
	}
};

export const listLedgerEntryPage = async (
	adapter: DBAdapter,
	filter: LedgerEntryFilter,
	page: {
		limit: number;
		starting_after?: string | undefined;
		ending_before?: string | undefined;
	},
	version?: ApiVersion,
): Promise<LedgerEntryListResponse> => {
	const { rows, hasMore } = await createCursorPager(
		getAdapterOperations(adapter),
	)("ledger_entries", filterWhere(filter), {
		limit: page.limit,
		startingAfter: page.starting_after && stripPrefix(page.starting_after),
		endingBefore: page.ending_before && stripPrefix(page.ending_before),
	});
	validatePageCurrencies(rows, version);
	return {
		object: "list",
		data: rows.map(ledgerEntryResponse),
		has_more: hasMore,
		url: "/v1/ledger/entries",
	};
};

const CSV_COLUMNS = [
	"id",
	"created_at",
	"entry_group_id",
	"account",
	"direction",
	"amount",
	"currency",
	"source_type",
	"source_id",
	"transaction_id",
	"description",
] as const;

const EXPORT_PAGE_SIZE = 1000;

const csvField = (value: string | number | null): string => {
	const text = value === null ? "" : String(value);
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const csvRow = (row: DbLedgerEntry): string => {
	const entry = ledgerEntryResponse(row);
	return `${[
		entry.id,
		row.created_at.toISOString(),
		entry.entry_group_id,
		entry.account,
		entry.direction,
		entry.amount,
		entry.currency,
		entry.source_type,
		entry.source_id,
		entry.transaction_id,
		entry.description,
	]
		.map(csvField)
		.join(",")}\r\n`;
};

export const ledgerEntriesCsv = async (
	adapter: DBAdapter,
	filter: LedgerEntryFilter,
	version?: ApiVersion,
): Promise<ReadableStream<Uint8Array>> => {
	const { countBy, findMany } = getAdapterOperations(adapter);
	const where = filterWhere(filter);
	for (const { key } of await countBy("ledger_entries", "currency", where)) {
		ledgerCurrency(String(key), version);
	}
	const encoder = new TextEncoder();
	let lastId: string | undefined;
	let headerSent = false;
	return new ReadableStream<Uint8Array>({
		pull: async (controller) => {
			if (!headerSent) {
				headerSent = true;
				controller.enqueue(encoder.encode(`${CSV_COLUMNS.join(",")}\r\n`));
				return;
			}
			const rows = await findMany(
				"ledger_entries",
				lastId
					? [...where, { field: "id", value: lastId, operator: "gt" }]
					: where,
				{ limit: EXPORT_PAGE_SIZE, sortBy: { field: "id", direction: "asc" } },
			);
			if (rows.length > 0) {
				validatePageCurrencies(rows, version);
				controller.enqueue(encoder.encode(rows.map(csvRow).join("")));
				lastId = rows.at(-1)!.id;
			}
			if (rows.length < EXPORT_PAGE_SIZE) controller.close();
		},
	});
};
