/**
 * The connector's five database routes: the guard applies before the lane
 * runs, the query string is parsed with the contract's own decoder, the two
 * console routes read a body only after the guard and the method gate have
 * passed, and every lane error code lands on its documented status.
 *
 * The lane is stubbed here on purpose — the SQL behaviour is proven against
 * real postgres in `database-lane.test.ts`; this file is about the wire. The
 * one exception is the schema hash, whose stability is a property of what
 * the lane serves rather than of postgres, so it is pinned against a fake
 * introspection pass below.
 */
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
	// Any 32-hex value stands in for the lane's md5 on the wire; the real
	// computation is pinned against the lane itself, further down.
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

/**
 * One lane for the whole file, with a settable failure. The connectors below
 * stay up for the suite: booting and stopping a connector per test recycles
 * ports inside the narrow studio range, and fetch's keep-alive pool then
 * hands a later request a socket it opened against the stopped server —
 * undici reports that as UND_ERR_SOCKET.
 */
const laneState: {
	failure: DatabaseErrorCode | null;
	/**
	 * A whole error to throw as-is — the codes a bare `failure` cannot
	 * dress, i.e. the ones carrying a preview or partial results.
	 */
	failureError: StudioDatabaseError | null;
	/** Parks `query` inside the run so a test can act while it is in flight. */
	hold: Promise<void> | null;
	/** Every runId `cancel` was told to stop. */
	cancelled: string[];
	/** Every parsed request `query` received, oldest first. */
	seen: QueryRequest[];
	/** The result `query` answers, when a case needs one the fixture is not. */
	result: QueryResult | null;
} = {
	failure: null,
	failureError: null,
	hold: null,
	cancelled: [],
	seen: [],
	result: null,
};

/**
 * One-shot signals the stub lane resolves as it is called, so a test waits on
 * the connector's own work rather than on the clock or on event-loop turns.
 *
 * The abandoned-run case needs this: the cancel it waits for is triggered by a
 * socket tearing down, which happens whenever the kernel and the server get
 * round to it — later under a loaded suite than in a lone file. Polling turned
 * that into a race and the case failed about once per three full runs. A
 * promise the lane resolves has no such bound: it settles on the call itself.
 */
const laneSignals = new Map<string, PromiseWithResolvers<void>>();

const laneSignal = (subject: string): PromiseWithResolvers<void> => {
	const known = laneSignals.get(subject);
	if (known !== undefined) return known;
	const created = Promise.withResolvers<void>();
	laneSignals.set(subject, created);
	return created;
};

/** From inside the stub lane: the connector has just asked for `subject`. */
const announce = (subject: string): void => {
	laneSignal(subject).resolve();
};

/**
 * Await a lane call, whether or not it has already happened.
 *
 * Nothing here expires, and that is the point: this promise settles when the
 * connector makes the call, so the only way it does not settle is that the
 * call never comes — the bug the case exists to catch. Vitest's own test
 * timeout ends that run; load cannot.
 */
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
			rows: [[2]],
			rowCount: 1,
			truncated: false,
			tookMs: 0.3,
		},
	],
	totalMs: 1.2,
};

/** One applied write, as the second statement of a confirmed document. */
const APPLIED_WRITE: StatementResult = {
	index: 1,
	startLine: 2,
	endLine: 2,
	sql: "update customers set name = 'x' where id = 1",
	kind: "write",
	write: { kind: "update", tables: ["customers"], applied: 1 },
	columns: [],
	rows: [],
	rowCount: 0,
	truncated: false,
	tookMs: 0.4,
};

/** What a run that died after its only write reports as already applied. */
const PARTIALS: StatementResult[] = [
	{
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "select 1 as n",
		kind: "rows",
		columns: ["n"],
		rows: [[1]],
		rowCount: 1,
		truncated: false,
		tookMs: 0.2,
	},
	APPLIED_WRITE,
];

/** A whole confirmed write run's answer. */
const WRITE_RESULT: QueryResult = {
	statements: [APPLIED_WRITE],
	totalMs: 0.6,
};

