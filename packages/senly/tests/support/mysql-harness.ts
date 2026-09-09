/**
 * Disposable MySQL harness for integration tests.
 *
 * Spins up a throwaway MySQL container (Docker) for live-dialect parity
 * checks — primarily the product-schema smoke test, which applies the DDL the
 * app's engine generates for MySQL and compares the resulting table set
 * against the registry.
 *
 * Unlike `pg-harness.ts`, this harness deliberately exposes only a raw
 * `mysql2` connection and a couple of DDL helpers: the Senly query-layer stack
 * is wired for Postgres (`drizzleAdapter` → `createInternalAdapter`), and there
 * is no MySQL business-stack twin. What MySQL contributes to parity is that its
 * dialect actually accepts and materialises the generated DDL — which is
 * exactly what this harness exists to prove.
 *
 * The image pin (mysql:9.7, the LTS track) matches every other pin site in the
 * repo; see `packages/schema/src/harness/oracle/docker.ts` for the reasoning.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import type { Connection, RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";

export const MYSQL_IMAGE = "mysql:9.7";

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 750;

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

const isDockerAvailable = (): boolean => {
	const result = spawnSync("docker", ["info"], { stdio: "ignore" });
	return result.status === 0;
};

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

const randomPort = (): number =>
	20_000 + (randomBytes(2).readUInt16BE(0) % 20_000);

/**
 * Skip-aware guard, mirroring `pg-harness.ts`. Returns the reason the harness
 * cannot run, or `null` when it can.
 */
export const integrationUnavailableReason = (): string | null =>
	isDockerAvailable() ? null : "Docker is not available";

/**
 * Expand a generated statement list into what the `mysql` client would send.
 *
 * `delimiter $$` / `delimiter ;` are client directives, not SQL: the
 * statements between them are MySQL trigger bodies terminated with `$$`, which
 * must reach the server as single statements with the `$$` stripped. Applied
 * here exactly as the shared oracle does for the same generated artifact.
 */
export const expandMysqlStatements = (
	statements: readonly string[],
): string[] => {
	const out: string[] = [];
	for (const statement of statements) {
		const trimmed = statement.trim();
		if (!trimmed || trimmed.startsWith("--")) continue;
		if (/^delimiter\s/i.test(trimmed)) continue;
		out.push(trimmed.endsWith("$$") ? trimmed.slice(0, -2).trim() : trimmed);
	}
	return out;
};

export interface MySQLHarness {
	/** mysql2 connection to the disposable database. */
	connection: Connection;
	/** Apply generated SQL statements, expanding DELIMITER regions first. */
	apply(statements: readonly string[]): Promise<void>;
	/** Stop the container and close the connection. */
	teardown(): Promise<void>;
}

export const createMySQLHarness = async (): Promise<MySQLHarness> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}

	const containerName = `senly-test-mysql-${process.pid}-${randomBytes(4).toString("hex")}`;
	const password = "senly";
	const database = "senly_test";
	const port = randomPort();

	docker([
		"run",
		"-d",
		"--name",
		containerName,
		"-e",
		`MYSQL_ROOT_PASSWORD=${password}`,
		"-e",
		`MYSQL_DATABASE=${database}`,
		"-p",
		`127.0.0.1:${port}:3306`,
		MYSQL_IMAGE,
	]);

	const removeContainer = () => {
		spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
	};

	const connect = () =>
		createConnection({
			host: "127.0.0.1",
			port,
			user: "root",
			password,
			database,
			multipleStatements: false,
			connectTimeout: 5_000,
		});

	try {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		let lastError: unknown;
		let connection: Connection | undefined;
		while (Date.now() < deadline) {
			let probe: Connection | undefined;
			try {
				probe = await connect();
				await probe.query("select 1");
				await probe.end();
				connection = await connect();
				break;
			} catch (error) {
				lastError = error;
				await probe?.end().catch(() => {});
				await sleep(READY_POLL_MS);
			}
		}
		if (!connection) {
			throw new Error(
				`MySQL container did not become ready within ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
			);
		}
		const readyConnection = connection;

		await readyConnection.query("set foreign_key_checks = 0");
		const [rows] = await readyConnection.query<
			(RowDataPacket & { table_name: string })[]
		>(
			`select table_name from information_schema.tables
        where table_schema = ? and table_type = 'BASE TABLE'`,
			[database],
		);
		for (const row of rows) {
			await readyConnection.query(`drop table if exists \`${row.table_name}\``);
		}
		await readyConnection.query("set foreign_key_checks = 1");

		const apply = async (statements: readonly string[]): Promise<void> => {
			for (const statement of expandMysqlStatements(statements)) {
				await readyConnection.query(statement);
			}
		};

		return {
			connection: readyConnection,
			apply,
			teardown: async () => {
				await readyConnection.end().catch(() => {});
				removeContainer();
			},
		};
	} catch (error) {
		removeContainer();
		throw error;
	}
};
