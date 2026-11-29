import { ApiError, SenlyError } from "@senly/errors";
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

import type { SchemaIR } from "../../runtime/drizzle-ir";
import { databaseTime } from "../database-time";
import { createSavepointRunner } from "../savepoint";

export type DB = DatabaseConnection;

type SchemaModel = Record<string, Column>;

export interface DrizzleAdapterConfig {
	schema?: Record<string, unknown>;
	portableSchema?: SchemaIR | SchemaInput;
	provider?: "pg" | "mysql";
	transaction?: boolean;
}

const isDatabaseRuntime = (
	value: DatabaseConnection | DatabaseRuntime,
): value is DatabaseRuntime =>
	typeof (value as DatabaseRuntime).schemaSource === "function" &&
	typeof (value as DatabaseRuntime).transaction === "function" &&
	"client" in value &&
	"dialect" in value;

interface MySqlResultHeader {
	insertId: number;
	affectedRows: number;
}

// SAFETY: mysql2 resolves a write to [ResultSetHeader, fields], and the header carries insertId and affectedRows.
const resultHeader = (result: unknown): MySqlResultHeader =>
	(Array.isArray(result) ? result[0] : result) as MySqlResultHeader;

const WRITE_COUNT_ERRORS = {
	updateMany: "DRIZZLE_ADAPTER_UPDATE_MANY_INVALID_RESULT",
	deleteMany: "DRIZZLE_ADAPTER_DELETE_MANY_INVALID_RESULT",
} as const;

const countFrom = (res: unknown): unknown => {
	if (Array.isArray(res)) return res.length;
	if (!res || typeof res !== "object") return undefined;
	if ("rowCount" in res) return res.rowCount;
	if ("affectedRows" in res) return res.affectedRows;
	if ("rowsAffected" in res) return res.rowsAffected;
	if ("changes" in res) return res.changes;
	return undefined;
};

const affectedRowCount = (
	raw: unknown,
	supportsReturning: boolean,
	operation: keyof typeof WRITE_COUNT_ERRORS,
	context: { model: string; where: unknown },
): number => {
	const res = supportsReturning ? raw : resultHeader(raw);
	const count = countFrom(res);
	if (typeof count !== "number") {
		throw new ApiError(
			`[Drizzle Adapter] The result of the ${operation} operation is not a number. ` +
				"This is likely a bug in the adapter. Please report this issue to the Senly team.",
			WRITE_COUNT_ERRORS[operation],
			500,
			{ res, ...context },
		);
	}
	return count;
};

export const drizzleAdapter = (
	connection: DatabaseConnection | DatabaseRuntime,
	config: DrizzleAdapterConfig = {},
) => {
	let lazyOptions: SenlyOptions | null = null;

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

				if (schemaSource[model]) return schemaSource[model] as SchemaModel;

				for (const [, value] of Object.entries(schemaSource)) {
					if (
						value &&
						typeof value === "object" &&
						Symbol.for("drizzle:Name") in value &&
						(value as Record<symbol, unknown>)[Symbol.for("drizzle:Name")] ===
							model
					) {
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
						value &&
						typeof value === "object" &&
						"name" in value &&
						value.name === field,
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
				values: Record<string, unknown>,
			): DrizzleRow => {
				const next: DrizzleRow = {};
				for (const [field, value] of Object.entries(values)) {
					const entry = findColumnEntry(schemaModel, field);
					next[entry?.[0] ?? field] = value;
				}
				return next;
			};

			const toPhysicalRow = (
				schemaModel: SchemaModel,
				row: DrizzleRow | null | undefined,
			): DrizzleRow | null => {
				if (!row) return row ?? null;

				const next: DrizzleRow = { ...row };
				for (const [propertyName, value] of Object.entries(schemaModel)) {
					if (
						!value ||
						typeof value !== "object" ||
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
				values: Record<string, unknown>,
			): void => {
				if (!schemaModel) {
					throw new SenlyError(
						"Drizzle adapter failed to initialize. Drizzle Schema not found. Please provide a schema object in the adapter options object.",
					);
				}
				for (const key in values) {
					if (values[key] !== undefined && !findColumnEntry(schemaModel, key)) {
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

			const asModel = <T>(value: unknown): T => value as T;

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
							schemaValues[field] = column.defaultFn();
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
							for (const row of rows as DrizzleRow[]) {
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
					const schemaValues = toSchemaValues(
						getSchema(model),
						values as Record<string, unknown>,
					);
					return asModel(await updateReturning(model, clause, schemaValues));
				},

				async updateMany({ model, where, update: values }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const schemaValues = toSchemaValues(
						schemaModel,
						values as Record<string, unknown>,
					);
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
						key: r.key as string | number,
						count: typeof r.count === "number" ? r.count : Number(r.count),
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
						key: r.key as string | number,
						sum: r.sum as number | string | bigint | null,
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
							? sql`floor((extract(epoch from ${stamped}) - ${origin}) / ${width})::bigint`
							: sql`(timestampdiff(microsecond, '1970-01-01 00:00:00', ${stamped}) - ${origin} * 1000000) div (${width} * 1000000)`;

					const res = await applyWhere(
						db
							.select({ key: col, bucket: index, sum: sum(summed) })
							.from(schemaModel),
						clause,
					).groupBy(col, index);

					return res.map((r: DrizzleRow) => ({
						key: r.key as string | number,
						bucket: Number(r.bucket),
						sum: r.sum as number | string | bigint | null,
					}));
				},

				async sumEach({ sums }) {
					const [first, ...rest] = sums;
					if (!first) return [];
					const firstModel = getSchema(first.model);
					const fields: Record<string, unknown> = {
						s0: sum(getColumn(firstModel, first.model, first.field)),
					};
					rest.forEach(({ model, field, where }, index) => {
						const schemaModel = getSchema(model);
						const clause = convertWhereClause(where, model);
						fields[`s${index + 1}`] =
							sql`(select sum(${getColumn(schemaModel, model, field)}) from ${schemaModel}${clause ? sql` where ${clause}` : sql``})`;
					});
					const [row] = await applyWhere(
						db.select(fields).from(firstModel),
						convertWhereClause(first.where, first.model),
					);
					return sums.map(
						(_, index) =>
							(row?.[`s${index}`] ?? null) as number | string | bigint | null,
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
				typeof runtime.client.transaction === "function"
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

	const factory = (options: SenlyOptions): DBAdapter => {
		lazyOptions = options;
		return adapter(options);
	};

	(factory as unknown as { schema?: Record<string, unknown> }).schema =
		config.schema;

	return factory;
};
