import { describe, expect, it } from "vitest";

import { openDatabase } from "../../src/commands/database";
import { CliError } from "../../src/core/errors";

const captureError = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
};

const ROW = { table_name: "customers" };

describe("openDatabase", () => {
	it("reads a pg Pool, using one client for withConnection", async () => {
		const log: string[] = [];
		const client = {
			query: async (sql: string) => {
				log.push(`client:${sql}`);
				return { rows: [ROW] };
			},
			release: () => log.push("release"),
		};
		const db = await openDatabase({
			connect: async () => client,
			query: async (sql: string, params: unknown[]) => {
				log.push(`pool:${sql}:${params.join(",")}`);
				return { rows: [ROW] };
			},
			end: async () => log.push("end"),
		});
		expect(db.dialect).toBe("postgres");
		expect(await db.query("select $1", [1])).toEqual({ rows: [ROW] });
		await db.withConnection(async (query) => {
			await query("begin");
			await query("commit");
		});
		await db.close();
		expect(log).toEqual([
			"pool:select $1:1",
			"client:begin",
			"client:commit",
			"release",
			"end",
		]);
	});

	it("reads a mysql2 callback pool through its promise() twin", async () => {
		const log: string[] = [];
		const promisePool = {
			query: async (sql: string) => {
				log.push(`pool:${sql}`);
				return sql.startsWith("select") ? [[ROW], []] : [{ affectedRows: 0 }];
			},
			getConnection: async () => ({
				query: async (sql: string) => {
					log.push(`conn:${sql}`);
					return [{ affectedRows: 0 }, undefined];
				},
				release: () => log.push("release"),
			}),
			end: async () => log.push("end"),
		};
		const db = await openDatabase({
			query: () => undefined,
			getConnection: () => undefined,
			promise: () => promisePool,
		});
		expect(db.dialect).toBe("mysql");
		expect(await db.query("select 1")).toEqual({ rows: [ROW] });
		expect(await db.query("create table t (id int)")).toEqual({ rows: [] });
		await db.withConnection((query) => query("set names utf8mb4"));
		await db.close();
		expect(log).toEqual([
			"pool:select 1",
			"pool:create table t (id int)",
			"conn:set names utf8mb4",
			"release",
			"end",
		]);
	});

	it("reads Kysely { db, type } through the driver connection", async () => {
		const sent: { sql: string; parameters: readonly unknown[] }[] = [];
		const connection = {
			executeQuery: async (query: {
				sql: string;
				parameters: readonly unknown[];
			}) => {
				sent.push({ sql: query.sql, parameters: query.parameters });
				return { rows: [ROW] };
			},
		};
		let destroyed = false;
		const db = await openDatabase({
			type: "mysql",
			db: {
				getExecutor: () => ({
					provideConnection: <T>(
						fn: (c: typeof connection) => Promise<T>,
					): Promise<T> => fn(connection),
				}),
				destroy: async () => {
					destroyed = true;
				},
			},
		});
		expect(db.dialect).toBe("mysql");
		expect(await db.query("select ?", ["x"])).toEqual({ rows: [ROW] });
		await db.close();
		expect(sent).toEqual([{ sql: "select ?", parameters: ["x"] }]);
		expect(destroyed).toBe(true);
	});

	it("reads a bare Kysely dialect by its adapter", async () => {
		const log: string[] = [];
		class PostgresAdapter {}
		const db = await openDatabase({
			createAdapter: () => new PostgresAdapter(),
			createDriver: () => ({
				init: async () => log.push("init"),
				acquireConnection: async () => ({
					executeQuery: async ({ sql }: { sql: string }) => {
						log.push(sql);
						return { rows: [] };
					},
				}),
				releaseConnection: async () => log.push("release"),
				destroy: async () => log.push("destroy"),
			}),
		});
		expect(db.dialect).toBe("postgres");
		await db.query("select 1");
		await db.close();
		expect(log).toEqual(["init", "select 1", "release", "destroy"]);
	});

	it("refuses shapes it can't read, naming the supported ones", async () => {
		for (const database of [
			{ nope: true },
			() => undefined,
			{ type: "sqlite", dialect: { createDriver: () => undefined } },
			"postgres://localhost",
		]) {
			const error = await captureError(
				openDatabase(database, "src/billing.ts"),
			);
			expect(error.reason).toBe("database_unsupported");
			expect(error.fix?.text).toContain("src/billing.ts");
			expect(error.fix?.text).toContain("a pg Pool, a mysql2 pool, or Kysely");
		}
	});

	it("says when there's no database at all", async () => {
		const error = await captureError(openDatabase(undefined, "src/billing.ts"));
		expect(error.reason).toBe("database_missing");
		expect(error.fix?.text).toContain("src/billing.ts");
		expect(error.exit).toBe(1);
	});
});
