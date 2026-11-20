import type {
	Connection,
	ConnectionOptions,
	Pool,
	RowDataPacket,
} from "mysql2/promise";
import { createConnection, createPool } from "mysql2/promise";

import { isDockerAvailable, startTestContainer } from "./docker-container";

export const MYSQL_IMAGE = "mysql:9.7";

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 750;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export const integrationUnavailableReason = (): string | null =>
	isDockerAvailable() ? null : "Docker is not available";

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
	connection: Connection;
	connectionOptions: ConnectionOptions;
	pool: Pool;
	apply(statements: readonly string[]): Promise<void>;
	teardown(): Promise<void>;
}

export const createMySQLHarness = async (
	image: string = MYSQL_IMAGE,
): Promise<MySQLHarness> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}

	const password = "senly";
	const database = "senly_test";
	const {
		host,
		port,
		remove: removeContainer,
	} = startTestContainer({
		prefix: "senly-test-mysql",
		image,
		containerPort: 3306,
		env: { MYSQL_ROOT_PASSWORD: password, MYSQL_DATABASE: database },
	});

	const connect = () =>
		createConnection({
			host,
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

		const connectionOptions: ConnectionOptions = {
			host,
			port,
			user: "root",
			password,
			database,
		};
		const pool = createPool({ ...connectionOptions, connectionLimit: 20 });

		return {
			connection: readyConnection,
			connectionOptions,
			pool,
			apply,
			teardown: async () => {
				await pool.end().catch(() => {});
				await readyConnection.end().catch(() => {});
				removeContainer();
			},
		};
	} catch (error) {
		removeContainer();
		throw error;
	}
};
