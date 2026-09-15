import { describe, expect, it } from "vitest";

import type {
	QueryResult,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	ConnectorError,
	connectorFailureKindSchema,
} from "../src/lib/connector";
import { DatabaseLaneError } from "../src/lib/database-client";
import {
	capHistory,
	createHistoryStore,
	historyEntryFromRun,
	historyKey,
	historyMeta,
	HISTORY_MAX_ENTRIES,
	matchesNeedle,
	parseHistory,
	queryLabel,
} from "../src/routes/database/console/history";
import type { HistoryEntry } from "../src/routes/database/console/history";

type FakeStorage = Storage & {
	/** Throw `QuotaExceededError` from `setItem` until this is lowered. */
	limit: number;
};

const fakeStorage = (): FakeStorage => {
	const entries = new Map<string, string>();
	const storage = {
		limit: Number.POSITIVE_INFINITY,
		get length() {
			return entries.size;
		},
		clear: () => entries.clear(),
		getItem: (key: string) => entries.get(key) ?? null,
		key: (index: number) => Array.from(entries.keys())[index] ?? null,
		removeItem: (key: string) => {
			entries.delete(key);
		},
		setItem: (key: string, value: string) => {
			let used = value.length;
			for (const [name, held] of entries) {
				if (name !== key) used += held.length;
			}
			if (used > storage.limit) {
				throw new DOMException("quota", "QuotaExceededError");
			}
			entries.set(key, value);
		},
	};
	return storage;
};

const SCOPE = "development:senly-fixture";
const OTHER = "development:other-app";

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
	id: "run-1",
	sql: "select 1",
	at: 1_757_000_000_000,
	tookMs: 4,
	rowCount: 1,
	statements: 1,
	errorCode: null,
	...over,
});

