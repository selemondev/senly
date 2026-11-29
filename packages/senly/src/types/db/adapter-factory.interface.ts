import { SenlyError } from "@senly/errors";

import { getTables } from "@/core/db/get-tables";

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

const sumToNumber = (sum: number | string | bigint | null): number => {
	if (sum === null) return 0;
	const value = Number(sum);
	if (
		!Number.isFinite(value) ||
		(Number.isInteger(value) && !Number.isSafeInteger(value))
	) {
		throw new SenlyError(`Sum ${String(sum)} cannot be represented exactly`);
	}
	return value;
};

let tables: SenlyDBSchema | undefined;

export const createAdapterFactory =
	({
		adapter: createAdapter,
		config: cfg,
	}: AdapterFactoryOptions): AdapterFactory =>
	(options: SenlyOptions): DBAdapter => {
		tables ??= getTables();
		const schema = tables;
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
					(input as { id?: unknown }).id = undefined;
				}
				return adapterInstance.create({ data: input, model });
			},

			findOne: async ({ model, where, select }) => {
				return adapterInstance.findOne({
					model,
					where: normalizeWhere(where),
					select,
				});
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
				return adapterInstance.findMany({
					model,
					where: where ? normalizeWhere(where) : undefined,
					limit,
					sortBy,
					offset,
					lock,
					select,
				});
			},

			update: async ({ model, where, update }) => {
				return adapterInstance.update({
					model,
					where: normalizeWhere(where),
					update,
				});
			},

			updateMany: async ({ model, where, update }) => {
				return adapterInstance.updateMany({
					model,
					where: normalizeWhere(where),
					update,
				});
			},

			updateEach: async ({ model, key, where, rows }) => {
				if (rows.length === 0) return 0;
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
					where: normalizeWhere(where),
					field,
					by,
				});
			},

			now: () => adapterInstance.now(),
		};

		return adapter;
	};
