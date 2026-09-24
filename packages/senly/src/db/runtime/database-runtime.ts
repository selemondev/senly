import type { Column } from "drizzle-orm";

import type {
	CompiledDrizzleSchema,
	Dialect,
	DrizzleProvider,
} from "./compiler";

/**
 * A database connection a runtime can adapt — a Drizzle `pg`/`mysql` database,
 * or any client satisfying the runtime contract. Kept broad on purpose:
 * Senly's promise is "bring your own connection", and the runtime narrows it to
 * {@link RuntimeClient} once, at its boundary, instead of leaking `any`.
 */
export type DatabaseConnection = object;

/** A database row at the dynamic persistence boundary: named, untyped columns. */
export type DrizzleRow = Record<string, unknown>;

/** A reference to a compiled Drizzle table object. */
export type DrizzleTable = Record<string, Column>;

/**
 * A chainable, awaitable Drizzle query builder. Modelled loosely on purpose:
 * the Query Layer composes queries dynamically (model/field resolved at
 * runtime), so the builder is typed by the operations used rather than by
 * Drizzle's deeply-generic builder unions. Awaiting it yields the result rows.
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
 * The underlying connection the runtime drives. The Query Layer composes
 * queries against this handle (e.g. `client.select().from(table)`); it is the
 * single place the persistence layer reaches the database driver.
 *
 * This is the structural surface the Query Layer relies on; a concrete driver
 * (a Drizzle `pg`/`mysql` database) is adapted to it once, at the runtime
 * boundary, rather than leaking `any` through the persistence layer.
 *
 * STRUCTURAL: `execute` takes a driver-built SQL object and returns the
 * driver's raw result, neither of which has a shape Senly can name across the
 * Drizzle, `pg` and `mysql2` clients this interface stands in for.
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
 * The contract every runtime implementation satisfies.
 *
 * A runtime is the abstraction between Senly and a concrete database
 * connection. It owns provider detection, dialect information, the compiled
 * Portable Schema, transaction handling, and exposes the connection the Query
 * Layer executes against. It deliberately implements no CRUD logic — that is
 * the Query Layer's responsibility.
 *
 * Drizzle, native PostgreSQL, and native MySQL runtimes all expose this same
 * shape, so the Query Layer is written once against the contract rather than
 * against any particular driver.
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