describe("query history storage", () => {
	it("records a run and finds it again after a reload", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: SCOPE }).record(entry());

		// A reload is a second store over the same storage — nothing else.
		const reloaded = createHistoryStore({ storage, scope: SCOPE });

		expect(reloaded.list()).toEqual([entry()]);
		expect(reloaded.persisted()).toBe(true);
	});

	it("collapses a consecutive re-run into one entry carrying the latest outcome", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1", tookMs: 9 }));

		const after = store.record(
			entry({ id: "b", sql: "select 1", tookMs: 3, rowCount: 7 }),
		);

		expect(after).toHaveLength(1);
		expect(after[0]).toMatchObject({ id: "b", tookMs: 3, rowCount: 7 });
	});

	it("keeps a repeat that is not consecutive", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1" }));
		store.record(entry({ id: "b", sql: "select 2" }));

		const after = store.record(entry({ id: "c", sql: "select 1" }));

		expect(after.map((row) => row.id)).toEqual(["c", "b", "a"]);
	});

	it("evicts the oldest once the entry cap is reached", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		for (let index = 0; index <= HISTORY_MAX_ENTRIES; index++) {
			store.record(entry({ id: `run-${index}`, sql: `select ${index}` }));
		}

		const list = store.list();

		expect(list).toHaveLength(HISTORY_MAX_ENTRIES);
		expect(list[0]?.id).toBe(`run-${HISTORY_MAX_ENTRIES}`);
		expect(list.at(-1)?.id).toBe("run-1");
	});

	it("evicts by character budget but never drops the run just made", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "small", sql: "select 1" }));

		// One statement larger than the whole budget: the caps must still
		// keep it, because losing the run you just made is the one
		// unacceptable outcome.
		const huge = entry({ id: "huge", sql: "s".repeat(300_000) });
		const after = store.record(huge);

		expect(after.map((row) => row.id)).toEqual(["huge"]);
	});

	it("never throws when the quota is exhausted, and says it did not persist", () => {
		const storage = fakeStorage();
		storage.limit = 0;
		const store = createHistoryStore({ storage, scope: SCOPE });

		const after = store.record(entry({ id: "kept", sql: "select 1" }));

		// The session's history stays on screen; only the disk copy is lost.
		expect(after.map((row) => row.id)).toEqual(["kept"]);
		expect(store.persisted()).toBe(false);
		expect(storage.getItem(historyKey(SCOPE))).toBeNull();
	});

	it("survives a storage that refuses even to be enumerated", () => {
		// A locked-down origin denies the whole API, not just writes, and the
		// eviction pass walks `length`/`key` from inside the failed-write
		// path — so that walk is reached only when storage is already angry.
		const deny = (): never => {
			throw new DOMException("denied", "SecurityError");
		};
		const hostile: Storage = {
			get length(): number {
				return deny();
			},
			clear: deny,
			getItem: deny,
			key: deny,
			removeItem: deny,
			setItem: deny,
		};
		const store = createHistoryStore({ storage: hostile, scope: SCOPE });

		const after = store.record(entry({ id: "kept", sql: "select 1" }));

		expect(after.map((row) => row.id)).toEqual(["kept"]);
		expect(store.persisted()).toBe(false);
	});

	it("frees other connectors' history before shrinking its own", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: OTHER }).record(
			entry({ id: "stale", sql: "x".repeat(400) }),
		);
		const store = createHistoryStore({ storage, scope: SCOPE });
		storage.limit = 600;

		const after = store.record(entry({ id: "mine", sql: "y".repeat(200) }));

		expect(after.map((row) => row.id)).toEqual(["mine"]);
		expect(store.persisted()).toBe(true);
		expect(storage.getItem(historyKey(OTHER))).toBeNull();
	});

	it("writes as much of the trail as fits and calls the copy partial", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		for (let index = 0; index < 8; index++) {
			store.record(entry({ id: `run-${index}`, sql: `select ${index}` }));
		}
		// Room for part of the trail and not all of it: the ladder's middle
		// rung, which neither a refused origin nor a roomy one reaches.
		storage.limit = Math.floor(
			(storage.getItem(historyKey(SCOPE))?.length ?? 0) * 0.6,
		);

		const after = store.record(entry({ id: "newest", sql: "select 99" }));
		const stored = parseHistory(storage.getItem(historyKey(SCOPE)));

		// The session shows every run; only the durable copy is clipped, and
		// the store says so rather than quietly shortening what is on screen.
		expect(after).toHaveLength(9);
		expect(store.list()).toHaveLength(9);
		expect(store.persisted()).toBe(false);
		expect(stored.length).toBeGreaterThan(0);
		expect(stored.length).toBeLessThan(after.length);
		// What did land is the newest end of the trail, not an arbitrary slice.
		expect(stored[0]?.id).toBe("newest");
	});

	it("keeps the trail already on disk when not one entry more fits", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		store.record(entry({ id: "earlier", sql: "select 1" }));
		const durable = storage.getItem(historyKey(SCOPE));
		storage.limit = 1;

		const after = store.record(entry({ id: "newest", sql: "select 2" }));

		expect(after.map((row) => row.id)).toEqual(["newest", "earlier"]);
		expect(store.persisted()).toBe(false);
		// Losing the history you already had to a write that failed is worse
		// than the failure it was handling.
		expect(storage.getItem(historyKey(SCOPE))).toBe(durable);
		expect(
			createHistoryStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["earlier"]);
	});

	it("erases the stored trail even when no write of any size fits", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1" }));
		storage.limit = 1;

		expect(store.clear()).toEqual([]);

		// Erasing is the one intent a full origin can always honour: dropping
		// the key frees space instead of needing it, and a cleared trail that
		// came back on reload would be the worst answer of the three.
		expect(storage.getItem(historyKey(SCOPE))).toBeNull();
		expect(store.persisted()).toBe(true);
	});

	it("drops only the entries a corrupt payload ruined", () => {
		const storage = fakeStorage();
		storage.setItem(
			historyKey(SCOPE),
			JSON.stringify([entry({ id: "good" }), { id: 7 }, "nonsense"]),
		);

		expect(
			createHistoryStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["good"]);

		storage.setItem(historyKey(SCOPE), "{not json at all");
		expect(createHistoryStore({ storage, scope: SCOPE }).list()).toEqual([]);
	});

	it("keeps two connectors' histories apart", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: SCOPE }).record(entry({ id: "mine" }));
		createHistoryStore({ storage, scope: OTHER }).record(
			entry({ id: "theirs", sql: "select 2" }),
		);

		expect(
			createHistoryStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["mine"]);
		expect(
			createHistoryStore({ storage, scope: OTHER })
				.list()
				.map((row) => row.id),
		).toEqual(["theirs"]);
	});

	it("removes one entry and clears the rest", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1" }));
		store.record(entry({ id: "b", sql: "select 2" }));

		expect(store.remove("a").map((row) => row.id)).toEqual(["b"]);
		expect(store.clear()).toEqual([]);
		expect(createHistoryStore({ storage, scope: SCOPE }).list()).toEqual([]);
	});

	it("keeps the newest when the stored payload is over the caps", () => {
		const overflowing = [
			entry({ id: "newest", sql: "select 0" }),
			...Array.from({ length: HISTORY_MAX_ENTRIES + 5 }, (_, index) =>
				entry({ id: `old-${index}`, sql: `select ${index + 1}` }),
			),
		];

		const capped = capHistory(overflowing);

		expect(capped).toHaveLength(HISTORY_MAX_ENTRIES);
		expect(capped[0]?.id).toBe("newest");
	});
});

