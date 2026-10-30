// The part of Cloudflare's D1 binding the collector calls.
export type D1Value = string | number | null;

export interface D1Result<T> {
	results: T[];
}

export interface D1PreparedStatement {
	bind(...values: D1Value[]): D1PreparedStatement;
	run(): Promise<D1Result<never>>;
	all<T>(): Promise<D1Result<T>>;
}

export interface D1Database {
	prepare(query: string): D1PreparedStatement;
	batch(statements: D1PreparedStatement[]): Promise<D1Result<never>[]>;
}
