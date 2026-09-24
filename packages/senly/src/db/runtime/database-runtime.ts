import type { Column } from "drizzle-orm";

import type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
} from "./compiler";

/**
 * Any connection a runtime can adapt. Kept broad on purpose ("bring your own
 * connection"); the runtime narrows it to {@link RuntimeClient} at its boundary.
 */
export type DatabaseConnection = object;

/** A database row at the dynamic persistence boundary: named, untyped columns. */
export type DrizzleRow = Record<string, unknown>;

/** A reference to a compiled Drizzle table object. */
export type DrizzleTable = Record<string, Column>;

/**
 * A chainable, awaitable query builder, typed by the operations the dynamic Query
 * Layer uses rather than by Drizzle's deeply-generic builder unions.
 */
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

/**
 * The driver handle the Query Layer composes queries against; a concrete driver is
 * adapted to it once, at the runtime boundary.
 *
 * STRUCTURAL: `execute` takes a driver-built SQL object and returns the driver's raw
 * result, neither of which has a shape Senly can name across Drizzle, `pg` and `mysql2`.
 */
export interface RuntimeClient {
	select(fields?: Record<string, unknown>): DrizzleQueryBuilder;
	insert(table: DrizzleTable): DrizzleQueryBuilder;
	update(table: DrizzleTable): DrizzleQueryBuilder;
	delete(table: DrizzleTable): DrizzleQueryBuilder;
	execute(query: unknown): Promise<unknown>;
	transaction<T>(callback: (tx: RuntimeClient) => Promise<T>): Promise<T>;
	readonly _?: { readonly fullSchema?: Record<string, unknown> };
}

/**
 * The contract every runtime (Drizzle, native PostgreSQL, native MySQL) satisfies.
 * It owns provider, dialect, compiled schema, and transactions, and implements no CRUD.
 */
export interface DatabaseRuntime {
	/** Normalised provider this runtime talks to ("pg" | "mysql" | …). */
	readonly provider: DrizzleProvider;

	/** SQL dialect derived from the provider. */
	readonly dialect: Dialect;

	/** Whether the dialect supports a native `RETURNING` clause (PostgreSQL). */
	readonly supportsReturning: boolean;

	/** Whether the dialect supports native UUID columns (PostgreSQL). */
	readonly supportsUUIDs: boolean;

	/** Whether the dialect supports native array columns (PostgreSQL). */
	readonly supportsArrays: boolean;

	/** The connection the Query Layer builds and executes queries against. */
	readonly client: RuntimeClient;

	/**
	 * The compiled Portable Schema, when the runtime was constructed from a
	 * Schema IR. `null` when the runtime was handed a precompiled schema object.
	 */
	readonly compiledSchema: CompiledDrizzleSchema | null;

	/**
	 * The schema object the Query Layer resolves models/tables against. Either
	 * the schema supplied at construction (precompiled or compiled from IR) or
	 * the connection's own embedded schema, when the driver carries one.
	 */
	schemaSource(): Record<string, unknown> | undefined;

	/**
	 * Run work inside a transaction. The callback receives a runtime bound to
	 * the transaction's connection so the Query Layer composes against it
	 * transparently.
	 */
	transaction<R>(run: (tx: DatabaseRuntime) => Promise<R>): Promise<R>;
}
