import { ApiError, type ErrorContextValue, SenlyError } from "@senly/errors";
import type { SchemaInput } from "@senly/schema/engine";
import type { Column, SQL } from "drizzle-orm";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	ne,
	notInArray,
	or,
	param,
	sql,
	sum,
} from "drizzle-orm";
import * as z from "zod";

import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import type {
	DatabaseConnection,
	DatabaseRuntime,
	DrizzleQueryBuilder,
	DrizzleRow,
} from "@/core/db/runtime";
import { createDrizzleRuntime } from "@/core/db/runtime";
import { assertReadOnlyQuery, sqlReadResultSchema } from "@/core/db/sql-query";
import {
	type DBAdapter,
	isWhereSubquery,
	type Where,
} from "@/core/types/db/adapter";
import type {
	AdapterFactoryCreator,
	AdapterFactoryOptions,
} from "@/core/types/db/adapter-factory.interface";
import { createAdapterFactory } from "@/core/types/db/adapter-factory.interface";
import type { SenlyOptions } from "@/core/types/init";

import type {
	DrizzleFieldValue,
	DrizzleSchemaSource,
} from "../../runtime/database-runtime";
import type { SchemaIR } from "../../runtime/drizzle-ir";
import { databaseTime } from "../database-time";
import { createSavepointRunner } from "../savepoint";

export type DB = DatabaseConnection;

type SchemaModel = Record<string, Column>;

type ModelWriteValues =
	| ModelMap[ModelName]["insert"]
	| ModelMap[ModelName]["update"];

const DRIZZLE_NAME_SYMBOL = Symbol.for("drizzle:Name");

interface DrizzleNamedTable {
	readonly [key: symbol]: string | undefined;
}

export interface DrizzleAdapterConfig {
	schema?: DrizzleSchemaSource;
	portableSchema?: SchemaIR | SchemaInput;
	provider?: "pg" | "mysql";
	transaction?: boolean;
}

const isDatabaseRuntime = (
	value: DatabaseConnection | DatabaseRuntime,
): value is DatabaseRuntime =>
	"schemaSource" in value &&
	value.schemaSource instanceof Function &&
	"transaction" in value &&
	value.transaction instanceof Function &&
	"client" in value &&
	"dialect" in value;

interface MySqlResultHeader {
	insertId?: number;
}

const mysqlResultHeaderSchema = z.object({
	insertId: z.number().optional(),
});

const mysqlWriteResultSchema = z.union([
	z
		.tuple([mysqlResultHeaderSchema], z.unknown())
		.transform(([header]) => header),
	mysqlResultHeaderSchema,
]);

const resultHeader = (result: unknown): MySqlResultHeader =>
	mysqlWriteResultSchema.parse(result);

const WRITE_COUNT_ERRORS = {
	updateMany: "DRIZZLE_ADAPTER_UPDATE_MANY_INVALID_RESULT",
	deleteMany: "DRIZZLE_ADAPTER_DELETE_MANY_INVALID_RESULT",
} as const;

const writeResultCountSchema = z.union([
	z.array(z.unknown()).transform((rows) => rows.length),
	z.object({ rowCount: z.number() }).transform((result) => result.rowCount),
	z
		.object({ affectedRows: z.number() })
		.transform((result) => result.affectedRows),
	z
		.object({ rowsAffected: z.number() })
		.transform((result) => result.rowsAffected),
	z.object({ changes: z.number() }).transform((result) => result.changes),
]);

const errorContextPrimitiveSchema = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.bigint(),
	z.null(),
	z.undefined(),
	z.date(),
]);

// STRUCTURAL: converts an unexpected driver write result into a serializable ErrorContextValue for diagnostic errors.
const toErrorContextValue = (value: unknown): ErrorContextValue => {
	const seen = new WeakSet<object>();
	// STRUCTURAL: walks arbitrary nested driver result values while breaking reference cycles.
	const convert = (current: unknown): ErrorContextValue => {
		const primitive = errorContextPrimitiveSchema.safeParse(current);
		if (primitive.success) return primitive.data;
		if (current instanceof Object) {
			if (seen.has(current)) return "[Circular]";
			seen.add(current);
			if (Array.isArray(current)) return current.map(convert);
			const entries = Object.entries(current).map(
				([key, entry]): [string, ErrorContextValue] => [key, convert(entry)],
			);
			return Object.fromEntries(entries);
		}
		return String(current);
	};
	return convert(value);
};

