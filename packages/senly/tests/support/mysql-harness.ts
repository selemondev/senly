import { createHash, randomBytes } from "node:crypto";

import type {
	Connection,
	ConnectionOptions,
	Pool,
	RowDataPacket,
} from "mysql2/promise";
import { createConnection, createPool } from "mysql2/promise";

import { ensureSharedServer, isDockerAvailable } from "./docker-container";

const PINNED_MYSQL_VERSION = process.env.SENLY_TEST_MYSQL_VERSION;

export const MYSQL_IMAGE = `mysql:${PINNED_MYSQL_VERSION ?? "9.7"}`;

export const isTestedMysqlImage = (image: string): boolean =>
	PINNED_MYSQL_VERSION === undefined || image === MYSQL_IMAGE;

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 750;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

interface ProvisionedMySQL {
	host: string;
	port: number;
	user: string;
	password: string;
	database: string;
	release: () => Promise<void>;
}

const sharedServerUrl = (image: string): string | undefined => {
	const [repository, tag] = image.split(":");
	if (repository !== "mysql" || !tag) return undefined;
	return process.env[`SENLY_TEST_MYSQL_URL_${tag.replace(/\W/g, "_")}`];
};

const localSharedServerUrl = (image: string): string => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}
	const { host, port } = ensureSharedServer({
		image,
		containerPort: 3306,
		dataDir: "/var/lib/mysql",
		env: { MYSQL_ROOT_PASSWORD: "senly" },
		command: ["--max-connections=2000"],
	});
	return `mysql://root:senly@${host}:${port}`;
};

const connectWhenReady = async (
	options: ConnectionOptions,
): Promise<Connection> => {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const connection = await createConnection({
				...options,
				connectTimeout: 5_000,
			});
			await connection.query("select 1");
			return connection;
		} catch (error) {
			lastError = error;
			await sleep(READY_POLL_MS);
		}
	}
	throw new Error(
		`MySQL did not become ready within ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
	);
};

const createSharedServerMySQL = async (
	serverUrl: string,
): Promise<ProvisionedMySQL> => {
	const url = new URL(serverUrl);
	const server = {
		host: url.hostname,
		port: Number(url.port || 3306),
		user: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
	};
	const database = `senly_test_${process.pid}_${randomBytes(4).toString("hex")}`;
	const admin = await connectWhenReady(server);
	try {
		await admin.query(`create database \`${database}\``);
	} finally {
		await admin.end().catch(() => {});
	}
	return {
		...server,
		database,
		release: async () => {
			const dropper = await createConnection(server).catch(() => undefined);
			await dropper
				?.query(`drop database if exists \`${database}\``)
				.catch(() => {});
			await dropper?.end().catch(() => {});
		},
	};
};

export const integrationUnavailableReason = (): string | null =>
	sharedServerUrl(MYSQL_IMAGE) || isDockerAvailable()
		? null
		: "Docker is not available";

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

const FILLED_TABLES = "senly_cache_filled_tables";

type Row = RowDataPacket & Record<string, string>;

const ensureCachedDatabase = async (
	server: ConnectionOptions,
	statements: readonly string[],
): Promise<string> => {
	const cache = `senly_cache_${createHash("sha256")
		.update(statements.join("\n"))
		.digest("hex")
		.slice(0, 16)}`;
	const admin = await createConnection(server);
	try {
		const [[lock]] = await admin.query<Row[]>(
			"select get_lock(?, 600) as acquired",
			[cache],
		);
		if (Number(lock?.acquired) !== 1) {
			throw new Error(
				`Timed out waiting for another process to build ${cache}.`,
			);
		}
		const [ready] = await admin.query<Row[]>(
			"select 1 from information_schema.tables where table_schema = ? and table_name = ?",
			[cache, FILLED_TABLES],
		);
		if (ready.length > 0) return cache;
		await admin.query(`drop database if exists \`${cache}\``);
		await admin.query(`create database \`${cache}\``);
		await admin.query(`use \`${cache}\``);
		for (const statement of statements) await admin.query(statement);
		const [tables] = await admin.query<Row[]>(
			"select table_name as name from information_schema.tables where table_schema = ? and table_type = 'BASE TABLE'",
			[cache],
		);
		const [filled] =
			tables.length === 0
				? [[]]
				: await admin.query<Row[]>(
						tables
							.map(
								({ name }) =>
									`select '${name}' as name from dual where exists (select 1 from \`${name}\`)`,
							)
							.join(" union all "),
					);
		await admin.query(
			`create table \`${FILLED_TABLES}\` (name varchar(64) primary key)`,
		);
		if (filled.length > 0) {
			await admin.query(`insert into \`${FILLED_TABLES}\` (name) values ?`, [
				filled.map(({ name }) => [name]),
			]);
		}
		return cache;
	} finally {
		await admin.query("select release_lock(?)", [cache]).catch(() => {});
		await admin.end().catch(() => {});
	}
};

