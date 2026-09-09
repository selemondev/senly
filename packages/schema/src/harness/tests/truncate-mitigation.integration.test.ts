/**
 * MySQL TRUNCATE enforcement for all-row delete guards.
 *
 * MySQL does not run row triggers for TRUNCATE. The trigger artifact therefore
 * creates an empty child table with a foreign key to each guarded table.
 * InnoDB rejects TRUNCATE while that inbound reference exists, even when the
 * caller has DROP. This test proves the enforcement and verifies that ordinary
 * reads, inserts, and mutation-guard errors remain unchanged.
 */

import type { Connection, RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateSQL } from "@/engine/generators/sql";
import {
	generateTriggers,
	MUTATION_GUARD_SQLSTATE,
} from "@/engine/generators/triggers";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, startMysql } from "@/harness/oracle/mysql";
import type { SchemaSpec } from "@/harness/spec";
import { materialize } from "@/harness/spec";

const skip = oracleUnavailableReason();

const APP_USER = "senly_app";
const APP_PASSWORD = "senly_app_pw";

/** An append-only table with no authored inbound foreign key. */
const LEDGER: SchemaSpec = {
	tables: [
		{
			key: "ledger_entries",
			name: "ledger_entries",
			columns: [
				{ property: "id", name: "id", type: "id" },
				{ property: "amount", name: "amount", type: "bigint", notNull: true },
			],
			checks: [],
			indexes: [],
			uniques: [],
			foreignKeys: [],
			guard: { kind: "immutable" },
		},
	],
};

let mysql: MysqlOracle;
let appConnection: Connection;

const asApp = async (sql: string): Promise<{ ok: boolean; code: string }> => {
	try {
		await appConnection.query(sql);
		return { ok: true, code: "" };
	} catch (error) {
		const mysqlError = error as { code?: string; sqlState?: string };
		return {
			ok: false,
			code: `${mysqlError.code ?? ""}/${mysqlError.sqlState ?? ""}`,
		};
	}
};

beforeAll(async () => {
	if (skip) return;
	mysql = await startMysql();

	const schema = materialize(LEDGER);
	const applied = await applyMysql(mysql, [
		...generateSQL({ dialect: "mysql", schema }).sql,
		...generateTriggers({ dialect: "mysql", schema }).sql,
	]);
	expect(applied.error?.message).toBeUndefined();

	// Include DROP to prove the generated foreign key, rather than the privilege
	// layer, refuses TRUNCATE.
	await mysql.connection.query(
		`create user '${APP_USER}'@'%' identified by '${APP_PASSWORD}'`,
	);
	await mysql.connection.query(
		`grant select, insert, update, delete, drop on harness.* to '${APP_USER}'@'%'`,
	);
	await mysql.connection.query("flush privileges");

	appConnection = await createConnection({
		host: "127.0.0.1",
		port: mysql.container.port,
		user: APP_USER,
		password: APP_PASSWORD,
		database: "harness",
	});
}, 300_000);

afterAll(async () => {
	await appConnection?.end().catch(() => {});
	await mysql?.teardown();
});

describe.skipIf(skip !== undefined)("MySQL TRUNCATE enforcement", () => {
	it("the guard rejects ordinary UPDATE and DELETE with ST001", async () => {
		expect(
			(await asApp("insert into ledger_entries (amount) values (100)")).ok,
		).toBe(true);

		const update = await asApp("update ledger_entries set amount = 1");
		const remove = await asApp("delete from ledger_entries");
		expect(update.ok, "immutable() must reject UPDATE").toBe(false);
		expect(update.code).toContain(MUTATION_GUARD_SQLSTATE);
		expect(remove.ok, "immutable() must reject DELETE").toBe(false);
		expect(remove.code).toContain(MUTATION_GUARD_SQLSTATE);
	}, 60_000);

	it("rejects TRUNCATE through the generated sentinel foreign key", async () => {
		const truncate = await asApp("truncate table ledger_entries");
		expect(truncate.ok, "TRUNCATE must be refused even with DROP").toBe(false);
		expect(truncate.code).toContain("ER_TRUNCATE_ILLEGAL_FK");

		const [rows] = await mysql.connection.query<RowDataPacket[]>(
			"select count(*) as n from ledger_entries",
		);
		expect(
			Number((rows[0] as { n: number } | undefined)?.n),
			"the immutable row must survive",
		).toBe(1);
	}, 60_000);

	it("the enforcement does not break legitimate use", async () => {
		expect(
			(await asApp("insert into ledger_entries (amount) values (300)")).ok,
			"INSERT must still work",
		).toBe(true);
		expect(
			(await asApp("select count(*) from ledger_entries")).ok,
			"SELECT must still work without DROP",
		).toBe(true);

		// And the guard still does its own job, unchanged.
		const update = await asApp("update ledger_entries set amount = 9");
		expect(update.code).toContain(MUTATION_GUARD_SQLSTATE);
	}, 60_000);
});
