import { SenlyError } from "@senly/errors";
import type { Expression, RawBuilder, SqlBool } from "kysely";
import { sql } from "kysely";

import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import { assertReadOnlyQuery, type SqlRow } from "@/core/db/sql-query";
import {
	type DBAdapter,
	isWhereSubquery,
	type RequiredWhere,
} from "@/core/types/db/adapter";
import {
	type AdapterFactoryCreator,
	type AdapterFactoryOptions,
	createAdapterFactory,
	normalizeWhere,
} from "@/core/types/db/adapter-factory.interface";
import type {
	CustomAdapter,
	DBPrimitive,
	SenlyDBSchema,
} from "@/core/types/db/db.interface";
import { initGetFieldName } from "@/core/types/db/get-field-name";
import type { SenlyOptions } from "@/core/types/init";

import { databaseTime } from "../database-time";
import { createSavepointRunner } from "../savepoint";

const json = <T>(value: T): RawBuilder<T> => {
	return sql`CAST(${JSON.stringify(value)} AS JSONB)`;
};

import type {
	DeleteQueryBuilder,
	ExpressionBuilder,
	Kysely,
	SelectQueryBuilder,
	UpdateQueryBuilder,
} from "kysely";

interface KyselyAdapterConfig {
	transaction?: boolean | undefined;
}

// Models resolve at runtime with no generated Kysely type, so `any` stays in these aliases and rows are narrowed by `asModel`.
type AnyExpressionBuilder = ExpressionBuilder<any, any>;
type AnySelectBuilder = SelectQueryBuilder<any, any, any>;
type AnyUpdateBuilder = UpdateQueryBuilder<any, any, any, any>;
type AnyDeleteBuilder = DeleteQueryBuilder<any, any, any>;

const buildExpression = (
	eb: AnyExpressionBuilder,
	qualifiedField: string,
	operator: RequiredWhere["operator"],
	value: RequiredWhere["value"],
) => {
	switch (operator) {
		case "in": {
			const values = Array.isArray(value) ? value : [value];
			return values.length === 0
				? eb.lit(false)
				: eb(qualifiedField, "in", values);
		}
		case "not_in": {
			const values = Array.isArray(value) ? value : [value];
			return values.length === 0
				? eb.lit(true)
				: eb(qualifiedField, "not in", values);
		}
		case "contains":
			return eb(qualifiedField, "like", `%${value}%`);
		case "starts_with":
			return eb(qualifiedField, "like", `${value}%`);
		case "ends_with":
			return eb(qualifiedField, "like", `%${value}`);
		case "eq":
			return value === null
				? eb(qualifiedField, "is", null)
				: eb(qualifiedField, "=", value);
		case "ne":
			return value === null
				? eb(qualifiedField, "is not", null)
				: eb(qualifiedField, "<>", value);
		case "gt":
			return eb(qualifiedField, ">", value);
		case "gte":
			return eb(qualifiedField, ">=", value);
		case "lt":
			return eb(qualifiedField, "<", value);
		case "lte":
			return eb(qualifiedField, "<=", value);
		case "jsonb_contains":
			return eb(qualifiedField, "@>", json([value]));
		default:
			return value === null
				? eb(qualifiedField, "is", null)
				: eb(qualifiedField, "=", value);
	}
};

type FieldNameResolver = (opts: { model: string; field: string }) => string;

const conditionOf = (
	eb: AnyExpressionBuilder,
	model: string,
	w: RequiredWhere,
	getFieldName: FieldNameResolver,
): Expression<SqlBool> => {
	const qualifiedField = `${model}.${getFieldName({ model, field: w.field })}`;
	if (!isWhereSubquery(w.value)) {
		return buildExpression(eb, qualifiedField, w.operator, w.value);
	}
	const { model: inner, field, where } = w.value;
	const conditions = normalizeWhere(where);
	const andConditions = conditions.filter((c) => c.connector === "AND");
	const orConditions = conditions.filter((c) => c.connector === "OR");
	let subquery = eb
		.selectFrom(inner)
		.select(`${inner}.${getFieldName({ model: inner, field })}`);
	if (andConditions.length > 0) {
		subquery = subquery.where((sub) =>
			sub.and(
				andConditions.map((c) => conditionOf(sub, inner, c, getFieldName)),
			),
		);
	}
	if (orConditions.length > 0) {
		subquery = subquery.where((sub) =>
			sub.or(orConditions.map((c) => conditionOf(sub, inner, c, getFieldName))),
		);
	}
	return eb(
		qualifiedField,
		w.operator === "not_in" ? "not in" : "in",
		subquery,
	);
};

