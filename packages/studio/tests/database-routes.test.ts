// The lane is stubbed: SQL behaviour is proven in database-lane.test.ts, and this file covers the wire.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { createDatabaseLane } from "../src/lanes/database";
import type { DatabaseLane } from "../src/lanes/database";
import {
	DATABASE_LANE_BASE,
	databaseErrorSchema,
	encodeRowsQuery,
	QUERY_SQL_MAX_CHARS,
	queryResultSchema,
	ROWS_LIMIT_MAX,
	schemaSnapshotSchema,
} from "../src/lanes/database/contract";
import type {
	DatabaseErrorCode,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	StatementResult,
	WritePreview,
} from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { STUDIO_ACTOR } from "../src/lanes/domain/actor";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import type { RpcJournal } from "../src/server/journal";
import { createRpcJournal, journalPath } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const servers: Array<() => Promise<void>> = [];

afterEach(() => {
	laneState.failure = null;
	laneState.failureError = null;
	laneState.hold = null;
	laneState.cancelled.length = 0;
	laneState.seen.length = 0;
	laneState.result = null;
	laneSignals.clear();
});

const SNAPSHOT: SchemaSnapshot = {
	dialect: "postgres",
	tables: [
		{
			schema: "public",
			name: "customers",
			columns: [
				{
					name: "id",
					dataType: "uuid",
					nullable: false,
					isPrimaryKey: true,
					isUnique: true,
					hasDefault: false,
					defaultExpression: null,
					isGenerated: false,
					enumValues: null,
					maxLength: null,
					ordinal: 1,
				},
			],
			primaryKey: ["id"],
			foreignKeys: [],
			indexes: [],
			approximateRowCount: 7,
			senlyOwned: true,
		},
	],
	capturedAt: "2026-09-10T00:00:00.000Z",
	readOnly: true,
	// Any 32-hex value stands in for the md5; the real hash is checked against the lane below.
	schemaHash: "1f".repeat(16),
};

const PAGE: RowsPage = {
	table: "customers",
	schema: "public",
	columns: ["id"],
	rows: [["cus_1"]],
	limit: 50,
	offset: 0,
	tookMs: 1,
};

const COUNT: RowCount = {
	table: "customers",
	schema: "public",
	count: 7,
	tookMs: 1,
};

const laneState: {
	failure: DatabaseErrorCode | null;
	/** A full error to throw, for codes that carry a preview or partial results. */
	failureError: StudioDatabaseError | null;
	/** Parks `query` inside the run so a test can act while it is in flight. */
	hold: Promise<void> | null;
	cancelled: string[];
	seen: QueryRequest[];
	result: QueryResult | null;
} = {
	failure: null,
	failureError: null,
	hold: null,
	cancelled: [],
	seen: [],
	result: null,
};

// Tests wait on signals the stub lane resolves, not the clock: polling for the abandoned-run cancel failed about one run in three.
const laneSignals = new Map<string, PromiseWithResolvers<void>>();

const laneSignal = (subject: string): PromiseWithResolvers<void> => {
	const known = laneSignals.get(subject);
	if (known !== undefined) return known;
	const created = Promise.withResolvers<void>();
	laneSignals.set(subject, created);
	return created;
};

const announce = (subject: string): void => {
	laneSignal(subject).resolve();
};

/** No timeout on purpose: it fails to settle only when the call never comes, which is the bug under test. */
const reached = (subject: string): Promise<void> => laneSignal(subject).promise;

const answer = <T>(value: T): T => {
	if (laneState.failureError !== null) throw laneState.failureError;
	if (laneState.failure === null) return value;
	throw new StudioDatabaseError(
		laneState.failure,
		`stub failure: ${laneState.failure}`,
	);
};

const QUERY_RESULT: QueryResult = {
	statements: [
		{
			index: 0,
			startLine: 1,
			endLine: 1,
			sql: "select 1 as n",
			kind: "rows",
			columns: ["n"],
			columnTypes: [null],
			rows: [[1]],
			rowCount: 1,
			truncated: false,
			tookMs: 0.4,
		},
		{
			index: 1,
			startLine: 2,
			endLine: 2,
			sql: "select 2 as n",
			kind: "rows",
			columns: ["n"],
			columnTypes: [null],
			rows: [[2]],
			rowCount: 1,
			truncated: false,
			tookMs: 0.3,
		},
	],
	totalMs: 1.2,
};

