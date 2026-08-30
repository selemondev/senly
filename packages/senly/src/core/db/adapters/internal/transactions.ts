/**
 * Transaction (provider-movement) methods of the internal adapter.
 *
 * Extracted from the `internal-adapter.ts` composition root as the first slice
 * of its domain decomposition (§18). Behavior is unchanged: the method bodies
 * are verbatim, the shared query operations and response/timestamp helpers are
 * injected, and the return is typed as a `Pick` of `InternalAdapter` so each
 * method keeps the exact contractual signature it had inline.
 */

import type { AdapterOperations } from "@/core/db/hooks";
import type { TransactionResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbTransaction } from "@/core/types/db/schema/db";

type TransactionMethodKeys =
	| "createTransaction"
	| "findTransactionById"
	| "findTransactionByProviderReference"
	| "listTransactions"
	| "findTransactionsByCustomer"
	| "findTransactionsByPaymentIntent"
	| "updateTransactionStatus";

export interface TransactionMethodDeps {
	ops: Pick<AdapterOperations, "create" | "findOne" | "findMany" | "update">;
	transactionResponse: (result: DbTransaction) => TransactionResponse;
	createTimestampPair: () => { created_at: Date; updated_at: Date };
}

export const createTransactionMethods = (
	deps: TransactionMethodDeps,
): Pick<InternalAdapter, TransactionMethodKeys> => {
	const { transactionResponse, createTimestampPair } = deps;
	const { create, findOne, findMany, update } = deps.ops;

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

		findTransactionByProviderReference: async (reference: string) => {
			const result = await findOne("transactions", [
				{ field: "provider_reference", value: reference },
			]);
			if (!result) return null;
			return transactionResponse(result);
		},

		listTransactions: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			if (where?.type) filters.push({ field: "type", value: where.type });
			if (starting_after)
				filters.push({ field: "id", value: starting_after, operator: "gt" });
			if (ending_before)
				filters.push({ field: "id", value: ending_before, operator: "lt" });

			const results = await findMany("transactions", filters, {
				limit: (limit ?? 10) + 1,
				sortBy: { field: "created_at", direction: "desc" },
			});

			const hasMore = results.length > (limit ?? 10);
			if (hasMore) results.pop();

			return {
				object: "list" as const,
				data: results.map(transactionResponse),
				has_more: hasMore,
				url: "/v1/transactions",
			};
		},

		findTransactionsByCustomer: async (customerId) => {
			const results = await findMany("transactions", [
				{ field: "customer_id", value: customerId },
			]);
			return results.map(transactionResponse);
		},

		findTransactionsByPaymentIntent: async (paymentIntentId) => {
			const results = await findMany("transactions", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return results.map(transactionResponse);
		},

		updateTransactionStatus: async (transactionId, data) => {
			const result = await update(
				"transactions",
				[{ field: "id", value: transactionId }],
				data,
			);
			if (!result) throw new Error(`Transaction ${transactionId} not found`);
			return transactionResponse(result);
		},
	};
};
