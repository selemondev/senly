import type { Column } from "drizzle-orm";

import type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
} from "./compiler";

/** Any connection a runtime can adapt; broad on purpose and narrowed to {@link RuntimeClient} at the boundary. */
export type DatabaseConnection = object;

export type DrizzleRow = Record<string, unknown>;

export type DrizzleTable = Record<string, Column>;

/** Typed by the operations the query layer uses, not Drizzle's deeply generic builder unions. */
export interface DrizzleQueryBuilder extends PromiseLike<DrizzleRow[]> {
	from(table: DrizzleTable): DrizzleQueryBuilder;
	/** One condition, as Drizzle takes it; `undefined` means no filter. */
	where(clause: unknown): DrizzleQueryBuilder;
	limit(value: number): DrizzleQueryBuilder;
	offset(value: number): DrizzleQueryBuilder;
	orderBy(...columns: unknown[]): DrizzleQueryBuilder;
	groupBy(...columns: unknown[]): DrizzleQueryBuilder;
	values(values: DrizzleRow): DrizzleQueryBuilder;
	set(values: DrizzleRow): DrizzleQueryBuilder;
	returning(): DrizzleQueryBuilder;
	execute(): Promise<DrizzleRow[]>;
}

/** STRUCTURAL: `execute` takes and returns driver-specific objects Senly can't name across Drizzle, `pg` and `mysql2`. */
export interface RuntimeClient {
	select(fields?: Record<string, unknown>): DrizzleQueryBuilder;
	insert(table: DrizzleTable): DrizzleQueryBuilder;
	update(table: DrizzleTable): DrizzleQueryBuilder;
	delete(table: DrizzleTable): DrizzleQueryBuilder;
	execute(query: unknown): Promise<unknown>;
	transaction<T>(callback: (tx: RuntimeClient) => Promise<T>): Promise<T>;
	readonly _?: { readonly fullSchema?: Record<string, unknown> };
}

/** What every runtime provides: provider, dialect, compiled schema and transactions, but no CRUD. */
export interface DatabaseRuntime {
	readonly provider: DrizzleProvider;

	readonly dialect: Dialect;

	readonly supportsReturning: boolean;

	readonly supportsUUIDs: boolean;

	readonly supportsArrays: boolean;

	readonly client: RuntimeClient;

	/** `null` when the runtime was handed a precompiled schema instead of a Schema IR. */
	readonly compiledSchema: CompiledDrizzleSchema | null;

	/** The schema supplied at construction, or the driver's own embedded schema when it carries one. */
	schemaSource(): Record<string, unknown> | undefined;

	/** Runs work in a transaction with a runtime bound to the transaction's connection. */
	transaction<R>(run: (tx: DatabaseRuntime) => Promise<R>): Promise<R>;
}
