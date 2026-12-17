import pgTypes from "@demo/pg-types";
import type { PGlite, ParserOptions } from "@electric-sql/pglite";

type PgTypeId = Parameters<typeof pgTypes.getTypeParser>[0];
type PgTypeFormat = Parameters<typeof pgTypes.getTypeParser>[1];
type TypeParser = ParserOptions[number];

type TypeParserSource = {
	getTypeParser(oid: number, format?: PgTypeFormat): TypeParser;
};

type QueryConfig = {
	text: string;
	values?: unknown[];
	rowMode?: "array";
	queryMode?: "extended";
	types?: TypeParserSource;
};

type QueryResult = {
	rows: unknown[];
	fields: unknown[];
	rowCount: number;
	command: string;
};

const nodeParsers: TypeParserSource = {
	getTypeParser: (oid, format) =>
		// SAFETY: pg-types accepts any numeric PostgreSQL OID at runtime, not only TypeId enum members.
		pgTypes.getTypeParser(oid as PgTypeId, format),
};
const noParse = nodeParsers.getTypeParser(0, "text");

const PG_TYPES_OIDS = Array.from({ length: 16384 }, (_, oid) => oid).filter(
	(oid) => nodeParsers.getTypeParser(oid, "text") !== noParse,
);

const parsersFrom = (
	source: TypeParserSource,
	oids: readonly number[],
): ParserOptions =>
	Object.fromEntries(
		oids.map((oid) => {
			const parse = source.getTypeParser(oid, "text");
			return [oid, (value: string) => parse(value)];
		}),
	);

const isSqlText = (value: string | QueryConfig): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const tick = new MessageChannel();
const ticking: Array<() => void> = [];
tick.port1.onmessage = () => ticking.shift()?.();
const nextTask = (): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	ticking.push(resolve);
	tick.port2.postMessage(null);
	return promise;
};

export const createPglitePool = (db: PGlite) => {
	const oids = [
		...new Set([...Object.keys(db.parsers).map(Number), ...PG_TYPES_OIDS]),
	].filter(Number.isInteger);
	const defaultParsers = parsersFrom(nodeParsers, oids);
	const parsersByTypes = new WeakMap<TypeParserSource, ParserOptions>();
	const parsersOf = (types: TypeParserSource | undefined): ParserOptions => {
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
		const config: QueryConfig = isSqlText(textOrConfig)
			? { text: textOrConfig, values: maybeValues }
			: textOrConfig;
		const values = config.values ?? maybeValues ?? [];
		const parsers = parsersOf(config.types);
		const rowMode = config.rowMode === "array" ? "array" : "object";
		if (values.length === 0 && config.queryMode !== "extended") {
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
				getTypeParser: (oid: number, format?: PgTypeFormat) =>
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
