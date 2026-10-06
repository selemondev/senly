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
	/** The catalog's default expression text, as the database spells it. */
	default: string | null;
}

export interface LiveIndex {
	name: string;
	/** Key column names in key order; an expression part keeps its SQL text. */
	columns: string[];
	unique: boolean;
}

export interface LiveConstraint {
	name: string;
	kind: "primary-key" | "unique" | "foreign-key" | "check";
	/** A CHECK's expression as the catalog spells it; null for other kinds. */
	definition: string | null;
}

export interface LiveTable {
	name: string;
	columns: LiveColumn[];
	indexes: LiveIndex[];
	constraints: LiveConstraint[];
	/** Names of the triggers defined on this table. */
	triggers: string[];
}

/** A PostgreSQL enum type and its labels in sort order. */
export interface LiveEnum {
	name: string;
	labels: string[];
}

export interface LiveSchema {
	dialect: Dialect;
	/** The connection's current PostgreSQL schema or MySQL database, which unqualified DDL targets. */
	schema: string;
	tables: LiveTable[];
	/** Always empty on MySQL, where enum labels live in the column type. */
	enums: LiveEnum[];
}

export interface IntrospectInput {
	dialect: Dialect;
	query: QueryFn;
}

/** Reads the connection's current schema: base tables with their columns, indexes, constraints and triggers. */
export const introspect = async (
	input: IntrospectInput,
): Promise<LiveSchema> =>
	input.dialect === "postgres"
		? introspectPostgres(input.query)
		: introspectMysql(input.query);
