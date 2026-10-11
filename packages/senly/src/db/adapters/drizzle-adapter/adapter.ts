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
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type {
	AdapterFactoryCreator,
	AdapterFactoryOptions,
} from "@/core/types/db/adapter-factory.interface";
import { createAdapterFactory } from "@/core/types/db/adapter-factory.interface";
import type { SenlyOptions } from "@/core/types/init";

import type { SchemaIR } from "../../runtime/drizzle-ir";

/** @deprecated Use {@link DatabaseConnection}. */
export type DB = DatabaseConnection;

type SchemaModel = Record<string, Column>;

export interface DrizzleAdapterConfig {
	schema?: Record<string, unknown>;
	portableSchema?: SchemaIR | SchemaInput;
	/** Detected from the connection when omitted; ignored when a prebuilt {@link DatabaseRuntime} is passed. */
	provider?: "pg" | "mysql";
	/** Accepted for configuration symmetry; transactions always come from the runtime. */
	transaction?: boolean;
}

// Only a prebuilt runtime carries these members; raw Drizzle databases expose none of them.
const isDatabaseRuntime = (
	value: DatabaseConnection | DatabaseRuntime,
): value is DatabaseRuntime =>
	typeof (value as DatabaseRuntime).schemaSource === "function" &&
	typeof (value as DatabaseRuntime).transaction === "function" &&
	"client" in value &&
	"dialect" in value;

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

			const getColumn = (
				schemaModel: SchemaModel,
				model: string,
				field: string,
			): Column => {
				const entry = findColumnEntry(schemaModel, field);
				if (!entry) {
					throw new SenlyError(
						`The field "${field}" does not exist in the schema for the model "${model}". Please update your schema.`,
					);
				}
				return entry[1];
			};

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

			const withReturning = async (
				model: string,
				builder: DrizzleQueryBuilder,
				data: Record<string, unknown>,
				where?: Where[],
			): Promise<DrizzleRow | null> => {
				const schemaModel = getSchema(model);

				if (runtime.supportsReturning) {
					const res = await builder.returning().execute();
					return toPhysicalRow(schemaModel, res[0] ?? null);
				}

				// Without RETURNING (MySQL), execute and then re-fetch the row.
				await builder.execute();

				if (where?.length) {
					const updatedWhere = where.map((w) =>
						data[w.field] !== undefined
							? { ...w, value: data[w.field] as Where["value"] }
							: w,
					);
					const clause = convertWhereClause(updatedWhere, model);
					const res = await db.select().from(schemaModel).where(clause);
					return toPhysicalRow(schemaModel, res[0] ?? null);
				}

				if (data.id) {
					const res = await db
						.select()
						.from(schemaModel)
						.where(eq(schemaModel.id!, data.id))
						.limit(1)
						.execute();
					return toPhysicalRow(schemaModel, res[0] ?? null);
				}

				// Last resort for MySQL inserts without a known id.
				const idRows = (await db.execute(
					sql`SELECT LAST_INSERT_ID() as insertId`,
				)) as ReadonlyArray<{ insertId: number }>;
				const insertId = idRows[0]?.insertId;
				const res = await db
					.select()
					.from(schemaModel)
					.where(eq(schemaModel.id!, insertId))
					.limit(1)
					.execute();
				return toPhysicalRow(schemaModel, res[0] ?? null);
			};

			// Drizzle's `where` takes one condition, so the list compiles to a single clause; separate arguments would drop the OR group.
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
						return sql`${column}::jsonb @> ${JSON.stringify([w.value])}::jsonb`;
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

			// The one place a physical row is asserted to the caller's model type.
			const asModel = <T>(value: unknown): T => value as T;

			return {
				async create({ model, data: values }) {
					const schemaModel = getSchema(model);
					checkMissingFields(schemaModel, model, values);
					const schemaValues = toSchemaValues(schemaModel, values);
					const res = await db
						.insert(schemaModel)
						.values(schemaValues)
						.returning()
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

				async findMany({ model, where, sortBy, limit, offset, lock }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const sortFn = sortBy?.direction === "desc" ? desc : asc;

					let builder = db.select().from(schemaModel);

					if (typeof limit !== "undefined") builder = builder.limit(limit);
					if (typeof offset !== "undefined") builder = builder.offset(offset);
					if (lock === "share") builder = builder.for("share");
					if (sortBy?.field) {
						const sortColumn = getColumn(schemaModel, model, sortBy.field);
						const idColumn = findColumnEntry(schemaModel, "id")?.[1];
						// Ties on the sort field fall back to `id`, so every sorted page is deterministic.
						builder =
							idColumn && idColumn !== sortColumn
								? builder.orderBy(sortFn(sortColumn), sortFn(idColumn))
								: builder.orderBy(sortFn(sortColumn));
					}

					const rows = await applyWhere(builder, clause);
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
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const data = values as Record<string, unknown>;
					const schemaValues = toSchemaValues(schemaModel, data);
					const builder = db
						.update(schemaModel)
						.set(schemaValues)
						.where(clause);
					return asModel(await withReturning(model, builder, data, where));
				},

				async updateMany({ model, where, update: values }) {
					const schemaModel = getSchema(model);
					const clause = convertWhereClause(where, model);
					const schemaValues = toSchemaValues(
						schemaModel,
						values as Record<string, unknown>,
					);
					return asModel(
						await db.update(schemaModel).set(schemaValues).where(clause),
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
					// Delete returns a driver-specific result (pg `rowCount`, mysql `affectedRows`), not rows.
					const res: unknown = await db.delete(schemaModel).where(clause);

					let deleteCount: unknown = 0;
					if (res && typeof res === "object" && "rowCount" in res)
						deleteCount = (res as { rowCount: unknown }).rowCount;
					else if (Array.isArray(res)) deleteCount = res.length;
					else if (
						res &&
						typeof res === "object" &&
						("affectedRows" in res || "rowsAffected" in res || "changes" in res)
					) {
						const r = res as {
							affectedRows?: unknown;
							rowsAffected?: unknown;
							changes?: unknown;
						};
						deleteCount = r.affectedRows ?? r.rowsAffected ?? r.changes;
					}

					if (typeof deleteCount !== "number") {
						throw new ApiError(
							"[Drizzle Adapter] The result of the deleteMany operation is not a number. " +
								"This is likely a bug in the adapter. Please report this issue to the Senly team.",
							"DRIZZLE_ADAPTER_DELETE_MANY_INVALID_RESULT",
							500,
							{ res, model, where },
						);
					}
					return deleteCount;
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
			transaction: (cb) =>
				runtime.transaction((tx) => {
					const adapter = createAdapterFactory({
						config: adapterOptions!.config,
						adapter: createQueryAdapter(tx),
					})(lazyOptions!);
					return cb(adapter);
				}),
		},
		adapter: createQueryAdapter(runtime),
	};

	const adapter = createAdapterFactory(adapterOptions);

	const factory = (options: SenlyOptions): DBAdapter => {
		lazyOptions = options;
		return adapter(options);
	};

	// Exposes the schema to Senly Studio; set as a property because the factory itself must stay callable.
	(factory as unknown as { schema?: Record<string, unknown> }).schema =
		config.schema;

	return factory;
};
