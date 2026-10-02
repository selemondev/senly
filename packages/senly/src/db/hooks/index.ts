import { getCurrentAdapter } from "@/core/context";
import type {
	DBAdapter,
	DBTransactionAdapter,
	Where,
} from "@/core/types/db/adapter";

import type { ModelMap, ModelName } from "./model-map";

// Re-export so `@/db/hooks` remains a valid import site for these types (API stability).
export type { ModelMap, ModelName } from "./model-map";

import { stripDataIds, stripWhereIds } from "../utils";

export type AdapterOperations = ReturnType<typeof getAdapterOperations>;

export const getAdapterOperations = (
	adapter: DBAdapter | DBTransactionAdapter,
) => {
	const getCtx = () => getCurrentAdapter(adapter);
	const getRequiredWhere = (where: Where[]) => stripWhereIds(where);
	const getOptionalWhere = (where?: Where[]) =>
		where ? stripWhereIds(where) : undefined;
	const normalizeText = (value: unknown): string | undefined =>
		typeof value === "string" ? value.trim().toLowerCase() : undefined;
	const normalizeUpperText = (value: unknown): string | undefined =>
		typeof value === "string" ? value.trim().toUpperCase() : undefined;
	const withNormalizedFields = <
		M extends ModelName,
		D extends ModelMap[M]["insert"] | ModelMap[M]["update"],
	>(
		model: M,
		data: D,
	): D => {
		const row = { ...(data as Record<string, unknown>) };
		if (model === "customers" && "email" in row) {
			const normalizedEmail = normalizeText(row.email);
			if (normalizedEmail !== undefined) row.email = normalizedEmail;
		}
		if (model === "products" && "name" in row) {
			const normalizedName = normalizeText(row.name);
			if (normalizedName !== undefined) row.normalized_name = normalizedName;
		}
		if (model === "discounts" && "code" in row) {
			const normalizedCode = normalizeUpperText(row.code);
			if (normalizedCode !== undefined) row.normalized_code = normalizedCode;
		}
		// Normalize id/foreign-key values the same way where clauses are: a prefixed
		// id (e.g. "cus_…") is stripped to its bare uuid so it matches the column
		// type. External provider ids are left untouched (see `stripPrefix`).
		return stripDataIds(row) as D;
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
			where: getRequiredWhere(where),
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
			where: getRequiredWhere(where),
		});
	};

	const findOne = async <M extends ModelName>(
		model: M,
		where: Where[],
	): Promise<ModelMap[M]["select"] | null> => {
		return (await getCtx()).findOne({
			model,
			where: getRequiredWhere(where),
		});
	};

	const findMany = async <M extends ModelName>(
		model: M,
		where?: Where[],
		options?: {
			limit?: number;
			offset?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		},
	): Promise<Array<ModelMap[M]["select"]>> => {
		return (await getCtx()).findMany({
			model,
			where: getOptionalWhere(where),
			...options,
		});
	};

	const count = async <M extends ModelName>(
		model: M,
		where?: Where[],
	): Promise<number> => {
		return (await getCtx()).count({
			model,
			where: getOptionalWhere(where),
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
			where: getRequiredWhere(where),
		});
	};

	const removeMany = async <M extends ModelName>(
		model: M,
		where: Where[],
	): Promise<number> => {
		return (await getCtx()).deleteMany({
			model,
			where: getRequiredWhere(where),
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
			where: getOptionalWhere(where),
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
			where: getOptionalWhere(where),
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
		return (adapter as DBAdapter).transaction(fn);
	};

	return {
		create,
		update,
		updateMany,
		findOne,
		findMany,
		count,
		remove,
		removeMany,
		countBy,
		sumBy,
		transaction,
	};
};
