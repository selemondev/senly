/**
 * The connector's three database routes: the guard applies before the lane
 * runs, the query string is parsed with the contract's own decoder, and every
 * lane error code lands on its documented status.
 *
 * The lane is stubbed here on purpose — the SQL behaviour is proven against
 * real postgres in `database-lane.test.ts`; this file is about the wire.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { DatabaseLane } from "../src/lanes/database";
import {
	DATABASE_LANE_BASE,
	encodeRowsQuery,
	ROWS_LIMIT_MAX,
} from "../src/lanes/database/contract";
import type {
	DatabaseErrorCode,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
} from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const servers: Array<() => Promise<void>> = [];

afterAll(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
});

afterEach(() => {
	laneState.failure = null;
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
const laneState: { failure: DatabaseErrorCode | null } = { failure: null };

const answer = <T>(value: T): T => {
	if (laneState.failure === null) return value;
	throw new StudioDatabaseError(
		laneState.failure,
		`stub failure: ${laneState.failure}`,
	);
};

const stubLane: DatabaseLane = {
	schema: async () => answer(SNAPSHOT),
	rows: async (query: RowsQuery) => answer({ ...PAGE, offset: query.offset }),
	count: async () => answer(COUNT),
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
		expect(await response.json()).toEqual(SNAPSHOT);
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
