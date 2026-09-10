/**
 * The connector's three database routes: the guard applies before the lane
 * runs, the query string is parsed with the contract's own decoder, and every
 * lane error code lands on its documented status.
 *
 * The lane is stubbed here on purpose — the SQL behaviour is proven against
 * real postgres in `database-lane.test.ts`; this file is about the wire.
 */
import { afterEach, describe, expect, it } from "vitest";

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
import { pickFreePort } from "../src/server/ports";
import { generatePairingToken } from "../src/server/security";

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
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
	limitClamped: false,
	tookMs: 1,
};

const COUNT: RowCount = {
	table: "customers",
	schema: "public",
	count: 7,
	tookMs: 1,
};

/** A lane that answers from canned data, or fails with the code under test. */
const stubLane = (failure?: DatabaseErrorCode): DatabaseLane => {
	const fail = (): never => {
		throw new StudioDatabaseError(
			// SAFETY: only reached when `failure` is set; the outer guards below
			// return the canned payloads otherwise.
			failure as DatabaseErrorCode,
			`stub failure: ${failure}`,
		);
	};
	return {
		schema: async () => (failure === undefined ? SNAPSHOT : fail()),
		rows: async (query: RowsQuery) =>
			failure === undefined ? { ...PAGE, offset: query.offset } : fail(),
		count: async () => (failure === undefined ? COUNT : fail()),
		refresh: async () => (failure === undefined ? SNAPSHOT : fail()),
		close: async () => undefined,
	};
};

const boot = async (
	database?: DatabaseLane,
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const port = await pickFreePort();
	const server = await startStudioConnector({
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
	});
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
	it("requires the pairing token and an allowed origin", async () => {
		const { url, token } = await boot(stubLane());

		const anonymous = await fetch(`${url}${DATABASE_LANE_BASE}/schema`);
		expect(anonymous.status).toBe(401);

		const foreign = await fetch(`${url}${DATABASE_LANE_BASE}/schema`, {
			headers: { "x-studio-token": token, origin: "https://evil.example" },
		});
		expect(foreign.status).toBe(403);
	});

	it("serves the snapshot and echoes the allowlisted origin", async () => {
		const { url, token } = await boot(stubLane());

		const response = await fetch(`${url}${DATABASE_LANE_BASE}/schema`, {
			headers: {
				"x-studio-token": token,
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
		const { url, token } = await boot(stubLane());
		const query: RowsQuery = {
			table: "customers",
			schema: "public",
			limit: 25,
			offset: 50,
			sort: { column: "id", direction: "desc" },
			filters: [{ column: "id", operator: "contains", value: "cus_" }],
		};

		const rows = await fetch(
			`${url}${DATABASE_LANE_BASE}/rows?${encodeRowsQuery(query)}`,
			{ headers: { "x-studio-token": token } },
		);
		const count = await fetch(
			`${url}${DATABASE_LANE_BASE}/count?table=customers&schema=public`,
			{ headers: { "x-studio-token": token } },
		);

		expect(rows.status).toBe(200);
		// The decoded offset reached the lane, so the whole query did.
		expect(await rows.json()).toEqual({ ...PAGE, offset: 50 });
		expect(count.status).toBe(200);
		expect(await count.json()).toEqual(COUNT);
	});

	it("rejects a query the contract cannot parse", async () => {
		const { url, token } = await boot(stubLane());

		const response = await fetch(
			`${url}${DATABASE_LANE_BASE}/rows?table=customers&limit=${ROWS_LIMIT_MAX + 1}`,
			{ headers: { "x-studio-token": token } },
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
			const { url, token } = await boot(stubLane(code));
			const response = await fetch(`${url}${DATABASE_LANE_BASE}/schema`, {
				headers: { "x-studio-token": token },
			});
			expect(response.status).toBe(status);
			expect(await laneBody(response)).toEqual({
				code,
				message: `stub failure: ${code}`,
			});
		}
	});

	it("answers 501 when the connector has no database lane", async () => {
		const { url, token } = await boot();

		const response = await fetch(`${url}${DATABASE_LANE_BASE}/schema`, {
			headers: { "x-studio-token": token },
		});

		expect(response.status).toBe(501);
		expect((await laneBody(response)).code).toBe("no_sql_access");
	});

	it("refuses anything but GET, and still 404s unknown lane paths", async () => {
		const { url, token } = await boot(stubLane());

		const posted = await fetch(`${url}${DATABASE_LANE_BASE}/rows`, {
			method: "POST",
			headers: { "x-studio-token": token },
		});
		const unknown = await fetch(`${url}${DATABASE_LANE_BASE}/nope`, {
			headers: { "x-studio-token": token },
		});

		expect((await laneBody(posted)).code).toBe("invalid_query");
		expect(unknown.status).toBe(404);
	});
});
