import { SenlyError } from "@senly/errors";
import type { SchemaInput } from "@senly/schema/engine";
import type * as DrizzleMySql from "drizzle-orm/mysql2";

import {
	importOptionalPackage,
	importPeer,
} from "../../utils/optional-package";
import type { DatabaseRuntime, DrizzleSchemaSource } from "./database-runtime";
import type { SchemaIR } from "./drizzle-ir";
import { createDrizzleRuntime } from "./drizzle-runtime";

/** STRUCTURAL: a native `mysql2` pool typed by shape, so `mysql2` is needed only when a MySQL runtime is built. */
export interface MySqlPool {
	getConnection: (...args: never[]) => unknown;
	end: (...args: never[]) => unknown;
}

export interface MySqlRuntimeOptions {
	schema?: DrizzleSchemaSource;

	portableSchema?: SchemaIR | SchemaInput;
}

interface MySqlSessionRow {
	sql_mode?: string;
	time_zone?: string;
}

interface MySqlCoreConnection {
	query(
		sql: string,
		callback: (error: Error | null, rows?: MySqlSessionRow[]) => void,
	): void;
	release(): void;
	stream: { destroy(error: Error): void };
}

interface MySqlCorePool {
	config?: { resetOnRelease?: boolean };
	_allConnections?: {
		readonly length: number;
		get(index: number): MySqlCoreConnection;
	};
	on(
		event: "connection" | "acquire",
		listener: (connection: MySqlCoreConnection) => void,
	): void;
	getConnection(
		callback: (
			error: Error | null,
			connection: MySqlCoreConnection | undefined,
		) => void,
	): void;
}

const MYSQL_SQL_MODES = [
	"ONLY_FULL_GROUP_BY",
	"STRICT_ALL_TABLES",
	"NO_ZERO_IN_DATE",
	"NO_ZERO_DATE",
	"ERROR_FOR_DIVISION_BY_ZERO",
	"NO_ENGINE_SUBSTITUTION",
];
const MYSQL_TIME_ZONE = "+00:00";
// Leaving out NO_BACKSLASH_ESCAPES, which the migration session sets, keeps mysql2's backslash parameter escaping safe at the cost of a second sql_mode list.
const MYSQL_SESSION_SQL = `set session sql_mode = '${MYSQL_SQL_MODES.join(",")}', session time_zone = '${MYSQL_TIME_ZONE}'`;

const preparedConnections = new WeakSet<MySqlCoreConnection>();
const preparedPools = new WeakSet<MySqlCorePool>();

const applySession = (connection: MySqlCoreConnection): void => {
	connection.query(MYSQL_SESSION_SQL, (error) => {
		if (error) connection.stream.destroy(error);
	});
};

const prepareSession = (connection: MySqlCoreConnection): void => {
	if (preparedConnections.has(connection)) return;
	preparedConnections.add(connection);
	applySession(connection);
};

const readSession = (
	connection: MySqlCoreConnection,
): Promise<MySqlSessionRow> => {
	const { promise, resolve, reject } = Promise.withResolvers<MySqlSessionRow>();
	connection.query(
		"select @@session.sql_mode as sql_mode, @@session.time_zone as time_zone",
		(error, rows) => {
			if (error) reject(error);
			else resolve(rows?.[0] ?? {});
		},
	);
	return promise;
};

const readPoolSession = (pool: MySqlCorePool): Promise<MySqlSessionRow> => {
	const { promise, resolve, reject } = Promise.withResolvers<MySqlSessionRow>();
	pool.getConnection((acquireError, connection) => {
		if (acquireError || !connection) {
			reject(acquireError ?? new Error("mysql2 returned no connection"));
			return;
		}
		readSession(connection)
			.then(resolve, reject)
			.finally(() => connection.release());
	});
	return promise;
};

const refuseSession = (reason: string, cause?: Error): SenlyError =>
	new SenlyError(
		`Senly needs strict SQL mode and the UTC time zone on every MySQL connection, and ${reason}. Senly did not start.`,
		{ cause },
	);

const verifySession = async (
	read: () => Promise<MySqlSessionRow>,
): Promise<void> => {
	let session: MySqlSessionRow;
	try {
		session = await read();
	} catch (error) {
		const failure = error instanceof Error ? error : new Error(String(error));
		throw refuseSession(
			`reading the session settings back failed: ${failure.message}`,
			failure,
		);
	}
	const modes = new Set((session.sql_mode ?? "").split(","));
	const missingModes = MYSQL_SQL_MODES.filter((mode) => !modes.has(mode));
	if (missingModes.length > 0 || session.time_zone !== MYSQL_TIME_ZONE) {
		throw refuseSession(
			`the connection reads back sql_mode '${session.sql_mode ?? ""}' and time_zone '${session.time_zone ?? ""}' after Senly set sql_mode '${MYSQL_SQL_MODES.join(",")}' and time_zone '${MYSQL_TIME_ZONE}'; check that the database server or proxy keeps session variables`,
		);
	}
};

type MySqlPoolClient = MySqlPool &
	Partial<MySqlCorePool> &
	Partial<MySqlCoreConnection> & {
		pool?: MySqlCorePool;
		connection?: MySqlCoreConnection;
	};

export const createMySqlRuntime = async (
	pool: MySqlPool,
	options: MySqlRuntimeOptions = {},
): Promise<DatabaseRuntime> => {
	const { drizzle } = await importOptionalPackage(
		"mysql2",
		"The MySQL database runtime",
		() => importPeer<typeof DrizzleMySql>("drizzle-orm/mysql2"),
	);
	// SAFETY: mysql2 pools and connections are read only through the optional wrapper and core driver fields named on MySqlPoolClient.
	const client = pool as MySqlPoolClient;
	if (client.getConnection instanceof Function) {
		// SAFETY: a mysql2/promise pool wraps its callback pool in `pool`; a mysql2 callback pool is that callback pool itself.
		const corePool = client.pool ?? (client as MySqlCorePool);
		if (corePool.config?.resetOnRelease) {
			throw refuseSession(
				"the mysql2 pool option resetOnRelease clears both settings after each query; remove resetOnRelease from createPool",
			);
		}
		if (!preparedPools.has(corePool)) {
			preparedPools.add(corePool);
			corePool.on("connection", prepareSession);
			corePool.on("acquire", prepareSession);
			const existing = corePool._allConnections;
			for (let index = 0; index < (existing?.length ?? 0); index++) {
				const connection = existing?.get(index);
				if (connection) prepareSession(connection);
			}
		}
		await verifySession(() => readPoolSession(corePool));
	} else {
		// SAFETY: a mysql2/promise connection wraps its callback connection in `connection`; a mysql2 callback connection is that connection itself.
		const connection = client.connection ?? (client as MySqlCoreConnection);
		applySession(connection);
		await verifySession(() => readSession(connection));
	}
	// SAFETY: mysql2 pool satisfies Drizzle's mysql2 client contract; MySqlPool avoids a hard mysql2 type import.
	const db = drizzle({ client: pool as never });
	return createDrizzleRuntime(db, {
		provider: "mysql",
		schema: options.schema,
		portableSchema: options.portableSchema,
	});
};
