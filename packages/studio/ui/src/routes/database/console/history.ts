/* The run trail lives in localStorage: it belongs to the reader, so the dev tool never writes it to the app's disk. */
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

/** Runs kept per connector, matching the original cap. */
export const HISTORY_MAX_ENTRIES = 100;

/** 100 entries at the 100k-char wire max would be 10MB against a ~5MB quota, so characters are capped too. */
export const HISTORY_MAX_CHARS = 262_144;

export const HISTORY_KEY_PREFIX = "senly-studio.sql-history.";

/** Keyed on the app's identity, not its pairing, because the token and port change on every connector restart. */
export const historyKey = (scope: string): string =>
	`${HISTORY_KEY_PREFIX}${scope}`;

/** For a failure with no lane code or connector kind, so it still reads as failed. */
const UNCLASSIFIED_FAILURE = "failed";

/** The lane's codes and the connector's kinds share no words, so one field carries either. */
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
	/** Epoch ms, so the entry survives JSON without a revive step. */
	at: z.number().int().nonnegative(),
	tookMs: z.number().nonnegative(),
	rowCount: z.number().int().nonnegative(),
	statements: z.number().int().nonnegative(),
	/** Writes the run applied, including those before a mid-document failure; absent when it wrote nothing. */
	writes: z.array(historyWriteSchema).optional(),
	/** What refused the run, or null when it answered; a connector failure records its kind. */
	errorCode: historyFailureCodeSchema.nullable(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** Validates each row, so a payload from another build or a devtools edit costs only its bad rows. */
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

/** Newest first; the newest entry is kept even when it alone exceeds the character budget. */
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

/** A run identical to the newest entry replaces it, so re-running while tuning doesn't evict real entries. */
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
	/** Round-trip wall clock, the only timing a failed run has. */
	elapsedMs: number;
	result: QueryResult | null;
	/** The rejection itself, because a connector failure has no lane code and must still read as failed. */
	error: Error | null;
};

export const historyEntryFromRun = (outcome: RunOutcome): HistoryEntry => {
	// A mid-document failure has a null result, so the statements that already ran come from the rejection.
	const statements =
		outcome.result?.statements ??
		(outcome.error instanceof DatabaseLaneError
			? outcome.error.statements
			: undefined) ??
		[];
	let rowCount = 0;
	for (const statement of statements) rowCount += statement.rowCount;
	// Marks record kind and targets, not row counts, because the trail answers "what did I change".
	const writes = statements.flatMap((statement) =>
		statement.write === undefined
			? []
			: [{ kind: statement.write.kind, tables: statement.write.tables }],
	);
	return {
		id: outcome.id,
		sql: outcome.sql,
		at: outcome.at,
		// Prefer the server's total; a failure only has the round-trip wall clock.
		tookMs: outcome.result?.totalMs ?? outcome.elapsedMs,
		rowCount,
		statements: statements.length,
		writes: writes.length === 0 ? undefined : writes,
		errorCode:
			outcome.error === null ? null : historyFailureCode(outcome.error),
	};
};

const LABEL_MAX_CHARS = 72;

/** One line of the statement, so a picker row never grows. */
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
		// A failed run can still have applied writes, so show both the code and the marks.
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
	clear(): HistoryEntry[];
	/** False when storage holds only part of the list, or none of it, so the picker can warn. */
	persisted(): boolean;
};

/**
 * Frees other connectors' trails; keys are collected first because removal reshuffles the indexes.
 * Fully guarded, because an origin that refuses writes may refuse enumeration too.
 */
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
	} catch {
		// Nothing here is worth failing a run over.
	}
	return freed;
};

/**
 * Tries the whole list, then again after evicting other trails, then halved prefixes.
 * Never deletes the stored trail to make room: `setItem` is atomic, so a refused write keeps the old one.
 */
const persist = (
	storage: Storage,
	key: string,
	entries: HistoryEntry[],
): boolean => {
	if (entries.length === 0) {
		// Remove the key, or a cleared trail would come back on reload.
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
	// Capped on load too, so a build with larger caps can't paint an unbounded list.
	let entries = capHistory(parseHistory(readStored(input.storage, key)));
	let persisted = true;

	const commit = (next: HistoryEntry[]): HistoryEntry[] => {
		// The session keeps the full list; storage only reports how much of it survived.
		entries = next;
		persisted = persist(input.storage, key, next);
		return entries;
	};

	return {
		list: () => entries,
		record: (entry) => commit(recordEntry(entries, entry)),
		remove: (id) => commit(entries.filter((entry) => entry.id !== id)),
		clear: () => commit([]),
		persisted: () => persisted,
	};
};
