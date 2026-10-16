import * as z from "zod";

import {
	databaseErrorCodeSchema,
	writeKindSchema,
} from "../../../../../src/lanes/database/contract";
import type { QueryResult } from "../../../../../src/lanes/database/contract";
import {
	connectorFailureKindSchema,
	ConnectorError,
} from "../../../lib/connector";
import { DatabaseLaneError } from "../../../lib/database-client";
import { readStored, removeStored, writeStored } from "./storage";

export const HISTORY_MAX_ENTRIES = 100;

export const HISTORY_MAX_CHARS = 262_144;

export const HISTORY_KEY_PREFIX = "senly-studio.sql-history.";

export const historyKey = (scope: string): string =>
	`${HISTORY_KEY_PREFIX}${scope}`;

const UNCLASSIFIED_FAILURE = "failed";

export const historyFailureCodeSchema = z.union([
	databaseErrorCodeSchema,
	connectorFailureKindSchema,
	z.literal(UNCLASSIFIED_FAILURE),
]);

export type HistoryFailureCode = z.infer<typeof historyFailureCodeSchema>;

const historyFailureCode = (error: Error): HistoryFailureCode => {
	if (error instanceof DatabaseLaneError) return error.code;
	if (error instanceof ConnectorError) return error.kind;
	return UNCLASSIFIED_FAILURE;
};

const historyWriteSchema = z.object({
	kind: writeKindSchema,
	tables: z.array(z.string()).min(1),
});

export type HistoryWrite = z.infer<typeof historyWriteSchema>;