/** The preview a `confirmation_required` refusal carries. */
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
		// A case-supplied result wins; the default echoes the sql back on the
		// first statement so a test can prove the parsed body reached the
		// lane.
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
		// Not `answer`: a cancel is not the run, and the real lane's cancel
		// cannot reject — an abandoned failing run still needs its cancel
		// answered, or the floating call the connector makes on close would
		// turn into an unhandled rejection.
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
		// Parsed through the contract, not just compared to the stub's
		// fixture: the 32-hex shape is the wire's promise, and it is what
		// the console's drift guard anchors a confirmation to.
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

	// An over-max `limit` is a client error, not a silently shortened page:
	// the 400 names the constraint instead of returning rows nobody asked for.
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
	/**
	 * A pool whose connection answers the lane's introspection pass with
	 * exactly the tables it was handed and nothing else: no columns, no
	 * indexes, no foreign keys, no estimates. The fence probe and the budget
	 * statements the executor sends around each read get the empty answer
	 * they ignore.
	 */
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
		// Two lanes over one shared source, plus the first lane's own
		// re-capture, must all name the same schema. The system clock is
		// pinned a second apart across the two captures — their
		// `capturedAt` values provably differ, so only a hash that leaves
		// the wall clock out can come out equal — and the third build
		// runs on the real clock, so the pin does not lean on the fake
		// one either.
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

	// `init` first: a caller's extra header is merged into the defaults below,
	// and spreading it last would replace the whole `headers` object — token
	// included — so every case would read as a 401.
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

		// The guard runs before a byte of body is read: this document is past
		// the lane's own 512 KiB cap, so a connector that buffered first would
		// answer 400 `invalid_query` about the size instead of 401.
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
		// The verb that would have worked, without reading a doc.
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

	// The lane's body cap exists so the contract's character maximum is
	// reachable: 100_000 characters is 512 KiB only in the worst UTF-8 case,
	// and a document at the maximum has to be answered, not refused.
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

	/**
	 * Losing the client cancels the run; answering it does not.
	 *
	 * Both halves matter, and the first version of this route got the first
	 * one wrong in the quietest possible way: it listened on the REQUEST, and
	 * an `IncomingMessage` has already emitted `close` by the time the body
	 * has been read — so the listener never fired and an abandoned run kept
	 * its statement on the server. Nothing else in this file can see that,
	 * because every other case lets the response finish.
	 */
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

		// Abort only once the run is genuinely in flight, so the cancel has
		// something to reach.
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
			// The lane's answer to a write document on a read-only connector:
			// permission, so the console's reads keep running under
			// `--read-only` while its writes are refused before any handshake.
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

	// The refusal the confirm sheet opens on: a preview lost between the
	// lane and the wire leaves the sheet nothing to list, and the write can
	// never be confirmed.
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

	// The resubmission is this same route with one field more; a connector
	// that dropped it would hand every confirm back as a fresh preview.
	it("forwards a confirmation token to the lane untouched", async () => {
		const token = "fedcba9876543210fedcba9876543210";
		const response = await post("/query", {
			sql: "update customers set name = 'x' where id = 1",
			runId: "run-abcdef12",
			confirmationToken: token,
		});

		expect(response.status).toBe(200);
		// The whole parsed request reached the lane, token included.
		expect(laneState.seen.at(-1)?.confirmationToken).toBe(token);
	});

	// A run that died mid-document answers with what it already did, so the
	// reader is not left to guess which statements the instance kept.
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
		// The abandoned-write case's line is written only once its run
		// settles, so a bare `flush()` can race the record itself; the
		// announcement gives that case the same wait-on-work every other
		// case has.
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
		// An answered response emits `finish` AND `close`, and both reach the
		// hook: one run is one line.
		expect(lines).toHaveLength(1);
		const entry = JSON.parse(lines[0] ?? "{}");

		// The op classifies through the existing path-based classifier.
		expect(entry).toMatchObject({
			lane: "database",
			op: "database.query",
			method: "POST",
			path: `${DATABASE_LANE_BASE}/query`,
			outcome: "ok",
			status: 200,
		});
		// The decision this phase took: a reader learns a run happened and how
		// it ended, and cannot reconstruct what it read.
		expect(lines.join("\n")).not.toContain("ada@example.com");
		expect(lines.join("\n")).not.toContain("select");
	});

	/**
	 * The entry a caller cannot decline.
	 *
	 * `finish` fires only once an answer has been fully written, so a client
	 * that starts a run and then drops its socket had its statement executed
	 * against the developer's database and left nothing behind — omission at
	 * the option of the party the journal exists to record, which is a
	 * different thing from an audit trail that occasionally misses. The run
	 * itself is already stopped on the same `close` this now records.
	 */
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

		// Drop it only once the run is genuinely in flight: an entry for a
		// request that never reached the lane proves nothing.
		await reached("start run-jrnl0001");
		controller.abort();
		await reached("cancel run-jrnl0001");
		held.resolve();
		await dropped;
		// The line is deferred until the run settles, so wait on the record
		// itself — a bare flush could return before the entry is queued.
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
		// The count is the whole fact recorded; the statement's text stays
		// out of the line, exactly as the read-era decision promised.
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
		// The exact bytes this route wrote before write progress existed —
		// same keys in the same order, optional fields absent — pinned so a
		// new field cannot arrive silently on a reader's parse.
		const at = JSON.parse(lines[0] ?? "{}").at;
		expect(lines[0]).toBe(
			`{"at":${JSON.stringify(at)},"lane":"database",` +
				`"op":"database.query","actor":${JSON.stringify(STUDIO_ACTOR)},` +
				`"outcome":"ok","status":200,"method":"POST",` +
				`"path":${JSON.stringify(`${DATABASE_LANE_BASE}/query`)}}`,
		);
	});

	// The write-side counterpart of the abandonment case above, on the half
	// where the client stays connected to receive the error — the cancel
	// button, Esc: the lane's 499 is answered, and the line says how much
	// of the document the instance had already kept when the run died.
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

		// The answer carries the partials themselves; the line carries their
		// count — one write applied, and the read in the partials does not
		// count.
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

	/**
	 * The half no answer reaches: the client is gone, so the journal line
	 * is the only record the run will ever get. `close` fires the moment
	 * the socket dies — mid-run, before the outcome exists — and a line
	 * latched there would read "applied nothing" even though the instance
	 * kept the write, which on an irreversible action is the one answer an
	 * audit trail must not guess at. The hook waits for the run to settle,
	 * so the 499 carries what was actually applied.
	 */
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

		// Abandon mid-document, and release the hold only once the cancel
		// the abandonment issued has landed — the line has to survive being
		// latched before the run's outcome exists.
		await reached("start run-applied002");
		controller.abort();
		await reached("cancel run-applied002");
		held.resolve();

		await dropped;
		// The deferred record, not the clock: the wait ends when the line is
		// handed to the journal, and flush settles everything behind it.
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
		// Counts only, still: the document's text never reaches the line.
		expect(lines.join("\n")).not.toContain("update customers");
	});
});
