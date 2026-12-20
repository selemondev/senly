import type { Dialect, ReferentialAction } from "../ir.js";
import { introspectMysql } from "./mysql.js";
import { introspectPostgres } from "./postgres.js";

export type QueryValue =
	| string
	| number
	| bigint
	| boolean
	| null
	| undefined
	| Date
	| Uint8Array
	| readonly QueryValue[]
	| { readonly [key: string]: QueryValue };

export type QueryRow = Record<string, QueryValue>;

/** Runs one catalog query; PostgreSQL params are `$1`-style, MySQL params `?`-style. */
export type QueryFn = (
	sql: string,
	params?: unknown[],
) => Promise<{ rows: QueryRow[] }>;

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
	predicate?: string;
}

/** A foreign key as enforced; actions use `ReferentialAction`'s spelling. */
export interface LiveForeignKey {
	columns: string[];
	referencedTable: string;
	referencedColumns: string[];
	/** On MySQL a Senly emulation trigger's action wins over the NO ACTION the constraint itself reports. */
	onDelete: ReferentialAction | "set_default";
	onUpdate: ReferentialAction | "set_default";
}

export interface LiveConstraint {
	name: string;
	kind: "primary-key" | "unique" | "foreign-key" | "check";
	/** A CHECK's expression as the catalog spells it; null for other kinds. */
	definition: string | null;
	/** Null for kinds other than foreign keys. */
	foreignKey: LiveForeignKey | null;
}

export interface LiveTable {
	name: string;
	columns: LiveColumn[];
	indexes: LiveIndex[];
	constraints: LiveConstraint[];
	/** Names of the triggers defined on this table. */
	triggers: string[];
	/** Trigger bodies by trigger name: the PostgreSQL function source or the MySQL `BEGIN … END` block. */
	triggerBodies?: Record<string, string>;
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
	owners?: Record<string, string>;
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