const APPLIED_WRITE: StatementResult = {
	index: 1,
	startLine: 2,
	endLine: 2,
	sql: "update customers set name = 'x' where id = 1",
	kind: "write",
	write: { kind: "update", tables: ["customers"], applied: 1 },
	columns: [],
	columnTypes: [],
	rows: [],
	rowCount: 0,
	truncated: false,
	tookMs: 0.4,
};

const PARTIALS: StatementResult[] = [
	{
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "select 1 as n",
		kind: "rows",
		columns: ["n"],
		columnTypes: [null],
		rows: [[1]],
		rowCount: 1,
		truncated: false,
		tookMs: 0.2,
	},
	APPLIED_WRITE,
];

const WRITE_RESULT: QueryResult = {
	statements: [APPLIED_WRITE],
	totalMs: 0.6,
};

const PREVIEW: WritePreview = {
	statements: [
		{
			index: 1,
			kind: "update",
			tables: ["customers"],
			sql: "update customers set name = 'x' where id = 1",
		},
	],
	token: "0123456789abcdef0123456789abcdef",
	expiresAt: 1_767_225_600_000,
};

const stubLane: DatabaseLane = {
	schema: async () => answer(SNAPSHOT),
	rows: async (query: RowsQuery) => answer({ ...PAGE, offset: query.offset }),
	count: async () => answer(COUNT),
	query: async (request: QueryRequest) => {
		laneState.seen.push(request);
		announce(`start ${request.runId}`);
		await laneState.hold;
		// The default echoes the sql so a test can prove the parsed body reached the lane.
		const result =
			laneState.result === null
				? {
						...QUERY_RESULT,
						statements: QUERY_RESULT.statements.map((statement, index) =>
							index === 0 ? { ...statement, sql: request.sql } : statement,
						),
					}
				: laneState.result;
		return answer(result);
	},
	cancel: async (runId: string) => {
		laneState.cancelled.push(runId);
		announce(`cancel ${runId}`);
		// Never rejects, like the real cancel, or the connector's floating cancel on close would be an unhandled rejection.
		return { cancelled: runId === "run-live0001" };
	},
	refresh: async () => answer(SNAPSHOT),
	close: async () => undefined,
};

const boot = async (
	database?: DatabaseLane,
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "database-routes-test",
				nodeEnv: "development",
				readOnly: true,
			}),
			database,
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};

const laneBody = async (
	response: Response,
): Promise<{ code?: string; message?: string }> => {
	// SAFETY: the lane answers JSON; only the error envelope is read here.
	return (await response.json()) as { code?: string; message?: string };
};

