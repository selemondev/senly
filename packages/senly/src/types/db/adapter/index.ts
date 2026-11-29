import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import type { SqlQueryBuilder, SqlRow } from "@/core/db/sql-query";
import type { SenlyOptions } from "@/core/types/init";

import type { AdapterFactoryConfig } from "../adapter-factory.interface";
import type { CustomAdapter, DBAdapterSchemaCreation } from "../db.interface";

export type WhereSubquery = {
	model: ModelName;
	field: string;
	where: Where[];
};

export type Where = {
	operator?:
		| (
				| "eq"
				| "ne"
				| "lt"
				| "lte"
				| "gt"
				| "gte"
				| "in"
				| "not_in"
				| "contains"
				| "starts_with"
				| "ends_with"
				| "jsonb_contains"
		  )
		| undefined;
	value:
		| string
		| number
		| boolean
		| string[]
		| number[]
		| Date
		| null
		| WhereSubquery;
	field: string;
	connector?: ("AND" | "OR") | undefined;
};

export const isWhereSubquery = (
	value: Where["value"],
): value is WhereSubquery =>
	value instanceof Object && !Array.isArray(value) && !(value instanceof Date);

export type RequiredWhere = Required<Where>;

export type SumBucket = { field: string; origin: number; width: number };

export type KyselyDatabaseType = "postgres";

export type DBTransactionAdapter<Options extends SenlyOptions = SenlyOptions> =
	Omit<DBAdapter<Options>, "transaction">;

export type DBAdapter<Options extends SenlyOptions = SenlyOptions> = {
	id: string;

	createSchema?:
		| ((options: Options, file?: string) => Promise<DBAdapterSchemaCreation>)
		| undefined;

	create: <M extends ModelName>(data: {
		model: M;
		data: ModelMap[M]["insert"];
		forceAllowId?: boolean;
	}) => Promise<ModelMap[M]["select"]>;

	findOne: <M extends ModelName>(data: {
		model: M;
		where: Where[];
		select?: string[];
	}) => Promise<ModelMap[M]["select"] | null>;

	findMany: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
		limit?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
		offset?: number;
		lock?: "share" | "update";
		select?: string[];
	}) => Promise<ModelMap[M]["select"][]>;

	update: <M extends ModelName>(data: {
		model: M;
		where: Where[];
		update: ModelMap[M]["update"];
	}) => Promise<ModelMap[M]["select"] | null>;

	updateMany: <M extends ModelName>(data: {
		model: M;
		where: Where[];
		update: ModelMap[M]["update"];
	}) => Promise<number>;

	/** Writes each entry's values to the rows `where` matches whose `key` field holds the entry's `key`, in one statement; returns the number of rows written. */
	updateEach: <M extends ModelName>(data: {
		model: M;
		key: string;
		where: Where[];
		rows: ReadonlyArray<{ key: string; update: ModelMap[M]["update"] }>;
	}) => Promise<number>;

	delete: <M extends ModelName>(data: {
		model: M;
		where: Where[];
	}) => Promise<void>;

	deleteMany: <M extends ModelName>(data: {
		model: M;
		where: Where[];
	}) => Promise<number>;

	count: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
	}) => Promise<number>;

	countBy: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
		groupBy: string;
	}) => Promise<Array<{ key: string | number; count: number }>>;

	sumBy: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
		groupBy: string;
		field: string;
	}) => Promise<Array<{ key: string | number; sum: number }>>;

	sumByBucket: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
		groupBy: string;
		field: string;
		bucket: SumBucket;
	}) => Promise<Array<{ key: string | number; bucket: number; sum: number }>>;

	/** `SUM(field)` of each entry, in entry order, read by one statement; `0` when no row matches. */
	sumEach: (data: {
		sums: Array<{ model: ModelName; field: string; where?: Where[] }>;
	}) => Promise<number[]>;

	/** Runs one read-only statement, written by `build` for the adapter's SQL dialect, and returns its rows. */
	selectRows: (build: SqlQueryBuilder) => Promise<SqlRow[]>;

	/** Adds `by` to `field` in one statement and returns the new value, or `null` when no row matched; no other column is written. */
	increment: <M extends ModelName>(data: {
		model: M;
		where: Where[];
		field: string;
		by: number;
	}) => Promise<number | null>;

	now: () => Promise<Date>;

	transaction: <R>(
		callback: (trx: DBTransactionAdapter<Options>) => Promise<R>,
	) => Promise<R>;

	/** Runs `fn` inside a savepoint of the open transaction; set only on adapters a transaction callback receives. */
	savepoint?: (<R>(fn: () => Promise<R>) => Promise<R>) | undefined;

	options?:
		| ({
				adapterConfig: AdapterFactoryConfig;
		  } & CustomAdapter["options"])
		| undefined;
};

export type DBAdapterInstance<Options extends SenlyOptions = SenlyOptions> = (
	options: SenlyOptions,
) => DBAdapter<Options>;
