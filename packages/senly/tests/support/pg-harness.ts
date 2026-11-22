import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateTriggers } from "@senly/schema/engine";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, types as pgTypes } from "pg";
import type { QueryResult, QueryResultRow } from "pg";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { SENLY_SCHEMA_VERSION, senlySchema } from "@/core/db/schema";
import * as schema from "@/core/generated/drizzle/pg/schema";
import { attemptIntentParity, checkInvariants } from "@/core/invariants";
import type { PaymentIntentAttemptsRow } from "@/core/invariants";
import type {
	ParityAttemptSource,
	ParityIntentSource,
} from "@/core/payments/attempts/parity-snapshot";
import { paymentIntentAttemptsRow } from "@/core/payments/attempts/parity-snapshot";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

import { checkAtEveryCaseEnd } from "./case-invariants";
import { ensureSharedServer, isDockerAvailable } from "./docker-container";

const POSTGRES_IMAGE = "postgres:16-alpine";
const SHARED_SERVER_ENV = "SENLY_TEST_POSTGRES_URL";
const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 500;

export interface TestDatabase {
	connectionString: string;
	pool: Pool;
	stockPool: () => Pool;
	adapter: DBAdapter<SenlyOptions>;
	internalAdapter: InternalAdapter;
	reset: () => Promise<void>;
	unguardedQuery: <Row extends QueryResultRow = QueryResultRow>(
		tables: readonly string[],
		sql: string,
		params?: readonly unknown[],
	) => Promise<QueryResult<Row>>;
	createSiblingDatabase: (name: string) => Promise<string>;
	teardown: () => Promise<void>;
}

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = join(here, "schema.pg.sql");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForReady = async (connectionString: string): Promise<void> => {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		const probe = new Pool({
			connectionString,
			connectionTimeoutMillis: 1_000,
		});
		try {
			await probe.query("select 1");
			await probe.end();
			return;
		} catch (error) {
			lastError = error;
			await probe.end().catch(() => {});
			await sleep(READY_POLL_MS);
		}
	}
	throw new Error(
		`Postgres container did not become ready in ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
	);
};

interface ProvisionedDatabase {
	connectionString: string;
	release: () => Promise<void>;
}

const ATTEMPT_PARITY_SQL = `
select i.id, i.status, i.payment_provider, i.phone_number,
       i.provider_transaction_id, i.provider_metadata, i.last_error,
       i.dunning_attempt, i.status_checked_at, i.reconciliation_required_at,
       p.latest_attempt_id,
       json_agg(json_build_object(
         'id', a.id, 'status', a.status, 'provider', a.provider,
         'provider_reference', a.provider_reference,
         'payer_identifier', a.payer_identifier, 'last_error', a.last_error,
         'dunning_attempt', a.dunning_attempt, 'checked_at', a.checked_at,
         'reconciliation_required_at', a.reconciliation_required_at,
         'raw', a.raw
       ) order by a.id) as attempts
  from payment_attempts a
  join payment_intents i on i.id = a.payment_intent_id
  left join payment_intent_progress p on p.payment_intent_id = i.id
 group by i.id, p.latest_attempt_id
 order by i.id`;

type AttemptParityQueryRow = ParityIntentSource & {
	latest_attempt_id: string | null;
	attempts: ParityAttemptSource[];
};

export const assertAttemptParityAfterCase = (
	testName: string,
	paymentIntentAttempts: readonly PaymentIntentAttemptsRow[],
): void => {
	const findings = checkInvariants({ paymentIntentAttempts }, [
		attemptIntentParity,
	]);
	if (findings.length === 0) return;
	throw new Error(
		`Payment attempt parity failed after "${testName}":\n${findings
			.map(
				(finding) =>
					`  - ${finding.detail} ${JSON.stringify(finding.evidence)}`,
			)
			.join("\n")}`,
	);
};

const assertAttemptParity = async (pool: Pool, testName: string) => {
	const { rows } = await pool.query<AttemptParityQueryRow>(ATTEMPT_PARITY_SQL);
	assertAttemptParityAfterCase(
		testName,
		rows.map((row) =>
			paymentIntentAttemptsRow(row, row.latest_attempt_id, row.attempts),
		),
	);
};

const schemaStatements = (): string[] => [
	readFileSync(SCHEMA_SQL_PATH, "utf8"),
	generateTriggers({ dialect: "postgres", schema: senlySchema }).sql.join("\n"),
	"create table senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
	`insert into senly_migrations (id) values ('${SENLY_SCHEMA_VERSION}')`,
];

const applySchema = async (
	connectionString: string,
	statements: readonly string[],
): Promise<void> => {
	const pool = new Pool({ connectionString, max: 1 });
	try {
		for (const statement of statements) await pool.query(statement);
	} finally {
		await pool.end();
	}
};

const databaseUrl = (serverUrl: string, database: string): string => {
	const url = new URL(serverUrl);
	url.pathname = `/${database}`;
	return url.toString();
};

const localSharedServerUrl = (): string => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test database.");
	}
	const { host, port } = ensureSharedServer({
		image: POSTGRES_IMAGE,
		containerPort: 5432,
		dataDir: "/var/lib/postgresql/data",
		env: { POSTGRES_PASSWORD: "senly" },
		command: [
			"-c",
			"fsync=off",
			"-c",
			"synchronous_commit=off",
			"-c",
			"full_page_writes=off",
			"-c",
			"max_connections=1000",
		],
	});
	return `postgres://postgres:senly@${host}:${port}/postgres`;
};

