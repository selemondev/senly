import { SenlyError } from "@senly/errors";

import { getTables } from "@/core/db/get-tables";
import { exactInteger } from "@/core/utils/exact-integer";

import type { SenlyOptions } from "../init";
import {
	type DBAdapter,
	type DBTransactionAdapter,
	isWhereSubquery,
	type RequiredWhere,
	type Where,
} from "./adapter";
import type { CustomAdapter, SenlyDBSchema } from "./db.interface";

export interface AdapterFactoryConfig {
	adapterId: string;
	adapterName?: string;
	supportsNumericIds?: boolean | undefined;
	supportsUUIDs?: boolean | undefined;
	supportsJSON?: boolean | undefined;
	supportsDates?: boolean | undefined;
	supportsBooleans?: boolean | undefined;
	supportsArrays?: boolean | undefined;
	transaction?:
		| false
		| (<R>(callback: (trx: DBTransactionAdapter) => Promise<R>) => Promise<R>);
}

export interface AdapterFactoryOptions {
	config: AdapterFactoryConfig;
	adapter: AdapterFactoryCreator;
}

export type AdapterFactoryCreator = (context: {
	options: SenlyOptions;
	schema: SenlyDBSchema;
}) => CustomAdapter;

export type AdapterFactory = (options: SenlyOptions) => DBAdapter<SenlyOptions>;

export const normalizeWhere = (where: Where[]): RequiredWhere[] => {
	return where.map((w) => {
		const { field, value, operator = "eq", connector = "AND" } = w;

		if (isWhereSubquery(value)) {
			if (operator !== "in" && operator !== "not_in") {
				throw new SenlyError(
					`A subquery value needs the 'in' or 'not_in' operator, not '${operator}'`,
				);
			}
			return {
				field,
				value: { ...value, where: normalizeWhere(value.where) },
				operator,
				connector,
			} satisfies RequiredWhere;
		}

		if (operator === "in" && !Array.isArray(value)) {
			throw new SenlyError("Value must be an array when using 'in' operator");
		}

		return { field, value, operator, connector } satisfies RequiredWhere;
	});
};

const sumToNumber = (sum: number | string | bigint | null): number =>
	exactInteger(sum ?? 0);

const adapterMetadata = () => {
	const schema = getTables();
	const integerFields = new Map<string, Set<string>>();
	for (const [model, table] of Object.entries(schema)) {
		const fields = new Set<string>();
		for (const [name, field] of Object.entries(table.fields)) {
			if (!field.bigint || field.type !== "number") continue;
			fields.add(name);
			fields.add(field.fieldName ?? name);
		}
		integerFields.set(model, fields);
		integerFields.set(table.modelName, fields);
	}

	const checked = <T extends object | null>(model: string, row: T): T => {
		const fields = integerFields.get(model);
		if (row && fields?.size) {
			for (const [key, value] of Object.entries(row)) {
				if (value != null && fields.has(key)) exactInteger(value);
			}
		}
		return row;
	};

	const incrementWhere = (
		model: string,
		field: string,
		by: number,
		where: Where[],
	) => {
		exactInteger(by);
		if (!integerFields.get(model)?.has(field)) return normalizeWhere(where);
		// Check the stored value and result in the same statement, even for racing increments.
		return normalizeWhere([
			...where,
			{
				field,
				operator: "gte",
				value: Number.MIN_SAFE_INTEGER - Math.min(0, by),
			},
			{
				field,
				operator: "lte",
				value: Number.MAX_SAFE_INTEGER - Math.max(0, by),
			},
		]);
	};
	return { schema, checked, incrementWhere };
};

let metadata: ReturnType<typeof adapterMetadata> | undefined;

