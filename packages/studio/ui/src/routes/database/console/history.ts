/**
 * The console's run trail: what was executed, when, and how it went.
 *
 * localStorage, no backend — the spec's choice, and the right one: a trail
 * through someone else's database is the reader's, and a dev tool has no
 * business writing it to the app's disk.
 *
 * Everything here is pure except `createHistoryStore`, which is the only
 * function that touches `Storage`. That split is what lets the cases that
 * actually matter — an exhausted quota, a corrupt payload, eviction — be
 * proven without a DOM.
 */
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

/**
 * Runs kept per connector — data-peek's cap for the same list, and deep
 * enough that "what did I run before this broke" is still answerable after a
 * tuning session.
 */
export const HISTORY_MAX_ENTRIES = 100;

/**
 * The second cap, and the load-bearing one. `QUERY_SQL_MAX_CHARS` is 100_000,
 * so 100 entries at the wire maximum is 10MB against a ~5MB origin quota: the
 * entry cap alone guarantees the failure it is supposed to prevent.
 */
export const HISTORY_MAX_CHARS = 262_144;

export const HISTORY_KEY_PREFIX = "senly-studio.sql-history.";

/**
 * Keyed on the connector's *identity* — `consoleScopeKey(handshake)`, which is
 * `${environment}:${appName}` — never on its pairing. The token rotates on
 * every connector start and the port floats across 4983-4993, so a key derived
 * from either empties the history on every restart, which is the most common
 * event in a development session.
 */
export const historyKey = (scope: string): string =>
	`${HISTORY_KEY_PREFIX}${scope}`;

/**
 * A run that failed with neither the lane's code nor a connector kind — the
 * client's own parse of an otherwise-fine response, say. It still has to
 * read as a failure, because an entry indistinguishable from a success is
 * exactly what makes a silent run unfindable afterwards.
 */
const UNCLASSIFIED_FAILURE = "failed";

/**
 * Why the run has no result. The lane's codes and the connector's kinds are
 * disjoint words, so one field carries either without ambiguity.
 */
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

/** One applied write statement: what kind it was and what it touched. */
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
	/**
	 * The write statements a run applied, as `kind tables` marks — the
	 * trail's answer to "what did I change", which a RETURNING row count
	 * never was. Carried by a confirmed run and by the writes that had
	 * already applied when a run died mid-document; absent when the run
	 * wrote nothing, so entries from before the field stay as small as
	 * they were.
	 */
	writes: z.array(historyWriteSchema).optional(),
	/**
	 * What refused the run, or `null` when it answered. A run that never
	 * reached the lane has no lane code and is recorded by its connector
	 * kind: the trail's whole purpose is answering "what did I run before
	 * this broke", which a failure filed as a success cannot serve.
	 */
	errorCode: historyFailureCodeSchema.nullable(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/**
 * Parse at the boundary: `JSON.parse` answers `any`, and a payload another
 * build (or a devtools edit) wrote is not ours to trust. One bad row costs
 * that row, not the whole trail.
 */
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

/**
 * Newest-first in, newest-first out. The newest entry is kept even when it
 * alone exceeds the character budget: an editor that loses the run you just
 * made is the one outcome worth no amount of tidiness.
 */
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

/**
 * Tuning a statement is a loop of ⌘↵ on a document that barely changes, so a
 * run identical to the newest entry replaces it rather than pushing it down —
 * ten presses would otherwise evict ten real entries. A repeat that is *not*
 * consecutive is kept: returning to a query after running something else is a
 * different point in the session, and "what did I run before this broke" is
 * the question history exists to answer.
 */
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
	/**
	 * The rejection itself rather than a code a caller classified: a run that
	 * failed at the connector has no lane code, and a callsite that had to
	 * remember that recorded it as though it had succeeded.
	 */
	error: Error | null;
};

export const historyEntryFromRun = (outcome: RunOutcome): HistoryEntry => {
	// A run that died mid-document answers with the statements that had
	// already run on its rejection (`DatabaseLaneError.statements`); its
	// `result` is null, so without reading the rejection the trail would
	// file a partial death as though nothing it wrote had applied.
	const statements =
		outcome.result?.statements ??
		(outcome.error instanceof DatabaseLaneError
			? outcome.error.statements
			: undefined) ??
		[];
	let rowCount = 0;
	for (const statement of statements) rowCount += statement.rowCount;
	// `write` is present iff the statement is one, so it is the whole mark:
	// the kind and the parsed targets, not `applied`, because the trail's
	// question is "what did I change" and not "how many rows" — the count
	// is beside it in `rowCount` when RETURNING produced one.
	const writes = statements.flatMap((statement) =>
		statement.write === undefined
			? []
			: [{ kind: statement.write.kind, tables: statement.write.tables }],
	);
	return {
		id: outcome.id,
		sql: outcome.sql,
		at: outcome.at,
		// The server's own total is the honest number when there is one; the
		// wall clock includes the round trip, which is all a failure leaves.
		tookMs: outcome.result?.totalMs ?? outcome.elapsedMs,
		rowCount,
		statements: statements.length,
		writes: writes.length === 0 ? undefined : writes,
		errorCode:
			outcome.error === null ? null : historyFailureCode(outcome.error),
	};
};

