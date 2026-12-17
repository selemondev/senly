import * as z from "zod";

import { getCurrentAdapter } from "@/core/context";
import type { SqlQueryBuilder, SqlRow } from "@/core/db/sql-query";
import { assertCatalogProvider } from "@/core/payments/provider-registry";
import type {
	DBAdapter,
	DBTransactionAdapter,
	SumBucket,
	Where,
} from "@/core/types/db/adapter";

import type { ModelMap, ModelName } from "./model-map";

export type { ModelMap, ModelName } from "./model-map";

import { stripDataIds, stripWhereIds } from "../utils";

const FIND_ALL_PAGE_SIZE = 500;

const PROVIDER_FIELDS: Partial<Record<ModelName, string>> = {
	agent_orders: "provider",
	agent_quotes: "provider",
	provider_callbacks: "provider",
	provider_event_records: "provider",
	provider_watch_cursors: "provider",
	payment_attempts: "provider",
	payment_attempt_match_keys: "provider",
	payment_reservation_groups: "provider",
	payment_methods: "payment_provider",
	payment_receipts: "provider",
	payouts: "provider",
	refunds: "provider",
	transactions: "provider",
};

export type AdapterOperations = ReturnType<typeof getAdapterOperations>;

export const getAdapterOperations = (
	adapter: DBAdapter | DBTransactionAdapter,
) => {
	const getCtx = () => getCurrentAdapter(adapter);
	const getRequiredWhere = (model: string, where: Where[]) =>
		stripWhereIds(model, where);
	const getOptionalWhere = (model: string, where?: Where[]) =>
		where ? stripWhereIds(model, where) : undefined;
	const normalizeText = (value: unknown): string | undefined => {
		const parsed = z.string().safeParse(value);
		return parsed.success ? parsed.data.trim().toLowerCase() : undefined;
	};
	const normalizeUpperText = (value: unknown): string | undefined => {
		const parsed = z.string().safeParse(value);
		return parsed.success ? parsed.data.trim().toUpperCase() : undefined;
	};
	const withNormalizedFields = <
		M extends ModelName,
		D extends ModelMap[M]["insert"] | ModelMap[M]["update"],
	>(
		model: M,
		data: D,
	): D => {
		const fields = new Map<string, unknown>(Object.entries(data));
		if (model === "customers" && fields.has("email")) {
			const normalizedEmail = normalizeText(fields.get("email"));
			if (normalizedEmail !== undefined) fields.set("email", normalizedEmail);
		}
		if (model === "products" && fields.has("name")) {
			const normalizedName = normalizeText(fields.get("name"));
			if (normalizedName !== undefined)
				fields.set("normalized_name", normalizedName);
		}
		if (model === "discounts" && fields.has("code")) {
			const normalizedCode = normalizeUpperText(fields.get("code"));
			if (normalizedCode !== undefined)
				fields.set("normalized_code", normalizedCode);
		}
		const providerField = PROVIDER_FIELDS[model];
		const provider =
			providerField === undefined ? undefined : fields.get(providerField);
		if (provider !== undefined) assertCatalogProvider(String(provider));
		// SAFETY: fields starts from data and only updates string fields belonging to model.
		return stripDataIds(model, Object.fromEntries(fields)) as D;
	};

	const create = async <M extends ModelName>(
		model: M,
		data: ModelMap[M]["insert"],
	): Promise<ModelMap[M]["select"]> => {
		return (await getCtx()).create({
			model,
			data: withNormalizedFields(model, data),
			forceAllowId: true,
		});
	};

	const update = async <M extends ModelName>(
		model: M,
		where: Where[],
		data: ModelMap[M]["update"],
	): Promise<ModelMap[M]["select"] | null> => {
		return (await getCtx()).update({
			model,
			update: withNormalizedFields(model, data),
			where: getRequiredWhere(model, where),
		});
	};

	const updateMany = async <M extends ModelName>(
		model: M,
		where: Where[],
		data: ModelMap[M]["update"],
	): Promise<number> => {
		return (await getCtx()).updateMany({
			model,
			update: withNormalizedFields(model, data),
			where: getRequiredWhere(model, where),
		});
	};

	const updateEach = async <M extends ModelName>(
		model: M,
		where: Where[],
		rows: ReadonlyArray<{ key: string; update: ModelMap[M]["update"] }>,
		key = "id",
	): Promise<number> => {
		if (rows.length === 0) return 0;
		return (await getCtx()).updateEach({
			model,
			key,
			where: getRequiredWhere(model, where),
			rows: rows.map((row) => ({
				key: String(stripDataIds(model, { [key]: row.key })[key]),
				update: withNormalizedFields(model, row.update),
			})),
		});
	};

	const findOne = async <M extends ModelName>(
		model: M,
		where: Where[],
	): Promise<ModelMap[M]["select"] | null> => {
		return (await getCtx()).findOne({
			model,
			where: getRequiredWhere(model, where),
		});
	};

	const findMany = async <M extends ModelName>(
		model: M,
		where?: Where[],
		options?: {
			limit?: number;
			offset?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
			lock?: "share" | "update";
			select?: string[];
		},
	): Promise<Array<ModelMap[M]["select"]>> => {
		return (await getCtx()).findMany({
			model,
			where: getOptionalWhere(model, where),
			...options,
		});
	};

	const findAll = async <M extends ModelName>(
		model: M,
		where: Where[] = [],
		options?: { lock?: "share" | "update" },
	): Promise<Array<ModelMap[M]["select"]>> => {
		const rows: Array<ModelMap[M]["select"]> = [];
		let lastId: string | undefined;
		for (;;) {
			const page = await findMany(
				model,
				lastId
					? [...where, { field: "id", value: lastId, operator: "gt" }]
					: where,
				{
					limit: FIND_ALL_PAGE_SIZE,
					sortBy: { field: "id", direction: "asc" },
					...options,
				},
			);
			rows.push(...page);
			// SAFETY: every model read through `findAll` has a string `id` primary key.
			const last = page.at(-1) as { id: string } | undefined;
			if (!last || page.length < FIND_ALL_PAGE_SIZE) return rows;
			lastId = last.id;
		}
	};

	const count = async <M extends ModelName>(
		model: M,
		where?: Where[],
	): Promise<number> => {
		return (await getCtx()).count({
			model,
			where: getOptionalWhere(model, where),
		});
	};

	const remove = async <M extends ModelName>(
		model: M,
		where: Where[],
	): Promise<void> => {
		await (
			await getCtx()
		).delete({
			model,
			where: getRequiredWhere(model, where),
		});
	};

	const removeMany = async <M extends ModelName>(
		model: M,
		where: Where[],
	): Promise<number> => {
		return (await getCtx()).deleteMany({
			model,
			where: getRequiredWhere(model, where),
		});
	};

	const countBy = async <M extends ModelName>(
		model: M,
		groupBy: string,
		where?: Where[],
	): Promise<Array<{ key: string | number; count: number }>> => {
		return (await getCtx()).countBy({
			model,
			groupBy,
			where: getOptionalWhere(model, where),
		});
	};

	const sumBy = async <M extends ModelName>(
		model: M,
		groupBy: string,
		field: string,
		where?: Where[],
	): Promise<Array<{ key: string | number; sum: number }>> => {
		return (await getCtx()).sumBy({
			model,
			groupBy,
			field,
			where: getOptionalWhere(model, where),
		});
	};

	const sumByBucket = async <M extends ModelName>(
		model: M,
		groupBy: string,
		field: string,
		bucket: SumBucket,
		where?: Where[],
	): Promise<Array<{ key: string | number; bucket: number; sum: number }>> => {
		return (await getCtx()).sumByBucket({
			model,
			groupBy,
			field,
			bucket,
			where: getOptionalWhere(model, where),
		});
	};

	const sumEach = async (
		sums: Array<{ model: ModelName; field: string; where?: Where[] }>,
	): Promise<number[]> => {
		return (await getCtx()).sumEach({
			sums: sums.map(({ model, field, where }) => ({
				model,
				field,
				where: getOptionalWhere(model, where),
			})),
		});
	};

	const selectRows = async (build: SqlQueryBuilder): Promise<SqlRow[]> =>
		(await getCtx()).selectRows(build);

	const increment = async <M extends ModelName>(
		model: M,
		where: Where[],
		field: string,
		by: number,
	): Promise<number | null> => {
		return (await getCtx()).increment({
			model,
			where: getRequiredWhere(model, where),
			field,
			by,
		});
	};

	const transaction = async <R>(
		fn: (trx: DBTransactionAdapter) => Promise<R>,
	): Promise<R> => {
		if (!("transaction" in adapter)) {
			throw new Error(
				"Cannot start a transaction: the adapter is already inside a transaction.",
			);
		}
		// SAFETY: adapter is DBAdapter | DBTransactionAdapter and `"transaction" in adapter` verified it is a DBAdapter.
		return (adapter as DBAdapter).transaction(fn);
	};

	return {
		create,
		update,
		updateMany,
		updateEach,
		findOne,
		findMany,
		findAll,
		count,
		remove,
		removeMany,
		countBy,
		sumBy,
		sumByBucket,
		sumEach,
		selectRows,
		increment,
		transaction,
	};
};