const ensureSchemaTemplate = async (
	admin: Pool,
	serverUrl: string,
): Promise<string> => {
	const statements = schemaStatements();
	const digest = createHash("sha256")
		.update(statements.join("\n"))
		.digest("hex")
		.slice(0, 16);
	const template = `senly_template_${digest}`;
	const client = await admin.connect();
	try {
		await client.query("select pg_advisory_lock(hashtext($1))", [template]);
		const existing = await client.query(
			"select 1 from pg_database where datname = $1",
			[template],
		);
		if (existing.rowCount === 0) {
			const building = `${template}_${randomBytes(4).toString("hex")}`;
			await client.query(`create database "${building}"`);
			try {
				await applySchema(databaseUrl(serverUrl, building), statements);
				await client.query(
					`alter database "${building}" rename to "${template}"`,
				);
			} catch (error) {
				await client
					.query(`drop database if exists "${building}" with (force)`)
					.catch(() => {});
				throw error;
			}
		}
	} finally {
		await client
			.query("select pg_advisory_unlock(hashtext($1))", [template])
			.catch(() => {});
		client.release();
	}
	return template;
};

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
};

let orphansDropped = false;

const dropDatabasesOfDeadProcesses = async (admin: Pool): Promise<void> => {
	if (orphansDropped) return;
	orphansDropped = true;
	const { rows } = await admin.query<{ datname: string; pid: string }>(
		"select datname, substring(datname from '_(\\d+)_[0-9a-f]{8}$') as pid from pg_database where datname ~ '_\\d+_[0-9a-f]{8}$'",
	);
	for (const { datname, pid } of rows) {
		if (isAlive(Number(pid))) continue;
		await admin
			.query(`drop database if exists "${datname}" with (force)`)
			.catch(() => {});
	}
};

const createSharedServerDatabase = async (
	serverUrl: string,
): Promise<ProvisionedDatabase> => {
	await waitForReady(serverUrl);
	const admin = new Pool({ connectionString: serverUrl, max: 2 });
	try {
		await dropDatabasesOfDeadProcesses(admin);
		const template = await ensureSchemaTemplate(admin, serverUrl);
		const database = `senly_test_${process.pid}_${randomBytes(4).toString("hex")}`;
		await admin.query(`create database "${database}" template "${template}"`);
		return {
			connectionString: databaseUrl(serverUrl, database),
			release: async () => {
				await admin
					.query(`drop database if exists "${database}"`)
					.catch(() => {});
				await admin.end().catch(() => {});
			},
		};
	} catch (error) {
		await admin.end().catch(() => {});
		throw error;
	}
};

export const integrationUnavailableReason = (): string | null =>
	process.env[SHARED_SERVER_ENV] || isDockerAvailable()
		? null
		: "Docker is not available";

