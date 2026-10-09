import type { PGlite } from "@electric-sql/pglite";
import pgTypes from "pg-types";

type TypeParserSource = {
	getTypeParser(oid: number, format?: string): (value: string) => unknown;
};

type QueryConfig = {
	text: string;
	values?: unknown[];
	rowMode?: "array";
	types?: TypeParserSource;
};

type QueryResult = {
	rows: unknown[];
	fields: unknown[];
	rowCount: number;
	command: string;
};

type Parsers = Record<number, (value: string) => unknown>;

const nodeParsers = pgTypes as unknown as TypeParserSource;
const noParse = nodeParsers.getTypeParser(0, "text");

// Built-in types all have oids below Postgres's FirstNormalObjectId (16384); these are the ones pg-types parses.
const PG_TYPES_OIDS = Array.from({ length: 16384 }, (_, oid) => oid).filter(
	(oid) => nodeParsers.getTypeParser(oid, "text") !== noParse,
);

// PGlite spreads `parsers` over its own, so each oid must be an own key: every oid PGlite would parse itself
// and every oid pg-types parses, each answered as node-postgres would, a plain string where pg-types has no parser.
const parsersFrom = (
	source: TypeParserSource,
	oids: readonly number[],
): Parsers =>
	Object.fromEntries(
		oids.map((oid) => {
			const parse = source.getTypeParser(oid, "text");
			return [oid, (value: string) => parse(value)];
		}),
	);

// PGlite settles on microtasks alone, so without a task boundary a multi-statement run never lets a cancel in.
const tick = new MessageChannel();
const ticking: Array<() => void> = [];
tick.port1.onmessage = () => ticking.shift()?.();
const nextTask = (): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	ticking.push(resolve);
	tick.port2.postMessage(null);
	return promise;
};

/**
 * A node-postgres `Pool` look-alike over one PGlite instance. PGlite is a single connection, so `connect()`
 * holds an exclusive lock until `release()`, and `query()` waits for it too.
 */
export const createPglitePool = (db: PGlite) => {
	const oids = [
		...new Set([...Object.keys(db.parsers).map(Number), ...PG_TYPES_OIDS]),
	].filter(Number.isInteger);
	const defaultParsers = parsersFrom(nodeParsers, oids);
	// Callers pass one `types` object per checkout, so its parsers are built once, not per statement.
	const parsersByTypes = new WeakMap<TypeParserSource, Parsers>();
	const parsersOf = (types: TypeParserSource | undefined): Parsers => {
		if (types === undefined) return defaultParsers;
		let parsers = parsersByTypes.get(types);
		if (parsers === undefined) {
			parsers = parsersFrom(types, oids);
			parsersByTypes.set(types, parsers);
		}
		return parsers;
	};

	let tail: Promise<void> = Promise.resolve();
	const lock = async (): Promise<() => void> => {
		const { promise, resolve } = Promise.withResolvers<void>();
		const previous = tail;
		tail = previous.then(() => promise);
		await previous;
		return resolve;
	};

	const execute = async (
		textOrConfig: string | QueryConfig,
		maybeValues?: unknown[],
	): Promise<QueryResult> => {
		const config: QueryConfig =
			typeof textOrConfig === "string"
				? { text: textOrConfig, values: maybeValues }
				: textOrConfig;
		const values = config.values ?? maybeValues ?? [];
		const parsers = parsersOf(config.types);
		const rowMode = config.rowMode === "array" ? "array" : "object";
		if (values.length === 0) {
			// The simple protocol, as node-postgres uses without values. It also keeps one timestamp per
			// statement: PGlite's extended protocol stamps Parse and Execute apart, which fails the database
			// lane's own-transaction probe.
			const results = await db.exec(config.text, { parsers, rowMode });
			const last = results.at(-1);
			return {
				rows: last?.rows ?? [],
				fields: last?.fields ?? [],
				rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
				command: "",
			};
		}
		const result = await db.query(config.text, values, { parsers, rowMode });
		return {
			rows: result.rows,
			fields: result.fields,
			rowCount: result.affectedRows ?? result.rows.length,
			command: "",
		};
	};

	const run = async (
		textOrConfig: string | QueryConfig,
		maybeValues?: unknown[],
	): Promise<QueryResult> => {
		try {
			return await execute(textOrConfig, maybeValues);
		} finally {
			await nextTask();
		}
	};

	// drizzle's node-postgres session takes the connect()/release() transaction path only for a `pg.Pool`
	// or a constructor whose name contains "Pool".
	class PglitePool {
		totalCount = 1;
		idleCount = 1;
		waitingCount = 0;

		async connect() {
			const release = await lock();
			let released = false;
			return {
				query: (text: string | QueryConfig, values?: unknown[]) =>
					run(text, values),
				// node-postgres clients answer with their parsers, which a per-query `types` override builds on.
				getTypeParser: (oid: number, format?: string) =>
					nodeParsers.getTypeParser(oid, format),
				release: () => {
					if (released) return;
					released = true;
					release();
				},
			};
		}

		async query(text: string | QueryConfig, values?: unknown[]) {
			const release = await lock();
			try {
				return await run(text, values);
			} finally {
				release();
			}
		}

		on(): this {
			return this;
		}

		async end(): Promise<void> {}
	}

	return new PglitePool();
};
