import type { RawBuilder } from "kysely";
import { sql } from "kysely";

import type { DBAdapter, RequiredWhere } from "@/core/types/db/adapter";
import type {
	AdapterFactoryCreator,
	AdapterFactoryOptions,
} from "@/core/types/db/adapter-factory.interface";
import { createAdapterFactory } from "@/core/types/db/adapter-factory.interface";
import type { CustomAdapter } from "@/core/types/db/db.interface";
import { initGetFieldName } from "@/core/types/db/get-field-name";
import type { SenlyOptions } from "@/core/types/init";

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
		case "in":
			return eb(qualifiedField, "in", Array.isArray(value) ? value : [value]);
		case "not_in":
			return eb(
				qualifiedField,
				"not in",
				Array.isArray(value) ? value : [value],
			);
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

// Call right after `selectFrom(model)`, before `.select()` or `.limit()`, or Kysely's builder type becomes a failing union.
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
			eb.and(
				andConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(
				orConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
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
			eb.and(
				andConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(
				orConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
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
			eb.and(
				andConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
		);
	}

	if (orConditions.length > 0) {
		query = query.where((eb) =>
			eb.or(
				orConditions.map((w) =>
					buildExpression(
						eb,
						`${model}.${getFieldName({ model, field: w.field })}`,
						w.operator,
						w.value,
					),
				),
			),
		);
	}

	return query;
};

const bigintToNumber = (val: bigint): number => {
	return val > BigInt(Number.MAX_SAFE_INTEGER)
		? Number.MAX_SAFE_INTEGER
		: Number(val);
};

// The deliberate dynamic-schema boundary; see the `Any*Builder` aliases.
type DynamicKyselyDatabase = Kysely<any>;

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

			// STRUCTURAL: the one place a `Kysely<any>` row is asserted to the caller's model type.
			const asModel = <T>(value: unknown): T => value as T;

			return {
				async create({ data, model }) {
					const res = await db
						.insertInto(model)
						.values(data)
						.returningAll()
						.executeTakeFirst();
					return asModel(res);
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
						return asModel(res ?? null);
					}

					const res = await filtered.selectAll().executeTakeFirst();
					return asModel(res ?? null);
				},

				async findMany({ model, where, limit, sortBy, offset, lock }) {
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
						// Ties on the sort field fall back to `id`, so every sorted page is deterministic.
						if (sortColumn !== idColumn) {
							query = query.orderBy(idColumn, sortBy.direction);
						}
					}
					if (limit !== undefined) {
						query = query.limit(limit);
					}
					if (offset !== undefined) {
						query = query.offset(offset);
					}
					if (lock === "share") {
						query = query.forShare();
					}

					const res = await query.selectAll().execute();
					return asModel(res ?? []);
				},

				async update({ model, where, update: values }) {
					const query = applyWhereToUpdate(
						// Widen to `string`: a union `model` makes Kysely check `.set()` against every table and hit TS2589.
						(db.updateTable(model as string) as AnyUpdateBuilder).set(
							values as Record<string, unknown>,
						),
						model,
						where,
						getFieldName,
					);
					const res = await query.returningAll().executeTakeFirst();
					return asModel(res ?? null);
				},

				async updateMany({ model, where, update: values }) {
					const query = applyWhereToUpdate(
						// Widen to `string`: a union `model` makes Kysely check `.set()` against every table and hit TS2589.
						(db.updateTable(model as string) as AnyUpdateBuilder).set(
							values as Record<string, unknown>,
						),
						model,
						where,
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
						.select(db.fn.count("id").as("count"))
						.executeTakeFirstOrThrow();
					return typeof res.count === "bigint"
						? Number(res.count)
						: Number(res.count);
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

					return res.map((r: Record<string, unknown>) => ({
						key: r[groupByField] as string | number,
						count:
							typeof r.count === "bigint" ? Number(r.count) : Number(r.count),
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

					return res.map((r: Record<string, unknown>) => ({
						key: r[groupByField] as string | number,
						sum: r.sum as number | string | bigint | null,
					}));
				},

				async increment({ model, where, field, by }) {
					const column = getFieldName({ model, field });
					const query = applyWhereToUpdate(
						// Widen to `string`: a union `model` makes Kysely check `.set()` against every table and hit TS2589.
						(db.updateTable(model as string) as AnyUpdateBuilder).set((eb) => ({
							[column]: eb(column, "+", by),
						})),
						model,
						where,
						getFieldName,
					);
					const res = await query.returning(column).executeTakeFirst();
					return res ? Number(res[column]) : null;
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
								return cb(adapter);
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
