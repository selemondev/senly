import type { Dialect } from "../ir.js";
import { introspectMysql } from "./mysql.js";
import { introspectPostgres } from "./postgres.js";

/** Runs one catalog query; PostgreSQL params are `$1`-style, MySQL params `?`-style. */
export type QueryFn = (
	sql: string,
	params?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

export interface LiveColumn {
	name: string;
	/** Lowercase catalog type, e.g. `character varying(64)` on PostgreSQL or `varchar(64)` on MySQL. */
	type: string;
	nullable: boolean;
	default: string | null;
}

export interface LiveIndex {
	name: string;
	/** Key column names in key order; an expression part keeps its SQL text. */
	columns: string[];
	unique: boolean;
}

export interface LiveTable {
	name: string;
	columns: LiveColumn[];
	indexes: LiveIndex[];
}

export interface LiveSchema {
	dialect: Dialect;
	tables: LiveTable[];
}

export interface IntrospectInput {
	dialect: Dialect;
	query: QueryFn;
	/** PostgreSQL schema or MySQL database; defaults to the connection's current one. */
	schema?: string;
}

/** Reads base tables, their columns and their indexes from the live catalog. */
export const introspect = async (
	input: IntrospectInput,
): Promise<LiveSchema> => ({
	dialect: input.dialect,
	tables:
		input.dialect === "postgres"
			? await introspectPostgres(input.query, input.schema)
			: await introspectMysql(input.query, input.schema),
});
