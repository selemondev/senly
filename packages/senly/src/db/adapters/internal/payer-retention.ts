import { RefundStatus } from "@senly/shared";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { removePayer } from "@/core/payments/payer-identifier";
import type { InternalAdapter } from "@/core/types/context";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";

type PayerRetentionMethodKeys = "purgeExpiredPayerAddresses";

const FINAL_ATTEMPT_STATUSES = [
	"SUCCEEDED",
	"SUCCEEDED_LATE",
	"FAILED",
	"SUPERSEDED",
] as const;

const TERMINAL_UNSETTLED_RECEIPT_STATUSES = ["IGNORED", "DROPPED"] as const;

const FINAL_REFUND_STATUSES = [
	RefundStatus.SUCCEEDED,
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
] as const;

export const createPayerRetentionMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PayerRetentionMethodKeys> => {
	const { adapter, findMany, options } = ctx;

	return {
		purgeExpiredPayerAddresses: async (before, limit, now) => {
			if (limit <= 0) return 0;
			let remaining = limit;

			const receiptIds: string[] = [];
			const seenReceipts = new Set<string>();
			const collectReceiptRows = (rows: readonly DbPaymentReceipt[]) => {
				for (const row of rows) {
					const id = String(row.id);
					if (seenReceipts.has(id)) continue;
					seenReceipts.add(id);
					receiptIds.push(id);
					if (receiptIds.length >= limit) break;
				}
			};

			const settledReceipts = await findMany(
				"payment_receipts",
				[
					{ field: "payer_type", value: "address" },
					{ field: "payer_removed_at", value: null },
					{ field: "status", value: "SETTLED" },
					{ field: "settled_at", value: before, operator: "lte" },
				],
				{
					limit: remaining,
					sortBy: { field: "settled_at", direction: "asc" },
				},
			);
			collectReceiptRows(settledReceipts);

			if (receiptIds.length < limit) {
				const settledWithoutTimestamp = await findMany(
					"payment_receipts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{ field: "status", value: "SETTLED" },
						{ field: "settled_at", value: null },
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: limit - receiptIds.length,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				collectReceiptRows(settledWithoutTimestamp);
			}

			if (receiptIds.length < limit) {
				const closedReceipts = await findMany(
					"payment_receipts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{
							field: "status",
							value: [...TERMINAL_UNSETTLED_RECEIPT_STATUSES],
							operator: "in",
						},
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: limit - receiptIds.length,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				collectReceiptRows(closedReceipts);
			}

			remaining = limit - receiptIds.length;
			const attemptIds: string[] = [];
			if (remaining > 0) {
				const attempts = await findMany(
					"payment_attempts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{
							field: "status",
							value: [...FINAL_ATTEMPT_STATUSES],
							operator: "in",
						},
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: remaining,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				for (const row of attempts) attemptIds.push(row.id);
			}

			remaining = limit - receiptIds.length - attemptIds.length;
			const refundIds: string[] = [];
			if (remaining > 0) {
				const refunds = await findMany(
					"refunds",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{
							field: "status",
							value: [...FINAL_REFUND_STATUSES],
							operator: "in",
						},
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: remaining,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				for (const row of refunds) refundIds.push(row.id);
			}

			if (
				receiptIds.length === 0 &&
				attemptIds.length === 0 &&
				refundIds.length === 0
			) {
				return 0;
			}

			const removed = await removePayer(
				adapter,
				{
					receiptIds,
					attemptIds,
					refundIds,
					instanceSecret: options.instanceSecret,
				},
				now,
			);
			return removed.attempts + removed.receipts + removed.refunds;
		},
	};
};
