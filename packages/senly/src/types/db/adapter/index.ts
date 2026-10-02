import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import type { SenlyOptions } from "@/core/types/init";

import type { AdapterFactoryConfig } from "../adapter-factory.interface";
import type { CustomAdapter, DBAdapterSchemaCreation } from "../db.interface";

export type Where = {
	/**
	 * @default eq
	 */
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
	value: string | number | boolean | string[] | number[] | Date | null;
	field: string;
	/**
	 * @default AND
	 */
	connector?: ("AND" | "OR") | undefined;
};

export type RequiredWhere = Required<Where>;

export type KyselyDatabaseType = "postgres";

export type DBTransactionAdapter<Options extends SenlyOptions = SenlyOptions> =
	Omit<DBAdapter<Options>, "transaction">;

export type DBAdapter<Options extends SenlyOptions = SenlyOptions> = {
	id: string;

	/** @param file - file path if provided by the user */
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

	/** `SUM(field)` per `groupBy` value; a group whose values are all null sums to 0. */
	sumBy: <M extends ModelName>(data: {
		model: M;
		where?: Where[];
		groupBy: string;
		field: string;
	}) => Promise<Array<{ key: string | number; sum: number }>>;

	transaction: <R>(
		callback: (trx: DBTransactionAdapter<Options>) => Promise<R>,
	) => Promise<R>;

	options?:
		| ({
				adapterConfig: AdapterFactoryConfig;
		  } & CustomAdapter["options"])
		| undefined;
};

export type DBAdapterInstance<Options extends SenlyOptions = SenlyOptions> = (
	options: SenlyOptions,
) => DBAdapter<Options>;
