import type { AdapterOperations } from "@/core/db/hooks";
import type { TransactionResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbTransaction } from "@/core/types/db/schema/db";

import { createCursorPager, matchAny } from "./pagination";

type TransactionMethodKeys =
	| "createTransaction"
	| "findTransactionById"
	| "findTransactionByProviderReference"
	| "listTransactions"
	| "findTransactionsByCustomer"
	| "findTransactionsByPaymentIntent"
	| "updateTransactionStatusIfCurrent"
	| "replaceTransactionProviderReference";

export interface TransactionMethodDeps {
	ops: Pick<
		AdapterOperations,
		"create" | "findOne" | "findAll" | "findMany" | "update"
	>;
	transactionResponse: (result: DbTransaction) => TransactionResponse;
	createTimestampPair: () => { created_at: Date; updated_at: Date };
}

export const createTransactionMethods = (
	deps: TransactionMethodDeps,
): Pick<InternalAdapter, TransactionMethodKeys> => {
	const { transactionResponse, createTimestampPair } = deps;
	const { create, findOne, findAll, update } = deps.ops;
	const cursorPage = createCursorPager(deps.ops);

	return {
		createTransaction: async (transaction) => {
			const timestamps = createTimestampPair();
			const result = await create("transactions", {
				...transaction,
				metadata: transaction.metadata ?? {},
				...timestamps,
			});
			return transactionResponse(result);
		},

		findTransactionById: async (transactionId: string) => {
			const result = await findOne("transactions", [
				{ field: "id", value: transactionId },
			]);
			if (!result) return null;
			return transactionResponse(result);
		},

		findTransactionByProviderReference: async ({ provider, reference }) => {
			const result = await findOne("transactions", [
				{ field: "provider", value: provider },
				{ field: "provider_reference", value: reference },
			]);
			if (!result) return null;
			return transactionResponse(result);
		},

		listTransactions: async (
			limit,
			starting_after,
			ending_before,
			where,
			order,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			filters.push(...matchAny("status", where?.status));
			filters.push(...matchAny("type", where?.type));
			const { rows: results, hasMore } = await cursorPage(
				"transactions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
					order,
				},
			);

			return {
				object: "list" as const,
				data: results.map(transactionResponse),
				has_more: hasMore,
			};
		},

		findTransactionsByCustomer: async (customerId) => {
			const results = await findAll("transactions", [
				{ field: "customer_id", value: customerId },
			]);
			return results.map(transactionResponse);
		},

		findTransactionsByPaymentIntent: async (paymentIntentId) => {
			const results = await findAll("transactions", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return results.map(transactionResponse);
		},

		updateTransactionStatusIfCurrent: async (
			transactionId,
			currentStatuses,
			data,
		) => {
			const result = await update(
				"transactions",
				[
					{ field: "id", value: transactionId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? transactionResponse(result) : null;
		},

		replaceTransactionProviderReference: async (
			transactionId,
			currentReference,
			reference,
		) => {
			const result = await update(
				"transactions",
				[
					{ field: "id", value: transactionId },
					{ field: "provider_reference", value: currentReference },
				],
				{ provider_reference: reference },
			);
			return result ? transactionResponse(result) : null;
		},
	};
};