const copyDatabase = async (target: Connection, from: string) => {
	await target.query("set foreign_key_checks = 0");
	const [objects] = await target.query<Row[]>(
		`select table_name as name, table_type as type from information_schema.tables where table_schema = ? and table_name <> ?
		 union all select routine_name, routine_type from information_schema.routines where routine_schema = ?
		 union all select event_name, 'EVENT' from information_schema.events where event_schema = ?`,
		[from, FILLED_TABLES, from, from],
	);
	const unsupported = objects.find(({ type }) => type !== "BASE TABLE");
	if (unsupported) {
		throw new Error(
			`${from} holds the ${unsupported.type} ${unsupported.name}, which the copy does not recreate.`,
		);
	}
	for (const { name } of objects) {
		const [[created]] = await target.query<Row[]>(
			`show create table \`${from}\`.\`${name}\``,
		);
		await target.query(created?.["Create Table"] ?? "");
	}
	const [filled] = await target.query<Row[]>(
		`select name from \`${from}\`.\`${FILLED_TABLES}\``,
	);
	if (filled.length > 0) {
		const [columns] = await target.query<Row[]>(
			"select table_name as table_name, column_name as name from information_schema.columns where table_schema = ? and table_name in (?) and extra not like '%GENERATED%' order by ordinal_position",
			[from, filled.map(({ name }) => name)],
		);
		for (const { name: table } of filled) {
			const list = columns
				.filter((column) => column.table_name === table)
				.map((column) => `\`${column.name}\``)
				.join(", ");
			await target.query(
				`insert into \`${table}\` (${list}) select ${list} from \`${from}\`.\`${table}\``,
			);
		}
	}
	const [triggers] = await target.query<Row[]>(
		`select trigger_name as name, action_timing as timing, event_manipulation as event, event_object_table as table_name, action_statement as body, sql_mode as mode
		 from information_schema.triggers where trigger_schema = ?
		 order by event_object_table, action_timing, event_manipulation, action_order`,
		[from],
	);
	for (const trigger of triggers) {
		await target.query("set session sql_mode = ?", [trigger.mode]);
		await target.query(
			`create trigger \`${trigger.name}\` ${trigger.timing} ${trigger.event} on \`${trigger.table_name}\` for each row ${trigger.body}`,
		);
	}
};

export interface MySQLHarness {
	connection: Connection;
	connectionOptions: ConnectionOptions;
	pool: Pool;
	apply(statements: readonly string[]): Promise<void>;
	seed(statements: readonly string[]): Promise<void>;
	teardown(): Promise<void>;
}

export const createMySQLHarness = async (
	image: string = MYSQL_IMAGE,
): Promise<MySQLHarness> => {
	const { host, port, user, password, database, release } =
		await createSharedServerMySQL(
			sharedServerUrl(image) ?? localSharedServerUrl(image),
		);

	try {
		const readyConnection = await connectWhenReady({
			host,
			port,
			user,
			password,
			database,
			multipleStatements: false,
		});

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
			user,
			password,
			database,
		};
		const pool = createPool({ ...connectionOptions, connectionLimit: 20 });

		return {
			connection: readyConnection,
			connectionOptions,
			pool,
			apply,
			seed: async (statements) => {
				const cache = await ensureCachedDatabase(
					{ host, port, user, password },
					statements,
				);
				const target = await createConnection(connectionOptions);
				try {
					await copyDatabase(target, cache);
				} finally {
					await target.end().catch(() => {});
				}
			},
			teardown: async () => {
				await pool.end().catch(() => {});
				await readyConnection.end().catch(() => {});
				await release();
			},
		};
	} catch (error) {
		await release();
		throw error;
	}
};
