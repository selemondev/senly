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
	where(clause: unknown): DrizzleQueryBuilder;
	limit(value: number): DrizzleQueryBuilder;
	offset(value: number): DrizzleQueryBuilder;
	orderBy(...columns: unknown[]): DrizzleQueryBuilder;
	groupBy(...columns: unknown[]): DrizzleQueryBuilder;
	values(values: DrizzleRow): DrizzleQueryBuilder;
	set(values: DrizzleRow): DrizzleQueryBuilder;
	returning(): DrizzleQueryBuilder;
	for(strength: "share" | "update"): DrizzleQueryBuilder;
	execute(): Promise<DrizzleRow[]>;
}

/** STRUCTURAL: `execute` takes and returns driver-specific objects Senly can't name across Drizzle, `pg` and `mysql2`. */
export interface RuntimeClient {
	select(fields?: Record<string, unknown>): DrizzleQueryBuilder;
	insert(table: DrizzleTable): DrizzleQueryBuilder;
	update(table: DrizzleTable): DrizzleQueryBuilder;
	delete(table: DrizzleTable): DrizzleQueryBuilder;
	execute(query: unknown): Promise<unknown>;
	transaction<T>(
		callback: (tx: RuntimeClient) => Promise<T>,
		config?: { isolationLevel: "read committed" },
	): Promise<T>;
	readonly _?: { readonly fullSchema?: Record<string, unknown> };
}

export interface DatabaseRuntime {
	readonly provider: DrizzleProvider;

	readonly dialect: Dialect;

	readonly supportsReturning: boolean;

	readonly supportsUUIDs: boolean;

	readonly supportsArrays: boolean;

	readonly client: RuntimeClient;

	readonly compiledSchema: CompiledDrizzleSchema | null;

	schemaSource(): Record<string, unknown> | undefined;

	transaction<R>(run: (tx: DatabaseRuntime) => Promise<R>): Promise<R>;
}