describe("studio database routes", () => {
	let served: { url: string; token: string };
	let bare: { url: string; token: string };

	beforeAll(async () => {
		served = await boot(stubLane);
		bare = await boot();
	});

	it("requires the pairing token and an allowed origin", async () => {
		const anonymous = await fetch(`${served.url}${DATABASE_LANE_BASE}/schema`);
		expect(anonymous.status).toBe(401);

		const foreign = await fetch(`${served.url}${DATABASE_LANE_BASE}/schema`, {
			headers: {
				"x-studio-token": served.token,
				origin: "https://evil.example",
			},
		});
		expect(foreign.status).toBe(403);
	});

	it("serves the snapshot and echoes the allowlisted origin", async () => {
		const response = await fetch(`${served.url}${DATABASE_LANE_BASE}/schema`, {
			headers: {
				"x-studio-token": served.token,
				origin: "https://studio.senly.app",
			},
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
		);
		const snapshot = await response.json();
		expect(snapshot).toEqual(SNAPSHOT);
		// Parse through the contract: the 32-hex shape is what the console's drift guard binds to.
		expect(schemaSnapshotSchema.parse(snapshot).schemaHash).toMatch(
			/^[0-9a-f]{32}$/,
		);
	});

	it("reads the rows query through the contract's decoder", async () => {
		const query: RowsQuery = {
			table: "customers",
			schema: "public",
			limit: 25,
			offset: 50,
			sort: { column: "id", direction: "desc" },
			filters: [{ column: "id", operator: "contains", value: "cus_" }],
		};

		const rows = await fetch(
			`${served.url}${DATABASE_LANE_BASE}/rows?${encodeRowsQuery(query)}`,
			{ headers: { "x-studio-token": served.token } },
		);
		const count = await fetch(
			`${served.url}${DATABASE_LANE_BASE}/count?table=customers&schema=public`,
			{ headers: { "x-studio-token": served.token } },
		);

		expect(rows.status).toBe(200);
		// The decoded offset reached the lane, so the whole query did.
		expect(await rows.json()).toEqual({ ...PAGE, offset: 50 });
		expect(count.status).toBe(200);
		expect(await count.json()).toEqual(COUNT);
	});

	// An over-max `limit` is a 400 naming the constraint, not a silently shortened page.
	it("rejects an over-max limit as a query the contract cannot parse", async () => {
		const response = await fetch(
			`${served.url}${DATABASE_LANE_BASE}/rows?table=customers&limit=${ROWS_LIMIT_MAX + 1}`,
			{ headers: { "x-studio-token": served.token } },
		);

		expect(response.status).toBe(400);
		expect((await laneBody(response)).code).toBe("invalid_query");
	});

	it("maps lane error codes onto their statuses", async () => {
		const expected: Array<[DatabaseErrorCode, number]> = [
			["unknown_table", 400],
			["unknown_column", 400],
			["query_failed", 400],
			["timeout", 504],
			["no_sql_access", 501],
			["unsupported_dialect", 501],
		];

		for (const [code, status] of expected) {
			laneState.failure = code;
			const response = await fetch(
				`${served.url}${DATABASE_LANE_BASE}/schema`,
				{ headers: { "x-studio-token": served.token } },
			);
			expect(response.status).toBe(status);
			expect(await laneBody(response)).toEqual({
				code,
				message: `stub failure: ${code}`,
			});
		}
	});

	it("answers 501 when the connector has no database lane", async () => {
		const response = await fetch(`${bare.url}${DATABASE_LANE_BASE}/schema`, {
			headers: { "x-studio-token": bare.token },
		});

		expect(response.status).toBe(501);
		expect((await laneBody(response)).code).toBe("no_sql_access");
	});

	it("refuses anything but GET, and still 404s unknown lane paths", async () => {
		const posted = await fetch(`${served.url}${DATABASE_LANE_BASE}/rows`, {
			method: "POST",
			headers: { "x-studio-token": served.token },
		});
		const unknown = await fetch(`${served.url}${DATABASE_LANE_BASE}/nope`, {
			headers: { "x-studio-token": served.token },
		});

		expect((await laneBody(posted)).code).toBe("invalid_query");
		expect(unknown.status).toBe(404);
	});
});
describe("the schema hash the write handshake binds to", () => {
	/** Answers introspection with only the given tables, so the hash depends on nothing else. */
	const introspectingPool = (
		tables: Array<{ table_schema: string; table_name: string }>,
	) => {
		const query = async ({ text }: { text: string }) => {
			if (text.includes("transaction_timestamp")) {
				return { rows: [{ own: true }] };
			}
			if (text.includes("from information_schema.tables")) {
				return { rows: tables };
			}
			return { rows: [] };
		};
		return { connect: async () => ({ query, release: () => undefined }) };
	};

	it("hashes one snapshot source to one value across builds", async () => {
		// Captures are pinned a second apart, so only a hash that ignores `capturedAt` matches; the third uses the real clock.
		const pool = introspectingPool([
			{ table_schema: "public", table_name: "customers" },
		]);
		const firstLane = createDatabaseLane({ database: pool, readOnly: true });
		const secondLane = createDatabaseLane({ database: pool, readOnly: true });

		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-14T00:00:00.000Z"));
		const first = await firstLane.schema();
		vi.setSystemTime(new Date("2026-09-14T00:00:01.000Z"));
		const recaptured = await firstLane.refresh();
		vi.useRealTimers();
		const second = await secondLane.schema();

		expect(first.capturedAt).not.toBe(recaptured.capturedAt);
		expect(first.schemaHash).toMatch(/^[0-9a-f]{32}$/);
		expect(recaptured.schemaHash).toBe(first.schemaHash);
		expect(second.schemaHash).toBe(first.schemaHash);
	});

	it("moves when the schema the connector serves moves", async () => {
		const before = await createDatabaseLane({
			database: introspectingPool([
				{ table_schema: "public", table_name: "customers" },
			]),
			readOnly: true,
		}).schema();
		const after = await createDatabaseLane({
			database: introspectingPool([
				{ table_schema: "public", table_name: "customers" },
				{ table_schema: "public", table_name: "orders" },
			]),
			readOnly: true,
		}).schema();

		expect(after.schemaHash).toMatch(/^[0-9a-f]{32}$/);
		expect(after.schemaHash).not.toBe(before.schemaHash);
	});
});

describe("studio sql console routes", () => {
	let served: { url: string; token: string };

	beforeAll(async () => {
		served = await boot(stubLane);
	});

	// `init` goes first: spreading it last would replace the whole `headers` object, token included.
	const post = (path: string, body: unknown, init: RequestInit = {}) =>
		fetch(`${served.url}${DATABASE_LANE_BASE}${path}`, {
			...init,
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
				...init.headers,
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
		});

	it("requires the pairing token and an allowed origin", async () => {
		const anonymous = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			body: JSON.stringify({ sql: "select 1", runId: "run-abcdef12" }),
		});
		expect(anonymous.status).toBe(401);

		const foreign = await post(
			"/query",
			{ sql: "select 1", runId: "run-abcdef12" },
			{ headers: { origin: "https://evil.example" } },
		);
		expect(foreign.status).toBe(403);
		expect((await laneBody(foreign)).code).toBeUndefined();

		// The body is past the lane's 512 KiB cap, so a 401 proves the guard ran before reading it.
		const oversize = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sql: "s".repeat(600 * 1024),
				runId: "run-abcdef12",
			}),
		});
		expect(oversize.status).toBe(401);
	});

	it("answers POST only on the console routes, and still refuses POST on rows", async () => {
		const got = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			headers: { "x-studio-token": served.token },
		});
		expect(got.status).toBe(400);
		expect((await laneBody(got)).code).toBe("invalid_query");
		expect(got.headers.get("allow")).toBe("POST");

		const posted = await fetch(`${served.url}${DATABASE_LANE_BASE}/rows`, {
			method: "POST",
			headers: { "x-studio-token": served.token },
		});
		expect((await laneBody(posted)).code).toBe("invalid_query");
		expect(posted.headers.get("allow")).toBe("GET");
	});

	it("refuses a body past the database lane's limit", async () => {
		// Declared content-length, so the connector answers without reading it.
		const response = await post("/query", {
			runId: "run-abcdef12",
			sql: "s".repeat(600 * 1024),
		});

		expect(response.status).toBe(400);
		expect((await laneBody(response)).message).toContain("database lane");
	});

	it("rejects a body the contract cannot parse", async () => {
		const malformed = await post("/query", "{not json");
		expect(malformed.status).toBe(400);
		expect((await laneBody(malformed)).code).toBe("invalid_query");

		const short = await post("/query", { sql: "select 1", runId: "tiny" });
		expect(short.status).toBe(400);
		expect((await laneBody(short)).code).toBe("invalid_query");
	});

	// The 512 KiB cap is sized for 100,000 characters of worst-case UTF-8, so a document at the maximum must be accepted.
	it("accepts sql at the contract's maximum and refuses one past it", async () => {
		const atMax = await post("/query", {
			sql: "s".repeat(QUERY_SQL_MAX_CHARS),
			runId: "run-abcdef12",
		});
		expect(atMax.status).toBe(200);

		const overMax = await post("/query", {
			sql: "s".repeat(QUERY_SQL_MAX_CHARS + 1),
			runId: "run-abcdef12",
		});
		expect(overMax.status).toBe(400);
		expect((await laneBody(overMax)).code).toBe("invalid_query");
	});

	it("runs a two-statement document and answers the contract's result", async () => {
		const response = await post(
			"/query",
			{ sql: "select 1 as n;\nselect 2 as n", runId: "run-abcdef12" },
			{ headers: { origin: "https://studio.senly.app" } },
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
		);
		const body = queryResultSchema.parse(await response.json());
		expect(body.statements).toHaveLength(2);
		// The parsed body reached the lane, so the whole request did.
		expect(body.statements[0]?.sql).toBe("select 1 as n;\nselect 2 as n");
	});

	// The cancel listener must be on the response: the request emits `close` as soon as its body is read.
	it("cancels a run the client abandoned, and only that one", async () => {
		const kept = await post("/query", {
			sql: "select 1",
			runId: "run-kept0001",
		});
		expect(kept.status).toBe(200);
		expect(laneState.cancelled).not.toContain("run-kept0001");

		const held = Promise.withResolvers<void>();
		laneState.hold = held.promise;
		const controller = new AbortController();
		const dropped = post(
			"/query",
			{ sql: "select 1", runId: "run-dropped1" },
			{ signal: controller.signal },
		).catch(() => undefined);

		// Abort only once the run is in flight, so the cancel has something to reach.
		await reached("start run-dropped1");
		controller.abort();
		await reached("cancel run-dropped1");

		held.resolve();
		await dropped;
	});

	it("answers the cancel route from the lane's run map", async () => {
		const live = await post("/cancel", { runId: "run-live0001" });
		const gone = await post("/cancel", { runId: "run-dead0001" });

		expect(await live.json()).toEqual({ cancelled: true });
		expect(await gone.json()).toEqual({ cancelled: false });
	});

	it("maps the console error codes onto their statuses", async () => {
		const expected: Array<[DatabaseErrorCode, number]> = [
			["too_many_statements", 400],
			["write_statement", 403],
			// Permission, so reads keep running under `--read-only` while writes are refused before any handshake.
			["read_only_connector", 403],
			["cancelled", 499],
		];

		for (const [code, status] of expected) {
			laneState.failure = code;
			const response = await post("/query", {
				sql: "select 1",
				runId: "run-abcdef12",
			});
			expect(response.status).toBe(status);
			expect((await laneBody(response)).code).toBe(code);
		}
	});

	// Without the preview the confirm sheet has nothing to list and the write can't be confirmed.
	it("carries the preview on a confirmation_required refusal", async () => {
		laneState.failureError = new StudioDatabaseError(
			"confirmation_required",
			"this document writes; confirm it to run it.",
			null,
			PREVIEW,
		);

		const response = await post("/query", {
			sql: "update customers set name = 'x' where id = 1",
			runId: "run-abcdef12",
		});

		expect(response.status).toBe(409);
		expect(databaseErrorSchema.parse(await response.json()).preview).toEqual(
			PREVIEW,
		);
	});

	// A connector that dropped the token would turn every confirm into a fresh preview.
	it("forwards a confirmation token to the lane untouched", async () => {
		const token = "fedcba9876543210fedcba9876543210";
		const response = await post("/query", {
			sql: "update customers set name = 'x' where id = 1",
			runId: "run-abcdef12",
			confirmationToken: token,
		});

		expect(response.status).toBe(200);
		expect(laneState.seen.at(-1)?.confirmationToken).toBe(token);
	});

	// The reader needs to know which statements the instance kept.
	it("carries the partial results a dead run already applied", async () => {
		laneState.failureError = new StudioDatabaseError(
			"query_failed",
			"statement 2 of 2 failed.",
			null,
			null,
			PARTIALS,
		);

		const response = await post("/query", {
			sql: "select 1 as n;\nupdate customers set name = 'x' where id = 1",
			runId: "run-abcdef12",
		});

		expect(response.status).toBe(400);
		expect(databaseErrorSchema.parse(await response.json()).statements).toEqual(
			PARTIALS,
		);
	});
});