describe("historyEntryFromRun", () => {
	it("sums the rows of every statement and prefers the server's own total", () => {
		const built = historyEntryFromRun({
			id: "run-9",
			sql: "select 1; select 2",
			at: 1_757_000_000_000,
			elapsedMs: 120,
			result: {
				totalMs: 31.5,
				statements: [
					{
						index: 0,
						startLine: 1,
						endLine: 1,
						sql: "select 1",
						kind: "rows",
						columns: ["a"],
						rows: [],
						rowCount: 3,
						truncated: false,
						tookMs: 10,
					},
					{
						index: 1,
						startLine: 1,
						endLine: 1,
						sql: "select 2",
						kind: "rows",
						columns: ["b"],
						rows: [],
						rowCount: 4,
						truncated: false,
						tookMs: 21.5,
					},
				],
			},
			error: null,
		});

		// 120ms is the round trip; 31.5ms is what the database actually spent.
		expect(built).toMatchObject({
			rowCount: 7,
			statements: 2,
			tookMs: 31.5,
			errorCode: null,
		});
	});

	it("records the failure's code and the wall clock when there is no result", () => {
		const built = historyEntryFromRun({
			id: "run-10",
			sql: "select * from nope",
			at: 1_757_000_000_000,
			elapsedMs: 84,
			result: null,
			error: new DatabaseLaneError("query_failed", "relation missing", 400),
		});

		expect(built).toMatchObject({
			rowCount: 0,
			statements: 0,
			tookMs: 84,
			errorCode: "query_failed",
		});
	});

	// The trail is read to answer "what did I run before this broke", so a run
	// that never reached the lane must not sit in it looking like a success.
	it("files a run that failed at the connector under its kind", () => {
		const built = historyEntryFromRun({
			id: "run-11",
			sql: "select 1",
			at: 1_757_000_000_000,
			elapsedMs: 40,
			result: null,
			error: new ConnectorError(
				"unreachable",
				"No connector answered at http://127.0.0.1:4983.",
			),
		});

		expect(built.errorCode).toBe("unreachable");
		expect(historyMeta(built)).toBe("unreachable · 40 ms");
	});

	it("still marks a rejection it cannot name as a failure", () => {
		const built = historyEntryFromRun({
			id: "run-12",
			sql: "select 1",
			at: 1_757_000_000_000,
			elapsedMs: 12,
			result: null,
			error: new SyntaxError("Unexpected end of JSON input"),
		});

		expect(built.errorCode).toBe("failed");
	});

	// Assignment is not enough: an entry `historyEntrySchema` cannot parse
	// back is dropped row by row on reload (`parseHistory`), which loses the
	// failed run altogether rather than merely mislabelling it. Every kind
	// the connector can reject with has to make that round trip.
	it("keeps a run filed under any connector kind through a reload", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		for (const kind of connectorFailureKindSchema.options) {
			store.record(
				historyEntryFromRun({
					id: `run-${kind}`,
					sql: `select '${kind}'`,
					at: 1_757_000_000_000,
					elapsedMs: 40,
					result: null,
					error: new ConnectorError(kind, `the connector said ${kind}`),
				}),
			);
		}

		const reloaded = createHistoryStore({ storage, scope: SCOPE });

		expect(reloaded.list().map((held) => held.errorCode)).toEqual([
			"protocol",
			"forbidden",
			"unauthorized",
			"unreachable",
		]);
	});
});

