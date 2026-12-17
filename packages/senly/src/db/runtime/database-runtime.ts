import type { Column, SQL } from "drizzle-orm";

import type { DBPrimitive } from "@/core/types/db/db.interface";

import type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
} from "./compiler";

export type DatabaseConnection = object;

export type DrizzleSchemaSource = object;

export type DrizzleFieldValue =
	| DBPrimitive
	| bigint
	| SQL
	| Uint8Array
	| readonly string[]
	| readonly number[];

export type DrizzleRow = Record<string, DrizzleFieldValue>;

export type DrizzleTable = Record<string, Column>;

export type DrizzleSelectFields = Record<string, Column | SQL>;

export interface DrizzleQueryBuilder extends PromiseLike<DrizzleRow[]> {
	from(table: DrizzleTable): DrizzleQueryBuilder;
	where(clause: SQL | undefined): DrizzleQueryBuilder;
	limit(value: number): DrizzleQueryBuilder;
	offset(value: number): DrizzleQueryBuilder;
	orderBy(...columns: Array<Column | SQL>): DrizzleQueryBuilder;
	groupBy(...columns: Array<Column | SQL>): DrizzleQueryBuilder;
	values(values: DrizzleRow): DrizzleQueryBuilder;
	set(values: DrizzleRow): DrizzleQueryBuilder;
	returning(): DrizzleQueryBuilder;
	for(strength: "share" | "update"): DrizzleQueryBuilder;
	execute(): Promise<DrizzleRow[]>;
}

/** STRUCTURAL: `execute` takes and returns driver-specific objects Senly can't name across Drizzle, `pg` and `mysql2`. */
export interface RuntimeClient {
	select(fields?: DrizzleSelectFields): DrizzleQueryBuilder;
	insert(table: DrizzleTable): DrizzleQueryBuilder;
	update(table: DrizzleTable): DrizzleQueryBuilder;
	delete(table: DrizzleTable): DrizzleQueryBuilder;
	execute(query: unknown): Promise<unknown>;
	transaction<T>(
		callback: (tx: RuntimeClient) => Promise<T>,
		config?: { isolationLevel: "read committed" },
	): Promise<T>;
	readonly _?: { readonly fullSchema?: DrizzleSchemaSource };
}

export interface DatabaseRuntime {
	readonly provider: DrizzleProvider;

	readonly dialect: Dialect;

	readonly supportsReturning: boolean;

	readonly supportsUUIDs: boolean;

	readonly supportsArrays: boolean;

	readonly client: RuntimeClient;

	readonly compiledSchema: CompiledDrizzleSchema | null;

	schemaSource(): DrizzleSchemaSource | undefined;

	transaction<R>(run: (tx: DatabaseRuntime) => Promise<R>): Promise<R>;
}