describe("studio sql console journal", () => {
	const bootJournaled = async (): Promise<{
		url: string;
		token: string;
		journal: RpcJournal;
		root: string;
	}> => {
		const root = await mkdtemp(join(tmpdir(), "studio-console-journal-"));
		const base = createRpcJournal({ root });
		// The abandoned-write line is written only once its run settles, so a bare `flush()` could race it.
		const journal: RpcJournal = {
			record: (entry) => {
				announce("journal line");
				base.record(entry);
			},
			flush: () => base.flush(),
		};
		const token = generatePairingToken();
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "database-routes-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				database: stubLane,
				journal,
			}),
		);
		servers.push(server.stop);
		return { url: server.url, token, journal, root };
	};

	// A journal per case, so a line count is a statement about that case.
	const journalLines = async (root: string): Promise<string[]> =>
		(await readFile(journalPath(root), "utf8"))
			.split("\n")
			.filter((line) => line !== "");

	it("records that a run happened, and never its sql", async () => {
		const served = await bootJournaled();

		const secret = "select * from customers where email = 'ada@example.com'";
		await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({ sql: secret, runId: "run-abcdef12" }),
		});
		await served.journal.flush();

		const lines = await journalLines(served.root);
		// An answered response emits both `finish` and `close`; one run must still be one line.
		expect(lines).toHaveLength(1);
		const entry = JSON.parse(lines[0] ?? "{}");

		expect(entry).toMatchObject({
			lane: "database",
			op: "database.query",
			method: "POST",
			path: `${DATABASE_LANE_BASE}/query`,
			outcome: "ok",
			status: 200,
		});
		// The line says a run happened and how it ended, never what it read.
		expect(lines.join("\n")).not.toContain("ada@example.com");
		expect(lines.join("\n")).not.toContain("select");
	});

	// `finish` never fires for a dropped socket, so without this an abandoned run would leave no journal entry.
	it("records a run the client abandoned, as cancelled", async () => {
		const served = await bootJournaled();
		const held = Promise.withResolvers<void>();
		laneState.hold = held.promise;

		const controller = new AbortController();
		const dropped = fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({ sql: "select 1", runId: "run-jrnl0001" }),
			signal: controller.signal,
		}).catch(() => undefined);

		// Drop it only once the run reached the lane; an entry for a request that never did proves nothing.
		await reached("start run-jrnl0001");
		controller.abort();
		await reached("cancel run-jrnl0001");
		held.resolve();
		await dropped;
		// The line is deferred until the run settles, so wait for it; a bare flush could return first.
		await reached("journal line");
		await served.journal.flush();

		const lines = await journalLines(served.root);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
			op: "database.query",
			path: `${DATABASE_LANE_BASE}/query`,
			// 499 is what the lane already answers for a cancelled run.
			status: 499,
			outcome: "error",
		});
	});

	it("counts the writes of a confirmed run that answered", async () => {
		const served = await bootJournaled();
		laneState.result = WRITE_RESULT;

		await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				sql: "update customers set name = 'x' where id = 1",
				runId: "run-write0001",
			}),
		});
		await served.journal.flush();

		const lines = await journalLines(served.root);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
			op: "database.query",
			status: 200,
			outcome: "ok",
			writeCount: 1,
		});
		// Only the count is recorded; the statement text stays out.
		expect(lines.join("\n")).not.toContain("update customers");
	});

	it("leaves a read run's line byte-identical to its pre-write shape", async () => {
		const served = await bootJournaled();

		await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({ sql: "select 1", runId: "run-read0001" }),
		});
		await served.journal.flush();

		const lines = await journalLines(served.root);
		expect(lines).toHaveLength(1);
		// Exact bytes, so a new field can't silently reach a reader's parse.
		const at = JSON.parse(lines[0] ?? "{}").at;
		expect(lines[0]).toBe(
			`{"at":${JSON.stringify(at)},"lane":"database",` +
				`"op":"database.query","actor":${JSON.stringify(STUDIO_ACTOR)},` +
				`"outcome":"ok","status":200,"method":"POST",` +
				`"path":${JSON.stringify(`${DATABASE_LANE_BASE}/query`)}}`,
		);
	});

	// The client stays connected for the 499 (cancel button, Esc), and the line records how much was applied.
	it("records how much a cancelled run it answered for had already applied", async () => {
		const served = await bootJournaled();
		laneState.failureError = new StudioDatabaseError(
			"cancelled",
			"the run was cancelled after statement 2 of 2.",
			null,
			null,
			PARTIALS,
		);

		const response = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				sql: "select 1 as n;\nupdate customers set name = 'x' where id = 1",
				runId: "run-applied001",
			}),
		});
		await served.journal.flush();

		// The answer carries the partials; the line counts only applied writes, not the read.
		expect(response.status).toBe(499);
		expect(databaseErrorSchema.parse(await response.json()).statements).toEqual(
			PARTIALS,
		);

		const lines = await journalLines(served.root);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
			op: "database.query",
			status: 499,
			outcome: "error",
			applied: 1,
		});
		expect(lines.join("\n")).not.toContain("update customers");
	});

	// `close` fires mid-run when the socket dies, so the hook waits for the run to settle before recording the applied count.
	it("journals the applied count of a run the client abandoned mid-document", async () => {
		const served = await bootJournaled();
		const held = Promise.withResolvers<void>();
		laneState.hold = held.promise;
		laneState.failureError = new StudioDatabaseError(
			"cancelled",
			"the run was cancelled after statement 2 of 2.",
			null,
			null,
			PARTIALS,
		);

		const controller = new AbortController();
		const dropped = fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				sql: "select 1 as n;\nupdate customers set name = 'x' where id = 1",
				runId: "run-applied002",
			}),
			signal: controller.signal,
		}).catch(() => undefined);

		// Release the hold only after the cancel lands, so the line is latched before the outcome exists.
		await reached("start run-applied002");
		controller.abort();
		await reached("cancel run-applied002");
		held.resolve();

		await dropped;
		// Wait for the deferred record, not the clock.
		await reached("journal line");
		await served.journal.flush();

		const lines = await journalLines(served.root);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
			op: "database.query",
			status: 499,
			outcome: "error",
			applied: 1,
		});
		expect(lines.join("\n")).not.toContain("update customers");
	});
});
