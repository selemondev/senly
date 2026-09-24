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
	/**
	 * Whether to execute multiple operations in a transaction.
	 * @default true
	 */
	transaction?: boolean | undefined;
}

// The dynamic-schema boundary. Kysely is generic over a *typed* database schema,
// but Senly resolves models and fields at runtime and ships no generated DB type,
// so these query builders are intentionally untyped over columns. The `any` is
// quarantined into these four aliases (and `DynamicKyselyDatabase` below) instead
// of being sprinkled across every helper signature; result rows are narrowed back
// to model types via `asModel`. Removing it requires generating a Kysely schema —
// a separate effort.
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

/**
 * Apply RequiredWhere[] conditions to a SelectQueryBuilder.
 *
 * IMPORTANT: This must be called immediately after db.selectFrom(model)
 * BEFORE .select(), .selectAll(), .limit(), .offset(), .orderBy() etc.
 * This keeps the builder type consistent and avoids Kysely's union type error.
 */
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

/**
 * Apply RequiredWhere[] conditions to an UpdateQueryBuilder.
 */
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

/**
 * Apply RequiredWhere[] conditions to a DeleteQueryBuilder.
 */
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

// NOTE: Kysely is generic over a *typed* database schema, but Senly resolves
// models and fields dynamically and ships no generated DB type. `Kysely<any>`
// is therefore the deliberate dynamic-schema boundary for this adapter; the
// result rows it produces are narrowed back to model types via `asModel`
// below. (Removing it requires generating a Kysely schema — a separate effort.)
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

			// STRUCTURAL: the one explicit place a physical row is asserted to the
			// caller's model type. The rows arriving here come out of `Kysely<any>`
			// (see the dynamic-schema note above): Senly ships no generated Kysely
			// database type, so there is no row type to name on the way in. `T` is
			// inferred from each method's declared return type, which is what keeps
			// the assertion honest.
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
					// Apply where FIRST, before select/selectAll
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

				async findMany({ model, where, limit, sortBy, offset }) {
					// Apply where FIRST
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
						// Rows that tie on the sort field come back in `id` order, in the
						// same direction, so every page of a sorted list is deterministic.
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

					const res = await query.selectAll().execute();
					return asModel(res ?? []);
				},

				async update({ model, where, update: values }) {
					const query = applyWhereToUpdate(
						// Dynamic-schema boundary: `model: M` (a union over every ModelName)
						// makes Kysely resolve `.set()` against every table alias at once,
						// blowing its overload-instantiation depth (TS2589). Widen the table
						// to `string` and the builder to `AnyUpdateBuilder` so `.set()` stays
						// shallow — columns are already untyped at this boundary (see note).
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
						// Dynamic-schema boundary: `model: M` (a union over every ModelName)
						// makes Kysely resolve `.set()` against every table alias at once,
						// blowing its overload-instantiation depth (TS2589). Widen the table
						// to `string` and the builder to `AnyUpdateBuilder` so `.set()` stays
						// shallow — columns are already untyped at this boundary (see note).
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
