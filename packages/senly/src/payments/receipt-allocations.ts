import type { Currency } from "@senly/shared";
import {
	LedgerAccount,
	LedgerDirection,
	RefundReason,
	RefundStatus,
} from "@senly/shared";

import { runInSavepoint, runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentReceiptAllocation } from "@/core/types/db/schema/db";

export interface ReceiptAllocationInput {
	receiptId: string;
	paymentIntentId: string;
	attemptId?: string | null;
	amount: number;
	currency: Currency;
	settledAt?: Date | null;
	updateReceiptSettled?: boolean;
}

interface SettledReceiptPatch {
	settled_amount: number;
	settled_currency: Currency;
	settled_at?: Date;
}

const resolveAttemptId = async (
	adapter: DBAdapter,
	rawIntentId: string,
	rawReceiptId: string,
): Promise<string | null> => {
	const attempts = await getAdapterOperations(adapter).findAll(
		"payment_attempts",
		[{ field: "payment_intent_id", value: rawIntentId }],
	);
	if (attempts.length === 0) return null;
	const exact = attempts.find((attempt) => attempt.receipt_id === rawReceiptId);
	if (exact) return exact.id;
	const succeeded = attempts.find((attempt) => attempt.status === "SUCCEEDED");
	if (succeeded) return succeeded.id;
	const late = attempts.find((attempt) => attempt.status === "SUCCEEDED_LATE");
	if (late) return late.id;
	return attempts.at(-1)?.id ?? null;
};

const insertAllocationRow = async (
	adapter: DBAdapter,
	input: {
		receiptId: string;
		paymentIntentId: string;
		attemptId: string | null;
		amount: number;
		currency: Currency;
		createdAt?: Date;
	},
): Promise<{ row: DbPaymentReceiptAllocation; created: boolean }> => {
	const ops = getAdapterOperations(adapter);
	const existing = await ops.findOne("payment_receipt_allocations", [
		{ field: "receipt_id", value: input.receiptId },
		{ field: "payment_intent_id", value: input.paymentIntentId },
	]);
	if (existing) return { row: existing, created: false };
	try {
		const row = await runInSavepoint(() =>
			ops.create("payment_receipt_allocations", {
				receipt_id: input.receiptId,
				payment_intent_id: input.paymentIntentId,
				attempt_id: input.attemptId,
				amount: input.amount,
				currency: input.currency,
				created_at: input.createdAt ?? realClock.now(),
			}),
		);
		return { row, created: true };
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const winner = await ops.findOne("payment_receipt_allocations", [
			{ field: "receipt_id", value: input.receiptId },
			{ field: "payment_intent_id", value: input.paymentIntentId },
		]);
		if (!winner) throw error;
		return { row: winner, created: false };
	}
};

export const recordReceiptAllocation = async (
	adapter: DBAdapter,
	input: ReceiptAllocationInput,
): Promise<{ row: DbPaymentReceiptAllocation; created: boolean }> =>
	runWithTransaction(adapter, async () => {
		const rawReceiptId = stripPrefix(input.receiptId);
		const rawIntentId = stripPrefix(input.paymentIntentId);
		const rawAttemptId =
			input.attemptId !== undefined
				? input.attemptId
					? stripPrefix(input.attemptId)
					: null
				: await resolveAttemptId(adapter, rawIntentId, rawReceiptId);
		const inserted = await insertAllocationRow(adapter, {
			receiptId: rawReceiptId,
			paymentIntentId: rawIntentId,
			attemptId: rawAttemptId,
			amount: input.amount,
			currency: input.currency,
			createdAt: input.settledAt ?? undefined,
		});
		if (input.updateReceiptSettled !== false) {
			const ops = getAdapterOperations(adapter);
			const receipt = await ops.findOne("payment_receipts", [
				{ field: "id", value: rawReceiptId },
			]);
			if (receipt && receipt.settled_amount === null) {
				const settledPatch: SettledReceiptPatch = {
					settled_amount: input.amount,
					settled_currency: input.currency,
				};
				if (receipt.settled_at === null) {
					settledPatch.settled_at = input.settledAt ?? realClock.now();
				}
				await ops.update(
					"payment_receipts",
					[
						{ field: "id", value: rawReceiptId },
						{ field: "settled_amount", value: null },
					],
					settledPatch,
				);
			}
		}
		return inserted;
	});