export const createAdapterFactory =
	({
		adapter: createAdapter,
		config: cfg,
	}: AdapterFactoryOptions): AdapterFactory =>
	(options: SenlyOptions): DBAdapter => {
		metadata ??= adapterMetadata();
		const { schema, checked, incrementWhere } = metadata;
		const adapterInstance = createAdapter({ options, schema });
		const transactionFn = cfg.transaction || null;

		const adapter: DBAdapter = {
			id: cfg.adapterId,
			options: { adapterConfig: cfg, ...adapterInstance.options },

			transaction: async (cb) => {
				if (transactionFn) return transactionFn(cb);
				return cb(adapter);
			},

			create: async ({ data, model, forceAllowId = false }) => {
				const input = { ...data };
				if (!forceAllowId && "id" in input && input.id !== undefined) {
					Object.assign(input, { id: undefined });
				}
				return checked(
					model,
					await adapterInstance.create({ data: checked(model, input), model }),
				);
			},

			findOne: async ({ model, where, select }) => {
				return checked(
					model,
					await adapterInstance.findOne({
						model,
						where: normalizeWhere(where),
						select,
					}),
				);
			},

			findMany: async ({
				model,
				where,
				limit = 100,
				sortBy,
				offset,
				lock,
				select,
			}) => {
				const rows = await adapterInstance.findMany({
					model,
					where: where ? normalizeWhere(where) : undefined,
					limit,
					sortBy,
					offset,
					lock,
					select,
				});
				for (const row of rows) checked(model, row);
				return rows;
			},

			update: async ({ model, where, update }) => {
				return checked(
					model,
					await adapterInstance.update({
						model,
						where: normalizeWhere(where),
						update: checked(model, update),
					}),
				);
			},

			updateMany: async ({ model, where, update }) => {
				return adapterInstance.updateMany({
					model,
					where: normalizeWhere(where),
					update: checked(model, update),
				});
			},

			updateEach: async ({ model, key, where, rows }) => {
				if (rows.length === 0) return 0;
				for (const row of rows) checked(model, row.update);
				return adapterInstance.updateEach({
					model,
					key,
					where: normalizeWhere(where),
					rows,
				});
			},

			delete: async ({ model, where }) => {
				await adapterInstance.delete({ model, where: normalizeWhere(where) });
			},

			deleteMany: async ({ model, where }) => {
				return adapterInstance.deleteMany({
					model,
					where: normalizeWhere(where),
				});
			},

			count: async ({ model, where }) => {
				return adapterInstance.count({
					model,
					where: where ? normalizeWhere(where) : undefined,
				});
			},

			countBy: async ({ model, where, groupBy }) => {
				return adapterInstance.countBy({
					model,
					where: where ? normalizeWhere(where) : undefined,
					groupBy,
				});
			},

			sumBy: async ({ model, where, groupBy, field }) => {
				const groups = await adapterInstance.sumBy({
					model,
					where: where ? normalizeWhere(where) : undefined,
					groupBy,
					field,
				});
				return groups.map(({ key, sum }) => ({ key, sum: sumToNumber(sum) }));
			},

			sumByBucket: async ({ model, where, groupBy, field, bucket }) => {
				const groups = await adapterInstance.sumByBucket({
					model,
					where: where ? normalizeWhere(where) : undefined,
					groupBy,
					field,
					bucket,
				});
				return groups.map((group) => ({
					key: group.key,
					bucket: group.bucket,
					sum: sumToNumber(group.sum),
				}));
			},

			sumEach: async ({ sums }) => {
				const totals = await adapterInstance.sumEach({
					sums: sums.map(({ model, field, where }) => ({
						model,
						field,
						where: where ? normalizeWhere(where) : undefined,
					})),
				});
				return totals.map(sumToNumber);
			},

			selectRows: (build) => adapterInstance.selectRows(build),

			increment: async ({ model, where, field, by }) => {
				return adapterInstance.increment({
					model,
					where: incrementWhere(model, field, by, where),
					field,
					by,
				});
			},

			now: () => adapterInstance.now(),
		};

		return adapter;
	};