export const createTestDatabase = async ({
	caseInvariants = true,
}: { caseInvariants?: boolean } = {}): Promise<TestDatabase> => {
	const sharedServerUrl =
		process.env[SHARED_SERVER_ENV] ?? localSharedServerUrl();
	const { connectionString, release } =
		await createSharedServerDatabase(sharedServerUrl);

	try {
		const pool = new Pool({
			connectionString,
			max: 10,
			types: {
				getTypeParser: ((oid: number, format?: "text" | "binary") =>
					oid === pgTypes.builtins.INT8
						? Number
						: pgTypes.getTypeParser(
								oid,
								format as "text",
							)) as typeof pgTypes.getTypeParser,
			},
		});
		const db = drizzle(pool, { schema });
		const adapterFactory = drizzleAdapter(db, {
			provider: "pg",
			schema,
			transaction: true,
		});
		const options = { version: "2026-08-27" } as unknown as SenlyOptions;
		const adapter = adapterFactory(options) as DBAdapter<SenlyOptions>;
		const internalAdapter = createInternalAdapter(adapter, {
			licenseKeySecret: "pg-harness-instance-secret-0123456789abcdef",
		});

		const reset = async () => {
			const { rows: tableRows } = await pool.query<{ tablename: string }>(
				"select tablename from pg_tables where schemaname = 'public' and tablename <> 'senly_migrations'",
			);
			if (tableRows.length === 0) return;
			const { rows: triggerRows } = await pool.query<{
				table_name: string;
				trigger_name: string;
			}>(
				`select c.relname as table_name, t.tgname as trigger_name
				 from pg_trigger t
				 join pg_class c on c.oid = t.tgrelid
				 join pg_namespace n on n.oid = c.relnamespace
				 where n.nspname = 'public' and not t.tgisinternal`,
			);
			const tables = tableRows.map((row) => `"${row.tablename}"`).join(", ");
			const alter = (action: string) =>
				triggerRows
					.map(
						(row) =>
							`alter table "${row.table_name}" ${action} trigger "${row.trigger_name}";`,
					)
					.join("\n");
			await pool.query(
				`${alter("disable")}\ntruncate table ${tables} restart identity cascade;\n${alter("enable always")}`,
			);
		};

		const unguardedQuery: TestDatabase["unguardedQuery"] = async (
			tables,
			sql,
			params,
		) => {
			const client = await pool.connect();
			try {
				await client.query("begin");
				const { rows } = await client.query<{
					table_name: string;
					trigger_name: string;
				}>(
					`select c.relname as table_name, t.tgname as trigger_name
					 from pg_trigger t
					 join pg_class c on c.oid = t.tgrelid
					 join pg_namespace n on n.oid = c.relnamespace
					 where n.nspname = 'public' and not t.tgisinternal and c.relname = any($1)`,
					[[...tables]],
				);
				const alter = (action: string) =>
					rows
						.map(
							(row) =>
								`alter table "${row.table_name}" ${action} trigger "${row.trigger_name}";`,
						)
						.join("\n");
				if (rows.length > 0) await client.query(alter("disable"));
				const result = await client.query(
					sql,
					params ? [...params] : undefined,
				);
				if (rows.length > 0) await client.query(alter("enable always"));
				await client.query("commit");
				return result;
			} catch (error) {
				await client.query("rollback").catch(() => {});
				throw error;
			} finally {
				client.release();
			}
		};

		const stockPools: Pool[] = [];
		const stockPool = () => {
			const created = new Pool({ connectionString, max: 10 });
			stockPools.push(created);
			return created;
		};

		const stopCaseInvariants = caseInvariants
			? checkAtEveryCaseEnd((testName) => assertAttemptParity(pool, testName))
			: () => {};

		const siblings: string[] = [];
		const createSiblingDatabase = async (name: string) => {
			const database = `${name}_${process.pid}_${randomBytes(4).toString("hex")}`;
			await pool.query(`create database "${database}"`);
			siblings.push(database);
			return databaseUrl(connectionString, database);
		};

		const teardown = async () => {
			stopCaseInvariants();
			await Promise.all(
				stockPools.map((created) => created.end().catch(() => {})),
			);
			for (const database of siblings) {
				await pool
					.query(`drop database if exists "${database}"`)
					.catch(() => {});
			}
			await pool.end().catch(() => {});
			await release();
		};

		return {
			connectionString,
			pool,
			stockPool,
			adapter,
			internalAdapter,
			reset,
			unguardedQuery,
			createSiblingDatabase,
			teardown,
		};
	} catch (error) {
		await release();
		throw error;
	}
};