export const recordReceiptAllocations = async (
	adapter: DBAdapter,
	receiptId: string,
	allocations: readonly Omit<
		ReceiptAllocationInput,
		"receiptId" | "updateReceiptSettled"
	>[],
	settledAt?: Date | null,
): Promise<DbPaymentReceiptAllocation[]> =>
	runWithTransaction(adapter, async () => {
		if (allocations.length === 0) return [];
		const rawReceiptId = stripPrefix(receiptId);
		const rows: DbPaymentReceiptAllocation[] = [];
		let totalAmount = 0;
		const currency = allocations[0]!.currency;
		for (const allocation of allocations) {
			if (allocation.currency !== currency) {
				throw new Error(
					`Receipt ${rawReceiptId} allocations must share one currency; got ${currency} and ${allocation.currency}`,
				);
			}
			const { row } = await recordReceiptAllocation(adapter, {
				...allocation,
				receiptId: rawReceiptId,
				settledAt: settledAt ?? allocation.settledAt,
				updateReceiptSettled: false,
			});
			rows.push(row);
			totalAmount += Number(row.amount);
		}
		const ops = getAdapterOperations(adapter);
		const receipt = await ops.findOne("payment_receipts", [
			{ field: "id", value: rawReceiptId },
		]);
		if (receipt && receipt.settled_amount === null) {
			const settledPatch: SettledReceiptPatch = {
				settled_amount: totalAmount,
				settled_currency: currency,
			};
			if (receipt.settled_at === null) {
				settledPatch.settled_at = settledAt ?? realClock.now();
			}
			await ops.update(
				"payment_receipts",
				[
					{ field: "id", value: rawReceiptId },
					{ field: "settled_amount", value: null },
				],
				settledPatch,
			);
		}
		return rows;
	});

export const recordIntentReceiptAllocation = async (
	adapter: DBAdapter,
	input: {
		paymentIntentId: string;
		receiptId?: string | null;
		attemptId?: string | null;
		amount: number;
		currency: Currency;
		settledAt?: Date | null;
	},
): Promise<DbPaymentReceiptAllocation | null> => {
	const rawIntentId = stripPrefix(input.paymentIntentId);
	const ops = getAdapterOperations(adapter);
	let rawReceiptId = input.receiptId ? stripPrefix(input.receiptId) : null;
	if (!rawReceiptId) {
		const direct = await ops.findOne("payment_receipts", [
			{ field: "payment_intent_id", value: rawIntentId },
		]);
		if (direct) {
			rawReceiptId = direct.id;
		} else {
			const attempts = await ops.findAll("payment_attempts", [
				{ field: "payment_intent_id", value: rawIntentId },
			]);
			rawReceiptId =
				attempts.find((attempt) => attempt.receipt_id !== null)?.receipt_id ??
				null;
		}
	}
	if (!rawReceiptId) return null;
	const { row } = await recordReceiptAllocation(adapter, {
		receiptId: rawReceiptId,
		paymentIntentId: rawIntentId,
		attemptId: input.attemptId,
		amount: input.amount,
		currency: input.currency,
		settledAt: input.settledAt,
	});
	return row;
};

export const listReceiptAllocations = (
	adapter: DBAdapter,
	receiptId: string,
): Promise<readonly DbPaymentReceiptAllocation[]> =>
	getAdapterOperations(adapter).findAll("payment_receipt_allocations", [
		{ field: "receipt_id", value: stripPrefix(receiptId) },
	]);

export const correctionCreditByIntent = async (
	adapter: DBAdapter,
	intentIds: readonly string[],
): Promise<Map<string, number>> => {
	const ids = [...new Set(intentIds.map(stripPrefix))];
	if (ids.length === 0) return new Map();
	const ops = getAdapterOperations(adapter);
	const refunds = await ops.findAll("refunds", [
		{ field: "payment_intent_id", value: ids, operator: "in" },
		{ field: "status", value: RefundStatus.SUCCEEDED },
		{ field: "reason", value: RefundReason.RESOLUTION_CORRECTION },
	]);
	if (refunds.length === 0) return new Map();
	const refundToIntent = new Map(
		refunds.map((refund) => [refund.id, refund.payment_intent_id]),
	);
	const credits = await ops.findAll("ledger_entries", [
		{ field: "source_type", value: "refund" },
		{ field: "source_id", value: [...refundToIntent.keys()], operator: "in" },
		{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
		{ field: "direction", value: LedgerDirection.CREDIT },
	]);
	const totals = new Map<string, number>();
	for (const entry of credits) {
		const intentId = refundToIntent.get(entry.source_id);
		if (!intentId) continue;
		totals.set(intentId, (totals.get(intentId) ?? 0) + Number(entry.amount));
	}
	return totals;
};

export const listUncanceledReceiptAllocations = async (
	adapter: DBAdapter,
	receiptId: string,
): Promise<DbPaymentReceiptAllocation[]> => {
	const allocations = await listReceiptAllocations(adapter, receiptId);
	if (allocations.length === 0) return [];
	const corrections = await correctionCreditByIntent(
		adapter,
		allocations.map((allocation) => allocation.payment_intent_id),
	);
	return allocations.filter(
		(allocation) =>
			(corrections.get(allocation.payment_intent_id) ?? 0) <
			Number(allocation.amount),
	);
};