const applyWhereToSelect = (
	query: AnySelectBuilder,
	model: string,
	where: RequiredWhere[] | undefined,
	getFieldName: FieldNameResolver,
): AnySelectBuilder => {
	if (!where || where.length === 0) return query;

	const andConditions = where.filter((w) => w.connector === "AND");
	const orConditions = where.filter((w) => w.connector === "OR");
	if (andConditions.length > 0) {
		query = query.where((eb) =>
			eb.and(andConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(orConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	return query;
};

const applyWhereToUpdate = (
	query: AnyUpdateBuilder,
	model: string,
	where: RequiredWhere[],
	getFieldName: FieldNameResolver,
): AnyUpdateBuilder => {
	const andConditions = where.filter((w) => w.connector === "AND");
	const orConditions = where.filter((w) => w.connector === "OR");

	if (andConditions.length > 0) {
		query = query.where((eb) =>
			eb.and(andConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(orConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	return query;
};

const applyWhereToDelete = (
	query: AnyDeleteBuilder,
	model: string,
	where: RequiredWhere[],
	getFieldName: FieldNameResolver,
): AnyDeleteBuilder => {
	const andConditions = where.filter((w) => w.connector === "AND");
	const orConditions = where.filter((w) => w.connector === "OR");

	if (andConditions.length > 0) {
		query = query.where((eb) =>
			eb.and(andConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(orConditions.map((w) => conditionOf(eb, model, w, getFieldName))),
		);
	}

	return query;
};

const bigintToNumber = (val: bigint): number => {
	return val > BigInt(Number.MAX_SAFE_INTEGER)
		? Number.MAX_SAFE_INTEGER
		: Number(val);
};

type DynamicKyselyDatabase = Kysely<any>;

const bigintFieldsBySchema = new WeakMap<
	SenlyDBSchema,
	Map<string, string[]>
>();

const bigintFieldsOf = (schema: SenlyDBSchema): Map<string, string[]> => {
	const cached = bigintFieldsBySchema.get(schema);
	if (cached) return cached;
	const bigintFields = new Map<string, string[]>();
	for (const [key, table] of Object.entries(schema)) {
		const fields = Object.entries(table.fields).flatMap(([name, field]) =>
			field.bigint && field.type === "number" ? [field.fieldName ?? name] : [],
		);
		bigintFields.set(key, fields);
		bigintFields.set(table.modelName, fields);
	}
	bigintFieldsBySchema.set(schema, bigintFields);
	return bigintFields;
};

type PropertyAlias = { property: string; column: string };

const propertyAliasesBySchema = new WeakMap<
	SenlyDBSchema,
	Map<string, PropertyAlias[]>
>();

const propertyAliasesOf = (
	schema: SenlyDBSchema,
): Map<string, PropertyAlias[]> => {
	const cached = propertyAliasesBySchema.get(schema);
	if (cached) return cached;
	const propertyAliases = new Map<string, PropertyAlias[]>();
	for (const [key, table] of Object.entries(schema)) {
		const aliases = Object.entries(table.fields).flatMap(([name, field]) =>
			field.fieldName && field.fieldName !== name
				? [{ property: name, column: field.fieldName }]
				: [],
		);
		propertyAliases.set(key, aliases);
		propertyAliases.set(table.modelName, aliases);
	}
	propertyAliasesBySchema.set(schema, propertyAliases);
	return propertyAliases;
};

type IdGenerator = () => DBPrimitive;

const idGeneratorsBySchema = new WeakMap<
	SenlyDBSchema,
	Map<string, IdGenerator>
>();

const idGeneratorsOf = (schema: SenlyDBSchema): Map<string, IdGenerator> => {
	const cached = idGeneratorsBySchema.get(schema);
	if (cached) return cached;
	const generators = new Map<string, IdGenerator>();
	for (const [key, table] of Object.entries(schema)) {
		const generate = table.fields.id?.defaultValue;
		if (!(generate instanceof Function)) continue;
		generators.set(key, generate);
		generators.set(table.modelName, generate);
	}
	idGeneratorsBySchema.set(schema, generators);
	return generators;
};

const modelsWithIdBySchema = new WeakMap<SenlyDBSchema, Set<string>>();

const modelsWithIdOf = (schema: SenlyDBSchema): Set<string> => {
	const cached = modelsWithIdBySchema.get(schema);
	if (cached) return cached;
	const models = new Set<string>();
	for (const [key, table] of Object.entries(schema)) {
		if (!table.fields.id) continue;
		models.add(key);
		models.add(table.modelName);
	}
	modelsWithIdBySchema.set(schema, models);
	return models;
};

type OnUpdateField = { column: string; onUpdate: () => DBPrimitive };

const onUpdateFieldsBySchema = new WeakMap<
	SenlyDBSchema,
	Map<string, OnUpdateField[]>
>();

const onUpdateFieldsOf = (
	schema: SenlyDBSchema,
): Map<string, OnUpdateField[]> => {
	const cached = onUpdateFieldsBySchema.get(schema);
	if (cached) return cached;
	const onUpdateFields = new Map<string, OnUpdateField[]>();
	for (const [key, table] of Object.entries(schema)) {
		const fields = Object.entries(table.fields).flatMap(([name, field]) =>
			field.onUpdate
				? [{ column: field.fieldName ?? name, onUpdate: field.onUpdate }]
				: [],
		);
		onUpdateFields.set(key, fields);
		onUpdateFields.set(table.modelName, fields);
	}
	onUpdateFieldsBySchema.set(schema, onUpdateFields);
	return onUpdateFields;
};

export const kyselyAdapter = (
	db: DynamicKyselyDatabase,
	config?: KyselyAdapterConfig | undefined,
) => {
	let lazyOptions: SenlyOptions | null = null;

	const createCustomAdapter = (
		db: DynamicKyselyDatabase,
	): AdapterFactoryCreator => {
		return ({ schema }): CustomAdapter => {
			const getFieldName = initGetFieldName({ schema });

			const bigintFields = bigintFieldsOf(schema);
			const propertyAliases = propertyAliasesOf(schema);
			const idGenerators = idGeneratorsOf(schema);
			const modelsWithId = modelsWithIdOf(schema);
			const onUpdateFields = onUpdateFieldsOf(schema);

			type KyselyFieldValue =
				| DBPrimitive
				| bigint
				| RawBuilder<unknown>
				| Uint8Array
				| readonly string[]
				| readonly number[];

			type KyselyRow = Record<string, KyselyFieldValue>;

			type KyselyUpdateValues =
				| ModelMap[ModelName]["update"]
				| Record<string, RawBuilder<unknown>>;

			const updateTable = (model: string): AnyUpdateBuilder => {
				// SAFETY: models resolve at runtime with no generated Kysely table map, so updateTable returns the dynamic update builder.
				return db.updateTable(model) as AnyUpdateBuilder;
			};

			const isStringOrBigInt = (
				value: KyselyFieldValue,
			): value is string | bigint => {
				const tag = Object.prototype.toString.call(value);
				return tag === "[object String]" || tag === "[object BigInt]";
			};

			const asAggregateKey = (value: KyselyFieldValue): string | number => {
				// SAFETY: GROUP BY columns in countBy/sumBy/sumByBucket hold string or numeric keys.
				return value as string | number;
			};

			const asAggregateSum = (
				value: KyselyFieldValue,
			): number | string | bigint | null => {
				// SAFETY: SQL SUM() returns a number, decimal string, bigint, or null when no rows match.
				return value as number | string | bigint | null;
			};

			const stampOnUpdate = (
				model: string,
				values: KyselyUpdateValues,
			): KyselyUpdateValues | KyselyRow => {
				const fields = onUpdateFields.get(model);
				if (!fields?.length) return values;
				// SAFETY: KyselyUpdateValues entries hold DB primitives, JSON values, or Kysely RawBuilders.
				const entries = new Map<string, KyselyFieldValue>(
					Object.entries(values) as Array<[string, KyselyFieldValue]>,
				);
				for (const { column, onUpdate } of fields) {
					if (entries.get(column) === undefined)
						entries.set(column, onUpdate());
				}
				return Object.fromEntries(entries);
			};

			const decodeRow = (model: string, row: KyselyRow): KyselyRow => {
				const fields = bigintFields.get(model);
				const aliases = propertyAliases.get(model);
				if (!fields?.length && !aliases?.length) return row;
				const decoded = Object.assign<KyselyRow, KyselyRow>({}, row);
				for (const field of fields ?? []) {
					const value = decoded[field];
					if (!isStringOrBigInt(value)) continue;
					const number = Number(value);
					if (!Number.isSafeInteger(number)) {
						throw new SenlyError(
							`${model}.${field} value ${String(value)} cannot be represented exactly`,
						);
					}
					decoded[field] = number;
				}
				for (const { property, column } of aliases ?? []) {
					if (column in decoded) decoded[property] = decoded[column];
				}
				return decoded;
			};

			// STRUCTURAL: the one place a `Kysely<any>` row is asserted to the caller's model type.
			const asModel = <T>(model: string, value: unknown): T => {
				if (Array.isArray(value)) {
					// SAFETY: Kysely findMany returns an array of row objects matching the queried model.
					return value.map((row: KyselyRow) => decodeRow(model, row)) as T;
				}
				if (value instanceof Object) {
					// SAFETY: Kysely create/findOne/update returns a row object matching the queried model.
					return decodeRow(model, value as KyselyRow) as T;
				}
				// SAFETY: null/undefined pass through unchanged when no row matched.
				return value as T;
			};

			return {
				async create({ data, model }) {
					const generateId = idGenerators.get(model);
					const values =
						generateId && (!("id" in data) || data.id === undefined)
							? { ...data, id: generateId() }
							: data;
					const res = await db
						.insertInto(model)
						.values(values)
						.returningAll()
						.executeTakeFirst();
					return asModel(model, res);
				},

				async findOne({ model, where, select }) {
					const filtered = applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					);

					if (select && select.length > 0) {
						const res = await filtered
							.select(select.map((f) => getFieldName({ model, field: f })))
							.executeTakeFirst();
						return asModel(model, res ?? null);
					}

					const res = await filtered.selectAll().executeTakeFirst();
					return asModel(model, res ?? null);
				},

				async findMany({ model, where, limit, sortBy, offset, lock, select }) {
					let query = applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					);

					if (sortBy?.field) {
						const sortColumn = getFieldName({ model, field: sortBy.field });
						const idColumn = getFieldName({ model, field: "id" });
						query = query.orderBy(sortColumn, sortBy.direction);
						if (sortColumn !== idColumn && modelsWithId.has(model)) {
							query = query.orderBy(idColumn, sortBy.direction);
						}
					}
					if (limit !== undefined) {
						query = query.limit(limit);
					}
					if (offset !== undefined) {
						query = query.offset(offset);
					}
					if (lock === "share") query = query.forShare();
					if (lock === "update") query = query.forUpdate();

					const res = await (
						select?.length
							? query.select(
									select.map((f) => getFieldName({ model, field: f })),
								)
							: query.selectAll()
					).execute();
					return asModel(model, res ?? []);
				},

				async update({ model, where, update: values }) {
					const query = applyWhereToUpdate(
						updateTable(model).set(stampOnUpdate(model, values)),
						model,
						where,
						getFieldName,
					);
					const res = await query.returningAll().executeTakeFirst();
					return asModel(model, res ?? null);
				},

				async updateMany({ model, where, update: values }) {
					const query = applyWhereToUpdate(
						updateTable(model).set(stampOnUpdate(model, values)),
						model,
						where,
						getFieldName,
					);
					const { numUpdatedRows } = await query.executeTakeFirstOrThrow();
					return bigintToNumber(numUpdatedRows);
				},

				async updateEach({ model, key, where, rows }) {
					const keyColumn = getFieldName({ model, field: key });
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
					const values: Record<string, RawBuilder<unknown>> = {};
					for (const field of fields) {
						const column = getFieldName({ model, field });
						const branches = written.flatMap((row) => {
							if (!row.values.has(field)) return [];
							const value = row.values.get(field);
							return [
								sql`when ${row.key} then ${value instanceof Object && !(value instanceof Date) ? json(value) : value}`,
							];
						});
						values[column] =
							sql`case ${sql.ref(keyColumn)} ${sql.join(branches, sql` `)} else ${sql.ref(column)} end`;
					}
					const query = applyWhereToUpdate(
						updateTable(model).set(stampOnUpdate(model, values)),
						model,
						[
							...where,
							{
								field: key,
								value: rows.map((row) => row.key),
								operator: "in",
								connector: "AND",
							},
						],
						getFieldName,
					);
					const { numUpdatedRows } = await query.executeTakeFirstOrThrow();
					return bigintToNumber(numUpdatedRows);
				},

				async count({ model, where }) {
					const query = applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					);
					const res = await query
						.select(db.fn.countAll().as("count"))
						.executeTakeFirstOrThrow();
					return Number(res.count);
				},

				async countBy({ model, where, groupBy }) {
					const groupByField = getFieldName({ model, field: groupBy });

					const query = applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					);

					const res = await query
						.select([groupByField, db.fn.count("id").as("count")])
						.groupBy(groupByField)
						.execute();

					return res.map((r: KyselyRow) => ({
						key: asAggregateKey(r[groupByField]),
						count: Number(r.count),
					}));
				},

				async sumBy({ model, where, groupBy, field }) {
					const groupByField = getFieldName({ model, field: groupBy });
					const sumField = getFieldName({ model, field });

					const query = applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					);

					const res = await query
						.select([groupByField, db.fn.sum(sumField).as("sum")])
						.groupBy(groupByField)
						.execute();

					return res.map((r: KyselyRow) => ({
						key: asAggregateKey(r[groupByField]),
						sum: asAggregateSum(r.sum),
					}));
				},

				async sumByBucket({ model, where, groupBy, field, bucket }) {
					const groupByField = getFieldName({ model, field: groupBy });
					const sumField = getFieldName({ model, field });
					const bucketField = getFieldName({ model, field: bucket.field });
					const index = sql<number>`floor((date_part('epoch', ${sql.ref(bucketField)}) - ${sql.lit(bucket.origin)}) / ${sql.lit(bucket.width)})::bigint`;

					const res = await applyWhereToSelect(
						db.selectFrom(model),
						model,
						where,
						getFieldName,
					)
						.select([
							groupByField,
							index.as("bucket"),
							db.fn.sum(sumField).as("sum"),
						])
						.groupBy([groupByField, index])
						.execute();

					return res.map((r: KyselyRow) => ({
						key: asAggregateKey(r[groupByField]),
						bucket: Number(r.bucket),
						sum: asAggregateSum(r.sum),
					}));
				},

				async sumEach({ sums }) {
					if (sums.length === 0) return [];
					const row = await db
						.selectNoFrom(
							sums.map(({ model, field, where }, index) =>
								applyWhereToSelect(
									db.selectFrom(model),
									model,
									where,
									getFieldName,
								)
									.select(
										db.fn
											.sum(`${model}.${getFieldName({ model, field })}`)
											.as("sum"),
									)
									.as(`s${index}`),
							),
						)
						.executeTakeFirstOrThrow();
					return sums.map((_, index) =>
						asAggregateSum(row[`s${index}`] ?? null),
					);
				},

				async selectRows(build) {
					const { strings, values } = assertReadOnlyQuery(build("postgres"));
					const statement = sql.join<SqlRow>(
						strings.flatMap((text, index) =>
							index < values.length
								? [sql.raw(text), values[index]]
								: [sql.raw(text)],
						),
						sql.raw(""),
					);
					return (await statement.execute(db)).rows;
				},

				async increment({ model, where, field, by }) {
					const column = getFieldName({ model, field });
					const query = applyWhereToUpdate(
						updateTable(model).set((eb) => ({
							[column]: eb(column, "+", by),
						})),
						model,
						where,
						getFieldName,
					);
					const res = await query.returning(column).executeTakeFirst();
					return res ? Number(res[column]) : null;
				},

				async now() {
					return databaseTime(
						await sql`select extract(epoch from clock_timestamp()) * 1000 as ms`.execute(
							db,
						),
					);
				},

				async delete({ model, where }) {
					const query = applyWhereToDelete(
						db.deleteFrom(model),
						model,
						where,
						getFieldName,
					);
					await query.execute();
				},

				async deleteMany({ model, where }) {
					const query = applyWhereToDelete(
						db.deleteFrom(model),
						model,
						where,
						getFieldName,
					);
					const { numDeletedRows } = await query.executeTakeFirstOrThrow();
					return bigintToNumber(numDeletedRows);
				},
			};
		};
	};

	let adapterOptions: AdapterFactoryOptions | null = null;
	adapterOptions = {
		config: {
			adapterId: "kysely",
			adapterName: "Kysely Adapter",
			supportsBooleans: true,
			supportsDates: true,
			supportsJSON: true,
			supportsArrays: true,
			supportsUUIDs: true,
			transaction:
				config?.transaction !== false
					? (cb) =>
							db.transaction().execute((trx) => {
								const adapter = createAdapterFactory({
									config: adapterOptions!.config,
									adapter: createCustomAdapter(trx),
								})(lazyOptions!);
								return cb({
									...adapter,
									savepoint: createSavepointRunner((statement) =>
										sql.raw(statement).execute(trx),
									),
								});
							})
					: false,
		},
		adapter: createCustomAdapter(db),
	};

	const adapter = createAdapterFactory(adapterOptions);

	return (options: SenlyOptions): DBAdapter<SenlyOptions> => {
		lazyOptions = options;
		return adapter(options);
	};
};