// STRUCTURAL: Drizzle write queries resolve to driver-specific result objects (pg QueryResult, mysql2 [ResultSetHeader, fields], or row arrays).
const affectedRowCount = (
	raw: unknown,
	supportsReturning: boolean,
	operation: keyof typeof WRITE_COUNT_ERRORS,
	context: { model: string; where: Where[] },
): number => {
	const res = !supportsReturning && Array.isArray(raw) ? raw[0] : raw;
	const parsed = writeResultCountSchema.safeParse(res);
	if (!parsed.success) {
		throw new ApiError(
			`[Drizzle Adapter] The result of the ${operation} operation is not a number. ` +
				"This is likely a bug in the adapter. Please report this issue to the Senly team.",
			WRITE_COUNT_ERRORS[operation],
			500,
			{
				res: toErrorContextValue(res),
				model: context.model,
				where: toErrorContextValue(context.where),
			},
		);
	}
	return parsed.data;
};

const asAggregateKey = (value: DrizzleFieldValue): string | number => {
	// SAFETY: GROUP BY columns in countBy/sumBy/sumByBucket hold string or numeric keys.
	return value as string | number;
};

const asAggregateSum = (
	value: DrizzleFieldValue,
): number | string | bigint | null => {
	// SAFETY: SQL SUM() returns a number, decimal string, bigint, or null when no rows match.
	return value as number | string | bigint | null;
};

