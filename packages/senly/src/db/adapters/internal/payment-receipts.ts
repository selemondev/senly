import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { paymentReceiptResponse } from "@/core/db/adapters/internal/responses/billing";
import type { InternalAdapter } from "@/core/types/context";

type PaymentReceiptsMethodKeys =
	| "createPaymentReceipt"
	| "findPaymentReceiptByProviderTransactionId"
	| "updatePaymentReceipt"
	| "lockPaymentReceiptByProviderTransactionId"
	| "updatePaymentReceiptUnderLock"
	| "findUnclaimedPaymentReceipts"
	| "findPaymentReceiptsByReference"
	| "claimPaymentReceipt";

const referenceCases = (reference: string) => [
	...new Set([reference, reference.toLowerCase(), reference.toUpperCase()]),
];

export const createPaymentReceiptsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentReceiptsMethodKeys> => {
	const {
		adapter,
		checkPaymentInstanceMode,
		create,
		findMany,
		findOne,
		guardPaymentInstanceMode,
		update,
	} = ctx;

	return {
		createPaymentReceipt: async (receipt) =>
			runWithTransaction(adapter, async () => {
				if (!receipt.simulated) {
					await guardPaymentInstanceMode(receipt.payment_intent_id);
				}
				const timestamps = createTimestampPair();
				const result = await create("payment_receipts", {
					payment_provider: receipt.provider,
					provider_transaction_id: receipt.provider_transaction_id,
					payment_reference: receipt.payment_reference,
					amount: receipt.amount,
					provider_transaction_time: receipt.provider_transaction_time,
					provider_recorded_at: new Date(receipt.provider_recorded_at * 1000),
					receiver_account_id: receipt.receiver_account_id,
					receiver_reference: receipt.receiver_reference,
					account_balance_snapshot: receipt.account_balance_snapshot,
					external_reference: receipt.external_reference,
					payer_phone_number: receipt.payer_phone_number,
					normalized_payer_phone_number: receipt.normalized_payer_phone_number,
					payer_phone_number_is_masked: receipt.payer_phone_number_is_masked,
					payer_first_name: receipt.payer_first_name,
					payer_middle_name: receipt.payer_middle_name,
					payer_last_name: receipt.payer_last_name,
					matched_invoice_id: receipt.matched_invoice_id,
					payment_intent_id: receipt.payment_intent_id,
					transaction_record_id: receipt.transaction_record_id,
					raw_payload: receipt.raw_payload,
					simulated: receipt.simulated ?? false,
					...timestamps,
				});
				return paymentReceiptResponse(result);
			}),

		findPaymentReceiptByProviderTransactionId: async (
			provider,
			providerTransactionId,
		) => {
			const result = await findOne("payment_receipts", [
				{ field: "payment_provider", value: provider },
				{ field: "provider_transaction_id", value: providerTransactionId },
			]);
			if (!result) return null;
			return paymentReceiptResponse(result);
		},

		updatePaymentReceipt: async (receiptId: string, data) => {
			await checkPaymentInstanceMode(
				async () =>
					data.payment_intent_id ??
					(
						await findOne("payment_receipts", [
							{ field: "id", value: receiptId },
						])
					)?.payment_intent_id,
			);
			const result = await update(
				"payment_receipts",
				[{ field: "id", value: receiptId }],
				data,
			);
			if (!result) {
				throw new Error(`Payment receipt ${receiptId} not found`);
			}
			return paymentReceiptResponse(result);
		},

		lockPaymentReceiptByProviderTransactionId: async (
			provider,
			providerTransactionId,
		) => {
			const [row] = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: provider },
					{ field: "provider_transaction_id", value: providerTransactionId },
				],
				{ limit: 1, lock: "update" },
			);
			return row ? paymentReceiptResponse(row) : null;
		},

		updatePaymentReceiptUnderLock: async (receiptId, change) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				await checkPaymentInstanceMode(async () => row.payment_intent_id);
				const data = change(paymentReceiptResponse(row));
				if (!data) return null;
				const updated = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					data,
				);
				return updated ? paymentReceiptResponse(updated) : null;
			}),

		findUnclaimedPaymentReceipts: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: query.provider },
					{
						field: "payment_reference",
						value: referenceCases(query.payment_reference),
						operator: "in",
					},
					{ field: "amount", value: query.amount },
					{ field: "payment_intent_id", value: null },
					{ field: "matched_invoice_id", value: null },
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10 },
			);
			return rows.map(paymentReceiptResponse);
		},

		findPaymentReceiptsByReference: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: query.provider },
					{
						field: "payment_reference",
						value: referenceCases(query.payment_reference),
						operator: "in",
					},
					{ field: "amount", value: query.amount },
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10, sortBy: { field: "id", direction: "asc" } },
			);
			return rows.map(paymentReceiptResponse);
		},

		claimPaymentReceipt: async (receiptId, paymentIntentId) => {
			await checkPaymentInstanceMode(async () => paymentIntentId);
			const result = await update(
				"payment_receipts",
				[
					{ field: "id", value: receiptId },
					{ field: "payment_intent_id", value: null },
				],
				{ payment_intent_id: paymentIntentId },
			);
			return result ? paymentReceiptResponse(result) : null;
		},
	};
};
