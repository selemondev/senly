import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import type { SqlQueryBuilder, SqlRow } from "@/core/db/sql-query";
import type { JsonValue } from "@/core/utils/metadata";

import type { LiteralString } from "../helper";
import type { SenlyOptions } from "../init";
import type { RequiredWhere, SumBucket, Where } from "./adapter";
export type Primitive =
	| string
	| number
	| symbol
	| bigint
	| boolean
	| null
	| undefined;

export type DBPrimitive =
	| string
	| number
	| boolean
	| Date
	| null
	| undefined
	| string[]
	| number[]
	| JsonValue;

export type DBRecord = Record<string, DBPrimitive>;

export interface CustomAdapterOptions {
	provider?: "pg" | "mysql" | string | undefined;
	transaction?: boolean | undefined;
	schema?: object | undefined;
	portableSchema?: object | undefined;
}

export type DBFieldType =
	| "string"
	| "number"
	| "boolean"
	| "date"
	| "json"
	| "uuid"
	| `${"string" | "number"}[]`
	| Array<LiteralString>;

export type DBAdapterSchemaCreation = {
	code: string;
	path: string;
	append?: boolean | undefined;
	overwrite?: boolean | undefined;
};

export interface CustomAdapter {
	create: <M extends ModelName>(data: {
		model: M;
		data: ModelMap[M]["insert"];
	}) => Promise<ModelMap[M]["select"]>;

	findOne: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
		select?: string[];
	}) => Promise<ModelMap[M]["select"] | null>;

	findMany: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
		limit?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
		offset?: number;
		lock?: "share" | "update";
		select?: string[];
	}) => Promise<ModelMap[M]["select"][]>;

	update: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
		update: ModelMap[M]["update"];
	}) => Promise<ModelMap[M]["select"] | null>;

	updateMany: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
		update: ModelMap[M]["update"];
	}) => Promise<number>;

	/** Writes each entry's values to the rows `where` matches whose `key` field holds the entry's `key`, in one statement; returns the number of rows written. */
	updateEach: <M extends ModelName>(data: {
		model: M;
		key: string;
		where: RequiredWhere[];
		rows: ReadonlyArray<{ key: string; update: ModelMap[M]["update"] }>;
	}) => Promise<number>;

	delete: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
	}) => Promise<void>;

	deleteMany: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
	}) => Promise<number>;

	count: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
	}) => Promise<number>;

	countBy: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
		groupBy: string;
	}) => Promise<Array<{ key: string | number; count: number }>>;

	/** `SUM(field)` per `groupBy` value. */
	sumBy: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
		groupBy: string;
		field: string;
	}) => Promise<
		Array<{ key: string | number; sum: number | string | bigint | null }>
	>;

	/** `SUM(field)` per `groupBy` value and per fixed-width time bucket of `bucket.field`, counted from `bucket.origin`. */
	sumByBucket: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
		groupBy: string;
		field: string;
		bucket: SumBucket;
	}) => Promise<
		Array<{
			key: string | number;
			bucket: number;
			sum: number | string | bigint | null;
		}>
	>;

	/** `SUM(field)` of each entry, in entry order, read by one statement. */
	sumEach: (data: {
		sums: Array<{ model: ModelName; field: string; where?: RequiredWhere[] }>;
	}) => Promise<Array<number | string | bigint | null>>;

	/** Runs one read-only statement, written by `build` for the adapter's SQL dialect, and returns its rows. */
	selectRows: (build: SqlQueryBuilder) => Promise<SqlRow[]>;

	increment: <M extends ModelName>(data: {
		model: M;
		where: RequiredWhere[];
		field: string;
		by: number;
	}) => Promise<number | null>;

	now: () => Promise<Date>;

	options?: CustomAdapterOptions;
}

export type AdapterFactoryCustomizeAdapterCreator = (config: {
	options: SenlyOptions;
	schema: SenlyDBSchema;
	getModelName: (model: string) => string;
	getFieldName: ({ model, field }: { model: string; field: string }) => string;
	getDefaultModelName: (model: string) => string;
	getDefaultFieldName: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => string;
	getFieldAttributes: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => DBFieldAttribute;
	transformInput: (
		data: DBRecord,
		defaultModelName: string,
		action: "create" | "update",
		forceAllowId?: boolean | undefined,
	) => Promise<DBRecord>;
	transformOutput: (
		data: DBRecord,
		defaultModelName: string,
		select?: string[] | undefined,
	) => Promise<DBRecord>;
	transformWhereClause: <W extends Where[] | undefined>({
		model,
		where,
		action,
	}: {
		where: W;
		model: string;
		action:
			| "create"
			| "update"
			| "findOne"
			| "findMany"
			| "updateMany"
			| "delete"
			| "deleteMany"
			| "count"
			| "countBy"
			| "sumBy"
			| "increment";
	}) => W extends undefined ? undefined : RequiredWhere[];
}) => CustomAdapter;

export type DBFieldAttributeConfig = {
	/** Default applied by the app on create; it is not a database-level default. */
	defaultValue?: (DBPrimitive | (() => DBPrimitive)) | undefined;

	/** Value set on update; creates a database-level onUpdate trigger on supported adapters. */
	onUpdate?: (() => DBPrimitive) | undefined;

	bigint?: boolean | undefined;

	fieldName?: string | undefined;
};

export type DBFieldAttribute<T extends DBFieldType = DBFieldType> = {
	type: T;
} & DBFieldAttributeConfig;

export type SenlyDBSchema = Record<
	string,
	{
		modelName: string;

		fields: Record<string, DBFieldAttribute>;
	}
>;