export const drizzleAdapter = (
	connection: DatabaseConnection | DatabaseRuntime,
	config: DrizzleAdapterConfig = {},
) => {
	let lazyOptions: SenlyOptions | null = null;
	// Generated schemas export tables under aliases. Cache the key, never the table.
	const tableKeys = new Map<string, string>();

	const createQueryAdapter =
		(runtime: DatabaseRuntime): AdapterFactoryCreator =>
		() => {
			const db = runtime.client;
			const getSchema = (model: string): SchemaModel => {
				const schemaSource = runtime.schemaSource();
				if (!schemaSource) {
					throw new SenlyError(
						"Drizzle adapter failed to initialize. Schema not found. Pass the generated Drizzle schema object in the adapter options object.",
					);
				}

				const lookup = (key: string) => {
					if (!Object.prototype.propertyIsEnumerable.call(schemaSource, key))
						return undefined;
					// SAFETY: Only read an enumerable own export from this runtime's schema.
					return (
						schemaSource as Record<string, DrizzleNamedTable & SchemaModel>
					)[key];
				};
				const direct = lookup(model);
				if (direct) {
					// SAFETY: Drizzle schema entries keyed by model name are SchemaModel table objects.
					return direct;
				}
				const key = tableKeys.get(model);
				const cached = key === undefined ? undefined : lookup(key);
				if (cached?.[DRIZZLE_NAME_SYMBOL] === model) {
					// SAFETY: The current export still identifies the requested Drizzle table.
					return cached;
				}

				for (const [exportName, value] of Object.entries(schemaSource)) {
					if (!(value instanceof Object) || !(DRIZZLE_NAME_SYMBOL in value)) {
						continue;
					}
					// SAFETY: DRIZZLE_NAME_SYMBOL is present on value, identifying a Drizzle table whose symbol holds its SQL table name.
					const named = value as DrizzleNamedTable;
					if (named[DRIZZLE_NAME_SYMBOL] === model) {
						tableKeys.set(model, exportName);
						// SAFETY: Drizzle table objects matched by drizzle:Name map column property names to Column instances.
						return value as SchemaModel;
					}
				}

				throw new SenlyError(
					`[Drizzle Adapter]: The model "${model}" was not found in the schema object. ` +
						`Please pass the generated Drizzle schema directly to the adapter options. ` +
						`Available keys: ${Object.keys(schemaSource).join(", ")}`,
				);
			};

			const findColumnEntry = (
				schemaModel: SchemaModel,
				field: string,
			): readonly [string, Column] | undefined => {
				if (schemaModel[field]) return [field, schemaModel[field]] as const;

				return Object.entries(schemaModel).find(
					([, value]) =>
						value instanceof Object && "name" in value && value.name === field,
				);
			};

			const getColumnEntry = (
				schemaModel: SchemaModel,
				model: string,
				field: string,
			): readonly [string, Column] => {
				const entry = findColumnEntry(schemaModel, field);
				if (!entry) {
					throw new SenlyError(
						`The field "${field}" does not exist in the schema for the model "${model}". Please update your schema.`,
					);
				}
				return entry;
			};

			const getColumn = (
				schemaModel: SchemaModel,
				model: string,
				field: string,
			): Column => getColumnEntry(schemaModel, model, field)[1];

			const toSchemaValues = (
				schemaModel: SchemaModel,
				values: ModelWriteValues,
			): DrizzleRow => {
				const entries: Array<[string, DrizzleFieldValue]> = [];
				for (const [field, value] of Object.entries(values)) {
					const entry = findColumnEntry(schemaModel, field);
					// SAFETY: ModelWriteValues properties are column values assignable to DrizzleFieldValue.
					entries.push([entry?.[0] ?? field, value as DrizzleFieldValue]);
				}
				return Object.fromEntries(entries);
			};

			const toPhysicalRow = (
				schemaModel: SchemaModel,
				row: DrizzleRow | null | undefined,
			): DrizzleRow | null => {
				if (!row) return row ?? null;

				const next: DrizzleRow = { ...row };
				for (const [propertyName, value] of Object.entries(schemaModel)) {
					if (
						!(value instanceof Object) ||
						!("name" in value) ||
						value.name === propertyName ||
						!(propertyName in row)
					) {
						continue;
					}
					next[value.name] = row[propertyName];
				}
				return next;
			};

			const primaryKeyOf = (
				schemaModel: SchemaModel,
				model: string,
			): ReadonlyArray<readonly [string, Column]> => {
				const entries = Object.entries(schemaModel).filter(
					([, column]) => column?.primary,
				);
				if (entries.length === 0) {
					throw new SenlyError(
						`The model "${model}" has no primary key column to read the written row back.`,
					);
				}
				return entries;
			};

			const keyMatch = (
				keys: ReadonlyArray<readonly [string, Column]>,
				row: DrizzleRow,
			): SQL | undefined =>
				and(...keys.map(([field, column]) => eq(column, row[field])));

			const updateReturning = async (
				model: string,
				clause: SQL | undefined,
				values: DrizzleRow,
			): Promise<DrizzleRow | null> => {
				const schemaModel = getSchema(model);
				if (runtime.supportsReturning) {
					const res = await db
						.update(schemaModel)
						.set(values)
						.where(clause)
						.returning()
						.execute();
					return toPhysicalRow(schemaModel, res[0] ?? null);
				}
				const keys = primaryKeyOf(schemaModel, model);
				return runtime.transaction(async (tx) => {
					const locked: DrizzleRow[] = await applyWhere(
						tx.client.select().from(schemaModel),
						clause,
					).for("update");
					const [first] = locked;
					if (!first) return null;
					const [onlyKey] = keys;
					await tx.client
						.update(schemaModel)
						.set(values)
						.where(
							keys.length === 1 && onlyKey
								? inArray(
										onlyKey[1],
										locked.map((row) => row[onlyKey[0]]),
									)
								: or(...locked.map((row) => keyMatch(keys, row))),
						)
						.execute();
					const res = await tx.client
						.select()
						.from(schemaModel)
						.where(keyMatch(keys, first))
						.limit(1)
						.execute();
					return toPhysicalRow(schemaModel, res[0] ?? null);
				});
			};

			const convertWhereClause = (
				where: Where[] | undefined,
				model: string,
			): SQL | undefined => {
				const schemaModel = getSchema(model);
				if (!where?.length) return undefined;

				const andGroup = where.filter(
					(w) => w.connector === "AND" || !w.connector,
				);
				const orGroup = where.filter((w) => w.connector === "OR");

				const mapOperator = (w: Where) => {
					const field = w.field;
					const column = getColumn(schemaModel, model, field);
					if (isWhereSubquery(w.value)) {
						const inner = getSchema(w.value.model);
						const selected = db
							.select({
								value: getColumn(inner, w.value.model, w.value.field),
							})
							.from(inner);
						const subquery = sql`${applyWhere(
							selected,
							convertWhereClause(w.value.where, w.value.model),
						)}`;
						return w.operator === "not_in"
							? notInArray(column, subquery)
							: inArray(column, subquery);
					}
					if (w.operator === "in") {
						if (!Array.isArray(w.value)) {
							throw new SenlyError(
								`The value for the field "${field}" must be an array when using the "in" operator.`,
							);
						}
						return inArray(column, w.value);
					}
					if (w.operator === "not_in") {
						if (!Array.isArray(w.value)) {
							throw new SenlyError(
								`The value for the field "${field}" must be an array when using the "not_in" operator.`,
							);
						}
						return notInArray(column, w.value);
					}
					if (w.operator === "contains") return like(column, `%${w.value}%`);
					if (w.operator === "starts_with") return like(column, `${w.value}%`);
					if (w.operator === "ends_with") return like(column, `%${w.value}`);
					if (w.operator === "lt") return lt(column, w.value);
					if (w.operator === "lte") return lte(column, w.value);
					if (w.operator === "gt") return gt(column, w.value);
					if (w.operator === "gte") return gte(column, w.value);
					if (w.operator === "ne")
						return w.value === null ? isNotNull(column) : ne(column, w.value);
					if (w.operator === "jsonb_contains")
						return runtime.dialect === "postgres"
							? sql`${column}::jsonb @> ${JSON.stringify([w.value])}::jsonb`
							: sql`json_contains(${column}, ${JSON.stringify([w.value])})`;
					return w.value === null ? isNull(column) : eq(column, w.value);
				};

				return and(
					...andGroup.map(mapOperator),
					orGroup.length ? or(...orGroup.map(mapOperator)) : undefined,
				);
			};

			const checkMissingFields = (
				schemaModel: SchemaModel,
				model: string,
				values: ModelWriteValues,
			): void => {
				if (!schemaModel) {
					throw new SenlyError(
						"Drizzle adapter failed to initialize. Drizzle Schema not found. Please provide a schema object in the adapter options object.",
					);
				}
				for (const [key, value] of Object.entries(values)) {
					if (value !== undefined && !findColumnEntry(schemaModel, key)) {
						throw new SenlyError(
							`The field "${key}" does not exist in the "${model}" Drizzle schema. Please update your drizzle schema.`,
						);
					}
				}
			};

			const applyWhere = (
				builder: DrizzleQueryBuilder,
				clause: SQL | undefined,
			): DrizzleQueryBuilder => (clause ? builder.where(clause) : builder);

			// STRUCTURAL: Drizzle query builders execute against dynamic runtime tables, so row shapes are asserted to the caller's model type here.
			const asModel = <T>(value: unknown): T => {
				// SAFETY: the query ran against the SchemaModel for the caller's model and mapped columns back to physical names.
				return value as T;
			};

			return {
				async create({ model, data: values }) {
					const schemaModel = getSchema(model);
					checkMissingFields(schemaModel, model, values);
					const schemaValues = toSchemaValues(schemaModel, values);
					if (runtime.supportsReturning) {
						const res = await db
							.insert(schemaModel)
							.values(schemaValues)
							.returning()
							.execute();
						return asModel(toPhysicalRow(schemaModel, res[0] ?? null));
					}
					const keys = primaryKeyOf(schemaModel, model);
					for (const [field, column] of keys) {
						if (schemaValues[field] === undefined && column.defaultFn) {
							// SAFETY: Drizzle column defaultFn produces a value matching the column's DrizzleFieldValue type.
							schemaValues[field] = column.defaultFn() as DrizzleFieldValue;
						}
					}
					const header = resultHeader(
						await db.insert(schemaModel).values(schemaValues).execute(),
					);
					const [onlyKey] = keys;
					const res = await db
						.select()
						.from(schemaModel)
						.where(
							keys.length === 1 && onlyKey
								? eq(onlyKey[1], schemaValues[onlyKey[0]] ?? header.insertId)
								: keyMatch(keys, schemaValues),
						)
						.limit(1)
						.execute();
					return asModel(toPhysicalRow(schemaModel, res[0] ?? null));
				},

				async findOne({ model, where }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const res = await applyWhere(db.select().from(schemaModel), clause);
					return res.length
						? asModel(toPhysicalRow(schemaModel, res[0]))
						: null;
				},

				async findMany({ model, where, sortBy, limit, offset, lock, select }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const sortFn = sortBy?.direction === "desc" ? desc : asc;

					const selected = select?.length
						? select.map((field) => getColumnEntry(schemaModel, model, field))
						: null;
					let builder = selected
						? db.select(Object.fromEntries(selected)).from(schemaModel)
						: db.select().from(schemaModel);

					if (typeof limit !== "undefined") builder = builder.limit(limit);
					if (typeof offset !== "undefined") builder = builder.offset(offset);
					if (lock) builder = builder.for(lock);
					if (sortBy?.field) {
						const sortColumn = getColumn(schemaModel, model, sortBy.field);
						const idColumn = findColumnEntry(schemaModel, "id")?.[1];
						builder =
							idColumn && idColumn !== sortColumn
								? builder.orderBy(sortFn(sortColumn), sortFn(idColumn))
								: builder.orderBy(sortFn(sortColumn));
					}

					const rows = await applyWhere(builder, clause);
					if (selected) {
						const renamed = selected.filter(
							([propertyName, column]) => column.name !== propertyName,
						);
						if (renamed.length > 0) {
							for (const row of rows) {
								for (const [propertyName, column] of renamed) {
									row[column.name] = row[propertyName];
								}
							}
						}
						return asModel(rows);
					}
					return asModel(
						rows.map((row: DrizzleRow) => toPhysicalRow(schemaModel, row)),
					);
				},

				async count({ model, where }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const res = await applyWhere(
						db.select({ count: count() }).from(schemaModel),
						clause,
					);
					return Number(res[0]?.count ?? 0);
				},

				async update({ model, where, update: values }) {
					const clause = convertWhereClause(where, model);
					const schemaValues = toSchemaValues(getSchema(model), values);
					return asModel(await updateReturning(model, clause, schemaValues));
				},

				async updateMany({ model, where, update: values }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const schemaValues = toSchemaValues(schemaModel, values);
					return affectedRowCount(
						await db.update(schemaModel).set(schemaValues).where(clause),
						runtime.supportsReturning,
						"updateMany",
						{ model, where },
					);
				},

				async updateEach({ model, key, where, rows }) {
					const schemaModel = getSchema(model);
					const keyColumn = getColumn(schemaModel, model, key);
					const clause = convertWhereClause(
						[
							...where,
							{
								field: key,
								value: rows.map((row) => row.key),
								operator: "in",
							},
						],
						model,
					);
					const written = rows.map((row) => ({
						key: row.key,
						values: new Map(
							Object.entries(row.update).filter(
								([, value]) => value !== undefined,
							),
						),
					}));
					const fields = new Set(
						written.flatMap((row) => [...row.values.keys()]),
					);
					const values: DrizzleRow = {};
					for (const field of fields) {
						const [propertyName, column] = getColumnEntry(
							schemaModel,
							model,
							field,
						);
						const branches = written.flatMap((row) =>
							row.values.has(field)
								? [
										sql`when ${param(row.key, keyColumn)} then ${param(row.values.get(field), column)}`,
									]
								: [],
						);
						values[propertyName] =
							sql`case ${keyColumn} ${sql.join(branches, sql` `)} else ${column} end`;
					}
					return affectedRowCount(
						await db.update(schemaModel).set(values).where(clause),
						runtime.supportsReturning,
						"updateMany",
						{ model, where },
					);
				},

				async delete({ model, where }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					await db.delete(schemaModel).where(clause);
				},

				async deleteMany({ model, where }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					return affectedRowCount(
						await db.delete(schemaModel).where(clause),
						runtime.supportsReturning,
						"deleteMany",
						{ model, where },
					);
				},

				async countBy({ model, where, groupBy }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const col = getColumn(schemaModel, model, groupBy);

					const res = await applyWhere(
						db.select({ key: col, count: count() }).from(schemaModel),
						clause,
					).groupBy(col);

					return res.map((r: DrizzleRow) => ({
						key: asAggregateKey(r.key),
						count: Number(r.count),
					}));
				},

				async sumBy({ model, where, groupBy, field }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const col = getColumn(schemaModel, model, groupBy);
					const summed = getColumn(schemaModel, model, field);

					const res = await applyWhere(
						db.select({ key: col, sum: sum(summed) }).from(schemaModel),
						clause,
					).groupBy(col);

					return res.map((r: DrizzleRow) => ({
						key: asAggregateKey(r.key),
						sum: asAggregateSum(r.sum),
					}));
				},

				async sumByBucket({ model, where, groupBy, field, bucket }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const col = getColumn(schemaModel, model, groupBy);
					const summed = getColumn(schemaModel, model, field);
					const stamped = getColumn(schemaModel, model, bucket.field);
					const origin = sql.raw(String(Math.trunc(bucket.origin)));
					const width = sql.raw(String(Math.trunc(bucket.width)));
					const index =
						runtime.dialect === "postgres"
							? sql`floor((date_part('epoch', ${stamped}) - ${origin}) / ${width})::bigint`
							: sql`(timestampdiff(microsecond, '1970-01-01 00:00:00', ${stamped}) - ${origin} * 1000000) div (${width} * 1000000)`;

					const res = await applyWhere(
						db
							.select({ key: col, bucket: index, sum: sum(summed) })
							.from(schemaModel),
						clause,
					).groupBy(col, index);

					return res.map((r: DrizzleRow) => ({
						key: asAggregateKey(r.key),
						bucket: Number(r.bucket),
						sum: asAggregateSum(r.sum),
					}));
				},

				async sumEach({ sums }) {
					const [first, ...rest] = sums;
					if (!first) return [];
					const firstModel = getSchema(first.model);
					const fieldEntries: Array<[string, SQL]> = [
						["s0", sum(getColumn(firstModel, first.model, first.field))],
					];
					rest.forEach(({ model, field, where }, index) => {
						const schemaModel = getSchema(model);
						const clause = convertWhereClause(where, model);
						fieldEntries.push([
							`s${index + 1}`,
							sql`(select sum(${getColumn(schemaModel, model, field)}) from ${schemaModel}${clause ? sql` where ${clause}` : sql``})`,
						]);
					});
					const fields = Object.fromEntries(fieldEntries);
					const [row] = await applyWhere(
						db.select(fields).from(firstModel),
						convertWhereClause(first.where, first.model),
					);
					return sums.map((_, index) =>
						asAggregateSum(row?.[`s${index}`] ?? null),
					);
				},

				async selectRows(build) {
					const { strings, values } = assertReadOnlyQuery(
						build(runtime.dialect),
					);
					const statement = sql.join(
						strings.flatMap((text, index) =>
							index < values.length
								? [sql.raw(text), sql`${values[index]}`]
								: [sql.raw(text)],
						),
					);
					const result = sqlReadResultSchema.parse(await db.execute(statement));
					return Array.isArray(result) ? result[0] : result.rows;
				},

				async increment({ model, where, field, by }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const [propertyName, column] = getColumnEntry(
						schemaModel,
						model,
						field,
					);
					const values: DrizzleRow = {
						[propertyName]: sql`${column} + ${by}`,
					};
					for (const [key, other] of Object.entries(schemaModel)) {
						if (key !== propertyName && other?.onUpdateFn) {
							values[key] = sql`${other}`;
						}
					}
					const row = await updateReturning(model, clause, values);
					return row ? Number(row[column.name]) : null;
				},

				async now() {
					return databaseTime(
						await db.execute(
							runtime.dialect === "postgres"
								? sql`select extract(epoch from clock_timestamp()) * 1000 as ms`
								: sql`select timestampdiff(microsecond, '1970-01-01', utc_timestamp(6)) / 1000 as ms`,
						),
					);
				},

				options: { ...config },
			};
		};

	const runtime = isDatabaseRuntime(connection)
		? connection
		: createDrizzleRuntime(connection, {
				provider: config.provider,
				schema: config.schema,
				portableSchema: config.portableSchema,
			});

	let adapterOptions: AdapterFactoryOptions | null = null;
	adapterOptions = {
		config: {
			adapterId: "drizzle",
			adapterName: "Drizzle Adapter",
			supportsUUIDs: runtime.supportsUUIDs,
			supportsArrays: runtime.supportsArrays,
			transaction:
				runtime.client.transaction instanceof Function
					? (cb) =>
							runtime.transaction((tx) => {
								const adapter = createAdapterFactory({
									config: adapterOptions!.config,
									adapter: createQueryAdapter({
										...tx,
										transaction: (run) => run(tx),
									}),
								})(lazyOptions!);
								return cb({
									...adapter,
									savepoint: createSavepointRunner((statement) =>
										tx.client.execute(sql.raw(statement)),
									),
								});
							})
					: false,
		},
		adapter: createQueryAdapter(runtime),
	};

	const adapter = createAdapterFactory(adapterOptions);

	const factory = Object.assign(
		(options: SenlyOptions): DBAdapter => {
			lazyOptions = options;
			return adapter(options);
		},
		{ schema: config.schema },
	);

	return factory;
};