export const historyEntrySchema = z.object({
	id: z.string().min(1),
	sql: z.string().min(1),
	at: z.number().int().nonnegative(),
	tookMs: z.number().nonnegative(),
	rowCount: z.number().int().nonnegative(),
	statements: z.number().int().nonnegative(),
	writes: z.array(historyWriteSchema).optional(),
	errorCode: historyFailureCodeSchema.nullable(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const parseHistory = (raw: string | null): HistoryEntry[] => {
	if (raw === null) return [];
	const decoded = ((): unknown => {
		try {
			return JSON.parse(raw);
		} catch {
			return null;
		}
	})();
	const rows = z.array(z.unknown()).safeParse(decoded);
	if (!rows.success) return [];
	return rows.data.flatMap((row) => {
		const parsed = historyEntrySchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

export const capHistory = (entries: HistoryEntry[]): HistoryEntry[] => {
	const kept: HistoryEntry[] = [];
	let chars = 0;
	for (const entry of entries) {
		if (kept.length >= HISTORY_MAX_ENTRIES) break;
		chars += entry.sql.length;
		if (chars > HISTORY_MAX_CHARS && kept.length > 0) break;
		kept.push(entry);
	}
	return kept;
};

export const recordEntry = (
	entries: HistoryEntry[],
	next: HistoryEntry,
): HistoryEntry[] => {
	const newest = entries[0];
	const rest =
		newest !== undefined && newest.sql === next.sql
			? entries.slice(1)
			: entries;
	return capHistory([next, ...rest]);
};

export type RunOutcome = {
	id: string;
	sql: string;
	at: number;
	elapsedMs: number;
	result: QueryResult | null;
	error: Error | null;
};

export const historyEntryFromRun = (outcome: RunOutcome): HistoryEntry => {
	const statements =
		outcome.result?.statements ??
		(outcome.error instanceof DatabaseLaneError
			? outcome.error.statements
			: undefined) ??
		[];
	let rowCount = 0;
	for (const statement of statements) rowCount += statement.rowCount;
	const writes = statements.flatMap((statement) =>
		statement.write === undefined
			? []
			: [{ kind: statement.write.kind, tables: statement.write.tables }],
	);
	return {
		id: outcome.id,
		sql: outcome.sql,
		at: outcome.at,
		tookMs: outcome.result?.totalMs ?? outcome.elapsedMs,
		rowCount,
		statements: statements.length,
		writes: writes.length === 0 ? undefined : writes,
		errorCode:
			outcome.error === null ? null : historyFailureCode(outcome.error),
	};
};

const LABEL_MAX_CHARS = 72;

export const queryLabel = (sql: string): string => {
	const collapsed = sql.replace(/\s+/g, " ").trim();
	if (collapsed.length <= LABEL_MAX_CHARS) return collapsed;
	return `${collapsed.slice(0, LABEL_MAX_CHARS - 1)}…`;
};

const writeMarks = (entry: HistoryEntry): string | null =>
	entry.writes === undefined || entry.writes.length === 0
		? null
		: entry.writes
				.map((write) => `${write.kind} ${write.tables.join(", ")}`)
				.join("; ");

export const historyMeta = (entry: HistoryEntry): string => {
	const took = `${Math.round(entry.tookMs)} ms`;
	if (entry.errorCode !== null) {
		const marks = writeMarks(entry);
		return marks === null
			? `${entry.errorCode} · ${took}`
			: `${entry.errorCode} · ${marks} · ${took}`;
	}
	const marks = writeMarks(entry);
	if (marks !== null) return `${marks} · ${took}`;
	const rows = entry.rowCount === 1 ? "1 row" : `${entry.rowCount} rows`;
	return `${rows} · ${took}`;
};

export const matchesNeedle = (haystack: string, needle: string): boolean => {
	const trimmed = needle.trim();
	if (trimmed === "") return true;
	return haystack.toLowerCase().includes(trimmed.toLowerCase());
};

export type HistoryStore = {
	list(): HistoryEntry[];
	record(entry: HistoryEntry): HistoryEntry[];
	remove(id: string): HistoryEntry[];
	restore(entry: HistoryEntry): HistoryEntry[];
	clear(): HistoryEntry[];
	persisted(): boolean;
};

const evictOtherScopes = (storage: Storage, key: string): boolean => {
	let freed = false;
	try {
		const doomed: string[] = [];
		for (let index = 0; index < storage.length; index++) {
			const candidate = storage.key(index);
			if (candidate === null || candidate === key) continue;
			if (candidate.startsWith(HISTORY_KEY_PREFIX)) doomed.push(candidate);
		}
		for (const candidate of doomed) {
			storage.removeItem(candidate);
			freed = true;
		}
	} catch {}
	return freed;
};

const persist = (
	storage: Storage,
	key: string,
	entries: HistoryEntry[],
): boolean => {
	if (entries.length === 0) {
		return removeStored(storage, key);
	}
	let candidate = entries;
	let evicted = false;
	for (;;) {
		if (writeStored(storage, key, JSON.stringify(candidate))) {
			return candidate.length === entries.length;
		}
		if (!evicted) {
			evicted = true;
			if (evictOtherScopes(storage, key)) continue;
		}
		if (candidate.length <= 1) return false;
		candidate = candidate.slice(0, Math.floor(candidate.length / 2));
	}
};

export const createHistoryStore = (input: {
	storage: Storage;
	scope: string;
}): HistoryStore => {
	const key = historyKey(input.scope);
	let entries = capHistory(parseHistory(readStored(input.storage, key)));
	let persisted = true;

	const commit = (next: HistoryEntry[]): HistoryEntry[] => {
		entries = next;
		persisted = persist(input.storage, key, next);
		return entries;
	};

	return {
		list: () => entries,
		record: (entry) => commit(recordEntry(entries, entry)),
		remove: (id) => commit(entries.filter((entry) => entry.id !== id)),
		restore: (entry) => {
			if (entries.some((row) => row.id === entry.id)) return entries;
			const at = entries.findIndex((row) => row.at < entry.at);
			return commit(
				capHistory(
					at === -1
						? [...entries, entry]
						: [...entries.slice(0, at), entry, ...entries.slice(at)],
				),
			);
		},
		clear: () => commit([]),
		persisted: () => persisted,
	};
};