const LABEL_MAX_CHARS = 72;

/** One line of the statement, for a picker row that must not grow. */
export const queryLabel = (sql: string): string => {
	const collapsed = sql.replace(/\s+/g, " ").trim();
	if (collapsed.length <= LABEL_MAX_CHARS) return collapsed;
	return `${collapsed.slice(0, LABEL_MAX_CHARS - 1)}…`;
};

/** The `kind tables` pairs of a run's write marks, or null when there are none. */
const writeMarks = (entry: HistoryEntry): string | null =>
	entry.writes === undefined || entry.writes.length === 0
		? null
		: entry.writes
				.map((write) => `${write.kind} ${write.tables.join(", ")}`)
				.join("; ");

export const historyMeta = (entry: HistoryEntry): string => {
	const took = `${Math.round(entry.tookMs)} ms`;
	if (entry.errorCode !== null) {
		// A partial death is the one failed run that changed something: the
		// code says what stopped it, the marks say what applied before it
		// stopped — the reader asking "what did I change" needs both.
		const marks = writeMarks(entry);
		return marks === null
			? `${entry.errorCode} · ${took}`
			: `${entry.errorCode} · ${marks} · ${took}`;
	}
	// A write run is marked by what it changed — the kinds and targets the
	// classifier parsed — because that is the question a write leaves
	// behind, and a RETURNING row count never answered it.
	const marks = writeMarks(entry);
	if (marks !== null) return `${marks} · ${took}`;
	const rows = entry.rowCount === 1 ? "1 row" : `${entry.rowCount} rows`;
	return `${rows} · ${took}`;
};

export const matchesNeedle = (haystack: string, needle: string): boolean => {
	const trimmed = needle.trim();
	// An empty box shows everything: a filter nobody typed filters nothing.
	if (trimmed === "") return true;
	return haystack.toLowerCase().includes(trimmed.toLowerCase());
};

export type HistoryStore = {
	list(): HistoryEntry[];
	record(entry: HistoryEntry): HistoryEntry[];
	remove(id: string): HistoryEntry[];
	clear(): HistoryEntry[];
	/**
	 * False while the stored trail is not the list you are looking at: a full
	 * origin took only part of it, or refused it outright. The picker says so
	 * rather than letting the reader believe a trail is safe.
	 */
	persisted(): boolean;
};

/**
 * Another connector's trail is the cheapest thing in the origin: free it
 * before touching the reader's current one. Keys are collected before any
 * removal, since removing during an indexed walk reshuffles the iteration.
 *
 * The whole walk is guarded, not just the removals: this runs only after a
 * write was already refused, and an origin locked down hard enough to refuse
 * writes refuses enumeration too. Whatever was freed before the refusal still
 * counts — the caller retries the write with it.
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
 * The quota ladder, under two rules that decide every rung:
 *
 *  1. Never lose what is already durable. `setItem` is atomic — a refused
 *     write leaves the previous value untouched — so nothing here deletes or
 *     shortens the stored trail hoping to make room for a new one. A reader
 *     whose origin fills up loses the run they just made, never the history
 *     they already had.
 *  2. Never shorten what the session shows. `list()` is always the whole
 *     trail; only the durable copy is clipped, and `persisted()` reports
 *     exactly that — the two answers never disagree silently.
 *
 * Rungs: the whole list; the whole list again once other connectors' trails
 * are freed; then halved prefixes, newest first, until one lands. If not even
 * a single entry fits, the stored trail stays exactly as it was.
 */
const persist = (
	storage: Storage,
	key: string,
	entries: HistoryEntry[],
): boolean => {
	if (entries.length === 0) {
		// Erasing is the one intent a full origin can always honour, and the
		// key has to actually go: leaving it would resurrect a trail the
		// reader cleared on purpose.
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
	// Capped on load as well as on write: a payload from a build with larger
	// caps must not paint an unbounded list.
	let entries = capHistory(parseHistory(readStored(input.storage, key)));
	let persisted = true;

	const commit = (next: HistoryEntry[]): HistoryEntry[] => {
		// The list the caller renders is decided here and never by the quota:
		// storage reports how much of it survived, it does not get a vote on
		// what the session holds.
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
