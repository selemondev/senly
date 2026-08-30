/**
 * Refactor notes:
 * - Collapsed repeated inline schema metadata shapes into named type aliases.
 * - Kept the runtime contract unchanged, including partial-index metadata support.
 */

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
	/**
	 * Code to be inserted into the file
	 */
	code: string;
	/**
	 * Path to the file, including the file name and extension.
	 * Relative paths are supported, with the current working directory of the developer's project as the base.
	 */
	path: string;
	/**
	 * Append the file if it already exists.
	 * Note: This will not apply if `overwrite` is set to true.
	 */
	append?: boolean | undefined;
	/**
	 * Overwrite the file if it already exists
	 */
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

	options?: Record<string, unknown>;
}

export type AdapterFactoryCustomizeAdapterCreator = (config: {
	options: SenlyOptions;
	/**
	 * The schema of the Senly instance.
	 */
	schema: SenlyDBSchema;
	/**
	 * Get the model name.
	 */
	getModelName: (model: string) => string;
	/**
	 * Get the field name.
	 */
	getFieldName: ({ model, field }: { model: string; field: string }) => string;
	/**
	 * This function helps us get the default model name from the schema defined by devs.
	 * Often times, the user will be using the `modelName` which could had been customized by the users.
	 * This function helps us get the actual model name useful to match against the schema. (eg: schema[model])
	 *
	 * If it's still unclear what this does:
	 *
	 * 1. User can define a custom modelName.
	 * 2. When using a custom modelName, doing something like `schema[model]` will not work.
	 * 3. Using this function helps us get the actual model name based on the user's defined custom modelName.
	 * 4. Thus allowing us to use `schema[model]`.
	 */
	getDefaultModelName: (model: string) => string;
	/**
	 * This function helps us get the default field name from the schema defined by devs.
	 * Often times, the user will be using the `fieldName` which could had been customized by the users.
	 * This function helps us get the actual field name useful to match against the schema. (eg: schema[model].fields[field])
	 *
	 * If it's still unclear what this does:
	 *
	 * 1. User can define a custom fieldName.
	 * 2. When using a custom fieldName, doing something like `schema[model].fields[field]` will not work.
	 *
	 */
	getDefaultFieldName: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => string;
	/**
	 * Get the field attributes for a given model and field.
	 *
	 * Note: any model name or field name is allowed, whether default to schema or not.
	 */
	getFieldAttributes: ({
		model,
		field,
	}: {
		model: string;
		field: string;
	}) => DBFieldAttribute;
	// The following functions are exposed primarily for the purpose of having wrapper adapters.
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
			| "countBy";
	}) => W extends undefined ? undefined : RequiredWhere[];
}) => CustomAdapter;

export type DBFieldAttributeConfig = {
	/**
	 * If the field should be required on a new record.
	 * @default true
	 */
	required?: boolean | undefined;

	/**
	 * If the value should be returned on a response body.
	 * @default true
	 */
	returned?: boolean | undefined;

	/**
	 * If a value should be provided when creating a new record.
	 * @default true
	 */
	input?: boolean | undefined;

	/**
	 * Default value for the field
	 *
	 * Note: This will not create a default value on the database level. It will only
	 * be used when creating a new record.
	 */
	defaultValue?: (DBPrimitive | (() => DBPrimitive)) | undefined;

	/**
	 * Update value for the field
	 *
	 * Note: This will create an onUpdate trigger on the database level for supported adapters.
	 * It will be called when updating a record.
	 */
	onUpdate?: (() => DBPrimitive) | undefined;

	/**
	 * transform the value before storing it.
	 */
	transform?:
		| {
				input?: (value: DBPrimitive) => Awaitable<DBPrimitive>;
				output?: (value: DBPrimitive) => Awaitable<DBPrimitive>;
		  }
		| undefined;

	/**
	 * Reference to another model.
	 */
	references?:
		| {
				/**
				 * The model to reference.
				 */
				model: string;
				/**
				 * The field on the referenced model.
				 */
				field: string;
				/**
				 * The action to perform when the reference is deleted.
				 * @default "cascade"
				 */
				onDelete?:
					| "no action"
					| "restrict"
					| "cascade"
					| "set null"
					| "set default";
		  }
		| undefined;

	/**
	 * Whether the field should be unique
	 * @default false
	 */
	unique?: boolean;

	/**
	 * If the field should be a bigint on the database instead of integer.
	 */
	bigint?: boolean | undefined;

	/**
	 * Optional runtime validation schemas.
	 * Accepts any validation library that implements the Standard Schema v1
	 * interface (https://standardschema.dev/).
	 *
	 * - `input`: validates raw input before processing/coercion
	 * - `output`: validates the produced value before returning/storing
	 */
	validator?: {
		input?: StandardSchemaV1;
		output?: StandardSchemaV1;
	};

	/**
	 * The name of the field on the database.
	 */
	fieldName?: string | undefined;

	/**
	 * If the field should be sortable.
	 *
	 * applicable only for `text` type.
	 * It's useful to mark fields varchar instead of text.
	 */
	sortable?: boolean | undefined;

	/**
	 * If the field should be indexed.
	 * @default false
	 */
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
		/**
		 * The name of the table in the database
		 */
		modelName: string;

		/**
		 * The fields of the table
		 */
		fields: Record<string, DBFieldAttribute>;

		/**
		 * Whether to disable migrations for this table
		 * @default false
		 */
		disableMigrations?: boolean | undefined;
		/**
		 * The order of the table
		 */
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