/** A confirmed write run's result: one applied UPDATE with nothing RETURNED. */
const WRITE_RESULT = {
	totalMs: 12,
	statements: [
		{
			index: 0,
			startLine: 1,
			endLine: 1,
			sql: "update customers set tier = 'gold' where id = 1",
			kind: "write",
			write: { kind: "update", tables: ["customers"], applied: 1 },
			columns: [],
			rows: [],
			rowCount: 0,
			truncated: false,
			tookMs: 12,
		},
	],
} satisfies QueryResult;

describe("the write marks a confirmed run leaves", () => {
	it("marks a write run by what it changed", () => {
		const built = historyEntryFromRun({
			id: "run-20",
			sql: "update customers set tier = 'gold' where id = 1",
			at: 1_757_000_000_000,
			elapsedMs: 20,
			result: WRITE_RESULT,
			error: null,
		});

		expect(built.writes).toEqual([{ kind: "update", tables: ["customers"] }]);
		expect(historyMeta(built)).toBe("update customers · 12 ms");
	});

	// The trail's question is "what did I change", and one document can
	// change two things: a mark per statement, not just the first.
	it("marks each write statement of a document", () => {
		const built = historyEntryFromRun({
			id: "run-21",
			sql: "update customers set tier = 'gold'; delete from audit_log",
			at: 1_757_000_000_000,
			elapsedMs: 30,
			result: {
				totalMs: 18,
				statements: [
					...WRITE_RESULT.statements,
					{
						index: 1,
						startLine: 1,
						endLine: 1,
						sql: "delete from audit_log",
						kind: "write",
						write: { kind: "delete", tables: ["audit_log"], applied: 4 },
						columns: [],
						rows: [],
						rowCount: 0,
						truncated: false,
						tookMs: 6,
					},
				],
			},
			error: null,
		});

		expect(historyMeta(built)).toBe(
			"update customers; delete audit_log · 18 ms",
		);
	});

	it("keeps a write mark through a store reload", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: SCOPE }).record(
			historyEntryFromRun({
				id: "run-22",
				sql: "update customers set tier = 'gold' where id = 1",
				at: 1_757_000_000_000,
				elapsedMs: 20,
				result: WRITE_RESULT,
				error: null,
			}),
		);

		const held = createHistoryStore({ storage, scope: SCOPE }).list()[0];

		expect(held?.writes).toEqual([{ kind: "update", tables: ["customers"] }]);
		expect(historyMeta(held)).toBe("update customers · 12 ms");
	});

	// Reads carry no writes field at all, so the meta a reader has always
	// read for a read run reads exactly the same after this phase.
	it("leaves a run that wrote nothing unmarked", () => {
		const built = historyEntryFromRun({
			id: "run-23",
			sql: "select 1",
			at: 1_757_000_000_000,
			elapsedMs: 9,
			result: {
				totalMs: 4,
				statements: [
					{
						index: 0,
						startLine: 1,
						endLine: 1,
						sql: "select 1",
						kind: "rows",
						columns: ["?column?"],
						rows: [[1]],
						rowCount: 1,
						truncated: false,
						tookMs: 4,
					},
				],
			},
			error: null,
		});

		expect(built.writes).toBeUndefined();
		expect(historyMeta(built)).toBe("1 row · 4 ms");
	});
});

