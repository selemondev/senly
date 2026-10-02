import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";

import type { Awaitable, LiteralString } from "../helper";
import type { SenlyOptions } from "../init";
import type { StandardSchemaV1 } from "../standard-schema-spec";
import type { RequiredWhere, Where } from "./adapter";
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
	| (Record<string, unknown> | unknown[]);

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
	/** File path with name and extension; relative paths resolve from the project's working directory. */
	path: string;
	/** Append when the file exists; ignored when `overwrite` is true. */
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
		limit: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
		offset?: number;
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

	/** `SUM(field)` per `groupBy` value; the adapter factory turns drivers' string or bigint sums into numbers. */
	sumBy: <M extends ModelName>(data: {
		model: M;
		where?: RequiredWhere[];
		groupBy: string;
		field: string;
	}) => Promise<
		Array<{ key: string | number; sum: number | string | bigint | null }>
	>;

	options?: Record<string, unknown>;
}

export type AdapterFactoryCustomizeAdapterCreator = (config: {
	options: SenlyOptions;
	schema: SenlyDBSchema;
	getModelName: (model: string) => string;
	getFieldName: ({ model, field }: { model: string; field: string }) => string;
	/** Maps a possibly customized `modelName` back to the schema's model key. */
	getDefaultModelName: (model: string) => string;
	/** Maps a possibly customized `fieldName` back to the schema's field key. */
	getDefaultFieldName: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => string;
	/** Field attributes for a model and field; default and custom names are both accepted. */
	getFieldAttributes: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => DBFieldAttribute;
	// Exposed for wrapper adapters.
	transformInput: (
		data: Record<string, unknown>,
		defaultModelName: string,
		action: "create" | "update",
		forceAllowId?: boolean | undefined,
	) => Promise<Record<string, unknown>>;
	transformOutput: (
		data: Record<string, unknown>,
		defaultModelName: string,
		select?: string[] | undefined,
	) => Promise<Record<string, unknown>>;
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
			| "sumBy";
	}) => W extends undefined ? undefined : RequiredWhere[];
}) => CustomAdapter;

export type DBFieldAttributeConfig = {
	/** Whether the field is required on a new record. @default true */
	required?: boolean | undefined;

	/** Whether the value is returned in response bodies. @default true */
	returned?: boolean | undefined;

	/** Whether a value can be provided when creating a record. @default true */
	input?: boolean | undefined;

	/** Default applied by the app on create; it is not a database-level default. */
	defaultValue?: (DBPrimitive | (() => DBPrimitive)) | undefined;

	/** Value set on update; creates a database-level onUpdate trigger on supported adapters. */
	onUpdate?: (() => DBPrimitive) | undefined;

	/** Transforms the value on its way into (`input`) and out of (`output`) storage. */
	transform?:
		| {
				input?: (value: DBPrimitive) => Awaitable<DBPrimitive>;
				output?: (value: DBPrimitive) => Awaitable<DBPrimitive>;
		  }
		| undefined;

	references?:
		| {
				model: string;
				field: string;
				/** Action when the referenced row is deleted. @default "cascade" */
				onDelete?:
					| "no action"
					| "restrict"
					| "cascade"
					| "set null"
					| "set default";
		  }
		| undefined;

	/** @default false */
	unique?: boolean;

	bigint?: boolean | undefined;

	/** Standard Schema v1 validators: `input` checks raw input before coercion, `output` the value before it is returned or stored. */
	validator?: {
		input?: StandardSchemaV1;
		output?: StandardSchemaV1;
	};

	fieldName?: string | undefined;

	/** Makes a `text` field sortable by storing it as varchar. */
	sortable?: boolean | undefined;

	/** @default false */
	index?: boolean | undefined;
};

export type DBFieldAttribute<T extends DBFieldType = DBFieldType> = {
	type: T;
} & DBFieldAttributeConfig;

type DBUniqueConstraint = { fields: string[]; name?: string };
type DBIndexConstraint = DBUniqueConstraint & {
	unique?: boolean;
	where?: string;
};
type DBRelation =
	| { kind: "many"; model: string; foreignKey: string }
	| { kind: "one"; model: string; foreignKey: string };

export type SenlyDBSchema = Record<
	string,
	{
		modelName: string;

		fields: Record<string, DBFieldAttribute>;

		/** @default false */
		disableMigrations?: boolean | undefined;
		order?: number | undefined;

		constraints?: {
			unique?: DBUniqueConstraint[];
			indexes?: DBIndexConstraint[];
		};

		checks?: Array<
			| { name: string; kind: "gt"; field: string; value: number }
			| { name: string; kind: "gte"; field: string; value: number }
			| { name: string; kind: "in"; field: string; values: (string | number)[] }
		>;

		relations?: {
			[relationName: string]: DBRelation;
		};
	}
>;