/**
 * What the lane sent on a cancelled run's rejection: the first write had
 * applied and a read after it had answered, before the second write died.
 */
const PARTIAL_DEATH: StatementResult[] = [
	{
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "update customers set tier = 'gold' where id = 1",
		kind: "write",
		write: { kind: "update", tables: ["customers"], applied: 1 },
		columns: [],
		rows: [],
		rowCount: 0,
		truncated: false,
		tookMs: 9,
	},
	{
		index: 1,
		startLine: 1,
		endLine: 1,
		sql: "select id from customers where tier = 'gold'",
		kind: "rows",
		columns: ["id"],
		rows: [[1]],
		rowCount: 1,
		truncated: false,
		tookMs: 2,
	},
];

describe("the write marks a partial death leaves", () => {
	// `result` is null on a failed run, so the marks would be lost with it:
	// the rejection carries what had answered, and the trail reads it there
	// — "what did I change" has an answer even when the run died halfway.
	it("marks the writes that had already applied", () => {
		const built = historyEntryFromRun({
			id: "run-24",
			sql: "update customers set tier = 'gold' where id = 1; select id from customers; delete from audit_log",
			at: 1_757_000_000_000,
			elapsedMs: 25,
			result: null,
			error: new DatabaseLaneError(
				"cancelled",
				"cancelled before statement 3 of 3",
				499,
				undefined,
				PARTIAL_DEATH,
			),
		});

		expect(built.errorCode).toBe("cancelled");
		expect(built.writes).toEqual([{ kind: "update", tables: ["customers"] }]);
		// Only what had answered counts: two statements, the read's one row,
		// and the wall clock — a failed run has no server total.
		expect(built.statements).toBe(2);
		expect(built.rowCount).toBe(1);
		expect(built.tookMs).toBe(25);
		expect(historyMeta(built)).toBe("cancelled · update customers · 25 ms");
	});

	// The code stays first — what stopped the run reads before what it
	// changed — and a death that applied no write reads as failures
	// always have.
	it("keeps a code-only meta for a death that applied no write", () => {
		const built = historyEntryFromRun({
			id: "run-25",
			sql: "select 1; select 2",
			at: 1_757_000_000_000,
			elapsedMs: 12,
			result: null,
			error: new DatabaseLaneError(
				"cancelled",
				"cancelled before statement 1 of 2",
				499,
				undefined,
				[],
			),
		});

		expect(built.writes).toBeUndefined();
		expect(historyMeta(built)).toBe("cancelled · 12 ms");
	});
});

describe("history labels", () => {
	it("labels a run by its statement, collapsed onto one line", () => {
		expect(queryLabel("select *\n  from customers\n where id = 1")).toBe(
			"select * from customers where id = 1",
		);
	});

	it("clips a long statement rather than letting the row grow", () => {
		const label = queryLabel(`select ${"column_name, ".repeat(40)}1`);

		expect(label).toHaveLength(72);
		expect(label.endsWith("…")).toBe(true);
	});

	it("reads a run's outcome without the caller formatting anything", () => {
		expect(historyMeta({ ...entry(), rowCount: 1, tookMs: 4.2 })).toBe(
			"1 row · 4 ms",
		);
		expect(historyMeta({ ...entry(), rowCount: 40, tookMs: 12.6 })).toBe(
			"40 rows · 13 ms",
		);
		expect(
			historyMeta({ ...entry(), errorCode: "timeout", tookMs: 10_000 }),
		).toBe("timeout · 10000 ms");
	});

	it("matches a needle against the sql and ignores case and padding", () => {
		expect(matchesNeedle("select * from CUSTOMERS", "  customers ")).toBe(true);
		expect(matchesNeedle("select * from customers", "invoices")).toBe(false);
		// An empty box shows everything rather than nothing.
		expect(matchesNeedle("anything", "   ")).toBe(true);
	});
});

describe("parseHistory", () => {
	it("answers an empty list for an absent key", () => {
		expect(parseHistory(null)).toEqual([]);
	});
});
