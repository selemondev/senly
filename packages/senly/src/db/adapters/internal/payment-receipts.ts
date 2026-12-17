import { ApiError } from "@senly/errors";
import {
	canTransitionPaymentReceipt,
	type PaymentReceiptEvent,
	type PaymentReceiptStatus,
	transitionPaymentReceipt,
} from "@senly/machines";
import type { Currency } from "@senly/shared";
import {
	EventsEnum,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	integerDecimalString,
} from "@/core/db/adapters/internal/adapter-shared";
import { paymentReceiptResponse } from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { describePaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import {
	paymentReceiptStatusOf,
	type ReceiptLinks,
} from "@/core/payments/payment-receipt-state";
import { recordReceiptAllocation } from "@/core/payments/receipt-allocations";
import { payerHash } from "@/core/security/instance-key";
import type {
	InternalAdapter,
	PaymentReceiptInsert,
} from "@/core/types/context";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";
import { DEFAULT_VERSION } from "@/core/utils/version";

type PaymentReceiptsMethodKeys =
	| "createPaymentReceipt"
	| "findPaymentReceiptById"
	| "findPaymentReceiptByProviderTransactionId"
	| "findSettledReceiptForPaymentIntent"
	| "updatePaymentReceipt"
	| "lockPaymentReceiptByProviderTransactionId"
	| "updatePaymentReceiptUnderLock"
	| "findUnclaimedPaymentReceipts"
	| "findPaymentReceiptsByReference"
	| "listPaymentReceiptsInReview"
	| "listUnverifiedPaymentReceipts"
	| "claimPaymentReceipt"
	| "recordPushPromptReceipt"
	| "reviewPaymentReceipt"
	| "flagSettledPaymentReceiptNeedsReview";

const referenceCases = (reference: string) => [
	...new Set([reference, reference.toLowerCase(), reference.toUpperCase()]),
];

interface PaymentReceiptStatusChange {
	from: string;
	to: string;
	at: string;
}

interface PaymentReceiptStatusMove {
	status?: PaymentReceiptStatus;
	settled_at?: Date | null;
	settled_amount?: number;
	settled_currency?: string;
	status_changes?: PaymentReceiptStatusChange[];
}

const MOVE_INTO: Partial<
	Record<PaymentReceiptStatus, PaymentReceiptEvent["type"]>
> = {
	HELD: "HOLD",
	IGNORED: "IGNORE",
	SETTLED: "SETTLE",
	UNMATCHED: "NO_MATCH",
	NEEDS_REVIEW: "REVIEW",
};

const statusMove = (
	row: DbPaymentReceipt,
	target: PaymentReceiptStatus,
	settledAt?: Date | null,
	settledAmount?: number,
): PaymentReceiptStatusMove => {
	// SAFETY: the payment_receipt_status enum allows only PaymentReceiptStatus values.
	const current = row.status as PaymentReceiptStatus;
	const type = MOVE_INTO[target];
	if (type === undefined || !canTransitionPaymentReceipt(current, { type })) {
		return {};
	}
	const at = realClock.now();
	const status = transitionPaymentReceipt(current, { type });
	const move: PaymentReceiptStatusMove = {
		status,
		settled_at:
			status === "SETTLED"
				? (row.settled_at ?? settledAt ?? at)
				: row.settled_at,
		status_changes: [
			// SAFETY: payment_receipts.status_changes is a JSON array this adapter writes.
			...(row.status_changes as PaymentReceiptStatusChange[]),
			{ from: current, to: status, at: at.toISOString() },
		],
	};
	if (
		status === "SETTLED" &&
		(row.settled_amount === null || settledAmount !== undefined)
	) {
		move.settled_amount = settledAmount ?? Number(row.amount);
		move.settled_currency = row.currency;
	}
	return move;
};

const settlement = (
	row: DbPaymentReceipt,
	change: { [K in keyof ReceiptLinks]?: ReceiptLinks[K] | undefined },
	settledAt?: Date | null,
	settledAmount?: number,
) =>
	statusMove(
		row,
		paymentReceiptStatusOf({
			matched_invoice_id:
				change.matched_invoice_id === undefined
					? row.matched_invoice_id
					: change.matched_invoice_id,
			payment_intent_id:
				change.payment_intent_id === undefined
					? row.payment_intent_id
					: change.payment_intent_id,
			raw: change.raw === undefined ? row.raw : change.raw,
		}),
		settledAt,
		settledAmount,
	);

interface CopiedColumns {
	asset_amount?: string;
	payer_type?: string | null;
	payer_identifier?: string | null;
}

const copiedColumns = (data: {
	amount?: number;
	normalized_payer_phone_number?: string | null;
}): CopiedColumns => {
	const copied: CopiedColumns = {};
	if (data.amount !== undefined) copied.asset_amount = String(data.amount);
	if (data.normalized_payer_phone_number !== undefined) {
		copied.payer_type = data.normalized_payer_phone_number ? "phone" : null;
		copied.payer_identifier = data.normalized_payer_phone_number;
	}
	return copied;
};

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
		internalAdapter,
		options: adapterOptions,
		update,
	} = ctx;

	const emitReceiptLifecycleEvent = async (
		row: DbPaymentReceipt,
		status: PaymentReceiptStatus,
	) => {
		if (status === "IGNORED" || row.review_reason === "low_value") return;
		const eventMap: Partial<
			Record<
				PaymentReceiptStatus,
				| typeof EventsEnum.PAYMENT_RECEIPT_DETECTED
				| typeof EventsEnum.PAYMENT_RECEIPT_HELD
				| typeof EventsEnum.PAYMENT_RECEIPT_SETTLED
				| typeof EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW
				| typeof EventsEnum.PAYMENT_RECEIPT_DROPPED
			>
		> = {
			DETECTED: EventsEnum.PAYMENT_RECEIPT_DETECTED,
			HELD: EventsEnum.PAYMENT_RECEIPT_HELD,
			SETTLED: EventsEnum.PAYMENT_RECEIPT_SETTLED,
			NEEDS_REVIEW: EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW,
			DROPPED: EventsEnum.PAYMENT_RECEIPT_DROPPED,
		};
		const eventType = eventMap[status];
		if (!eventType) return;
		const receiptView = await describePaymentReceipt(
			adapter,
			row,
			paymentLineOptionsFor(adapterOptions.paymentErrorRegistry?.()),
		);
		const apiVersion = adapterOptions.apiVersion ?? DEFAULT_VERSION;
		const idempotencyKey = generateEventIdempotencyKey(
			eventType,
			`${stripPrefix(row.id)}:${status}`,
		);
		if (eventType === EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW) {
			const created = await internalAdapter.createEvent({
				type: eventType,
				data: {
					payment_receipt: receiptView,
					review_reason: row.review_reason ?? null,
				},
				object_type: "payment_receipt",
				object_id: addPrefix("payment_receipts", row.id),
				api_version: apiVersion,
				idempotency_key: idempotencyKey,
			});
			await adapterOptions.onInternalEventCreated?.(created);
			return;
		}
		const created = await internalAdapter.createEvent({
			type: eventType,
			data: { payment_receipt: receiptView },
			object_type: "payment_receipt",
			object_id: addPrefix("payment_receipts", row.id),
			api_version: apiVersion,
			idempotency_key: idempotencyKey,
		});
		await adapterOptions.onInternalEventCreated?.(created);
	};

	const resolveIntentClearingCreatedAt = async (
		paymentIntentId: string | null | undefined,
	): Promise<Date | null> => {
		if (!paymentIntentId) return null;
		const clearingEntry = await findOne("ledger_entries", [
			{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
			{ field: "direction", value: LedgerDirection.DEBIT },
			{ field: "source_type", value: "payment_intent" },
			{ field: "source_id", value: stripPrefix(paymentIntentId) },
		]);
		return clearingEntry?.created_at ?? null;
	};

	const insertReceipt = async (
		receipt: PaymentReceiptInsert & { settled_at?: Date },
	) => {
		if (!receipt.simulated) {
			await guardPaymentInstanceMode(receipt.payment_intent_id, {
				provider: receipt.provider,
				network: receipt.network,
				pinIfMissing: true,
			});
		}
		const timestamps = createTimestampPair();
		const status =
			receipt.status ??
			paymentReceiptStatusOf({
				matched_invoice_id: receipt.matched_invoice_id ?? null,
				payment_intent_id: receipt.payment_intent_id ?? null,
				raw: receipt.raw,
			});
		const resolvedSettledAt =
			status === "SETTLED"
				? (receipt.settled_at ??
					(await resolveIntentClearingCreatedAt(receipt.payment_intent_id)) ??
					timestamps.created_at)
				: null;
		const resolvedPayerType =
			receipt.payer_type !== undefined
				? receipt.payer_type
				: receipt.normalized_payer_phone_number
					? "phone"
					: null;
		const resolvedPayerIdentifier =
			receipt.payer_identifier !== undefined
				? receipt.payer_identifier
				: (receipt.normalized_payer_phone_number ?? null);
		const resolvedPayerHash =
			receipt.payer_hash !== undefined
				? receipt.payer_hash
				: adapterOptions.instanceSecret &&
					  (resolvedPayerType === "phone" ||
							resolvedPayerType === "address") &&
					  resolvedPayerIdentifier
					? payerHash(adapterOptions.instanceSecret, {
							type: resolvedPayerType,
							value: resolvedPayerIdentifier,
						})
					: null;
		const result = await create("payment_receipts", {
			provider: receipt.provider,
			provider_transaction_id: receipt.provider_transaction_id,
			payment_reference: receipt.payment_reference,
			amount: receipt.amount,
			currency: receipt.currency,
			provider_transaction_time: receipt.provider_transaction_time,
			receiver_reference: receipt.receiver_reference,
			account_balance_snapshot: receipt.account_balance_snapshot,
			external_reference: receipt.external_reference,
			payer_phone_number: receipt.payer_phone_number,
			normalized_payer_phone_number: receipt.normalized_payer_phone_number,
			payer_is_masked: receipt.payer_is_masked,
			payer_first_name: receipt.payer_first_name,
			payer_middle_name: receipt.payer_middle_name,
			payer_last_name: receipt.payer_last_name,
			matched_invoice_id: receipt.matched_invoice_id,
			payment_intent_id: receipt.payment_intent_id,
			transaction_record_id: receipt.transaction_record_id,
			raw: receipt.raw,
			simulated: receipt.simulated ?? false,
			status,
			status_changes: [],
			network: receipt.network,
			asset_id: receipt.asset_id,
			asset_amount: integerDecimalString(
				"payment_receipts",
				"asset_amount",
				receipt.asset_amount,
			),
			payer_type: resolvedPayerType,
			payer_identifier: resolvedPayerIdentifier,
			payer_hash: resolvedPayerHash,
			account: receipt.account,
			occurred_at: new Date(receipt.occurred_at * 1000),
			settled_at: resolvedSettledAt,
			settled_amount: status === "SETTLED" ? receipt.amount : null,
			settled_currency: status === "SETTLED" ? receipt.currency : null,
			review_reason: receipt.review_reason ?? null,
			...timestamps,
		});
		if (status === "SETTLED" && receipt.payment_intent_id) {
			await recordAllocationIfIntentSucceeded(
				result,
				receipt.payment_intent_id,
			);
		}
		await emitReceiptLifecycleEvent(result, status);
		return paymentReceiptResponse(result);
	};

	const recordAllocationIfIntentSucceeded = async (
		row: DbPaymentReceipt,
		paymentIntentId: string,
	) => {
		const intent = await findOne("payment_intents", [
			{ field: "id", value: stripPrefix(paymentIntentId) },
		]);
		if (intent?.status !== PaymentIntentStatus.SUCCEEDED) return;
		await recordReceiptAllocation(adapter, {
			receiptId: row.id,
			paymentIntentId: intent.id,
			amount: Number(row.settled_amount ?? row.amount),
			// SAFETY: payment_receipts.settled_currency and currency store ISO-4217 Currency codes.
			currency: (row.settled_currency ?? row.currency) as Currency,
			settledAt: row.settled_at ?? row.updated_at,
		});
	};

	return {
		createPaymentReceipt: async (receipt) =>
			runWithTransaction(adapter, () => insertReceipt(receipt)),

		recordPushPromptReceipt: async (receipt) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[
						{ field: "provider", value: receipt.provider },
						{ field: "network", value: receipt.network },
						{
							field: "provider_transaction_id",
							value: receipt.provider_transaction_id,
						},
					],
					{ limit: 1, lock: "update" },
				);
				if (!row) {
					const created = await insertReceipt(receipt);
					if (receipt.payment_intent_id) {
						const stored = await findOne("payment_receipts", [
							{ field: "id", value: created.id },
						]);
						if (stored) {
							await recordAllocationIfIntentSucceeded(
								stored,
								receipt.payment_intent_id,
							);
						}
					}
					return created;
				}
				if (row.payment_intent_id) {
					if (
						receipt.payment_intent_id &&
						stripPrefix(row.payment_intent_id) !==
							stripPrefix(receipt.payment_intent_id)
					) {
						throw new ApiError(
							"Payment receipt is already recorded for another payment intent",
							"PAYMENT_RECEIPT_ALREADY_CLAIMED",
							409,
						);
					}
					await recordAllocationIfIntentSucceeded(row, row.payment_intent_id);
					return paymentReceiptResponse(row);
				}
				await checkPaymentInstanceMode(
					async () => receipt.payment_intent_id,
					async () => ({ provider: row.provider, network: row.network }),
				);
				const resolvedSettledAt =
					receipt.settled_at ??
					(await resolveIntentClearingCreatedAt(receipt.payment_intent_id));
				const settled = await update(
					"payment_receipts",
					[
						{ field: "id", value: row.id },
						{ field: "payment_intent_id", value: null },
					],
					{
						payment_intent_id: receipt.payment_intent_id,
						...statusMove(row, "SETTLED", resolvedSettledAt),
					},
				);
				const finalRow = settled ?? row;
				if (settled && settled.status !== row.status) {
					// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
					const nextStatus = settled.status as PaymentReceiptStatus;
					await emitReceiptLifecycleEvent(settled, nextStatus);
				}
				if (receipt.payment_intent_id) {
					await recordAllocationIfIntentSucceeded(
						finalRow,
						receipt.payment_intent_id,
					);
				}
				return paymentReceiptResponse(finalRow);
			}),

		findPaymentReceiptById: async (receiptId) => {
			const result = await findOne("payment_receipts", [
				{ field: "id", value: receiptId },
			]);
			if (!result) return null;
			return paymentReceiptResponse(result);
		},

		findPaymentReceiptByProviderTransactionId: async (
			provider,
			network,
			providerTransactionId,
		) => {
			const result = await findOne("payment_receipts", [
				{ field: "provider", value: provider },
				{ field: "network", value: network },
				{ field: "provider_transaction_id", value: providerTransactionId },
			]);
			if (!result) return null;
			return paymentReceiptResponse(result);
		},

		findSettledReceiptForPaymentIntent: async (paymentIntentId) => {
			const rows = await findMany(
				"payment_receipts",
				[{ field: "payment_intent_id", value: paymentIntentId }],
				{ limit: 10, sortBy: { field: "created_at", direction: "desc" } },
			);
			const settled =
				rows.find((row) => row.status === "SETTLED") ?? rows[0] ?? null;
			return settled ? paymentReceiptResponse(settled) : null;
		},

		updatePaymentReceipt: async (receiptId: string, data) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) {
					throw new Error(`Payment receipt ${receiptId} not found`);
				}
				await checkPaymentInstanceMode(
					async () => data.payment_intent_id ?? row.payment_intent_id,
					async () => ({ provider: row.provider, network: row.network }),
				);
				const {
					settled_at: requestedSettledAt,
					settled_amount: requestedSettledAmount,
					status: requestedStatus,
					...updateFields
				} = data;
				const move =
					requestedStatus === undefined
						? settlement(
								row,
								updateFields,
								requestedSettledAt,
								requestedSettledAmount,
							)
						: statusMove(
								row,
								requestedStatus,
								requestedSettledAt,
								requestedSettledAmount,
							);
				const patch: Parameters<typeof update<"payment_receipts">>[2] = {
					...updateFields,
					...copiedColumns(updateFields),
				};
				if (requestedStatus !== undefined && move.status === undefined) {
					patch.status = requestedStatus;
				} else {
					Object.assign(patch, move);
				}
				if (requestedSettledAmount !== undefined) {
					patch.settled_amount = requestedSettledAmount;
				}
				const result = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					patch,
				);
				if (!result) {
					throw new Error(`Payment receipt ${receiptId} not found`);
				}
				if (result.status !== row.status) {
					// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
					const nextStatus = result.status as PaymentReceiptStatus;
					await emitReceiptLifecycleEvent(result, nextStatus);
				}
				return paymentReceiptResponse(result);
			}),

		lockPaymentReceiptByProviderTransactionId: async (
			provider,
			network,
			providerTransactionId,
		) => {
			const [row] = await findMany(
				"payment_receipts",
				[
					{ field: "provider", value: provider },
					{ field: "network", value: network },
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
				await checkPaymentInstanceMode(
					async () => row.payment_intent_id,
					async () => ({ provider: row.provider, network: row.network }),
				);
				const data = change(paymentReceiptResponse(row));
				if (!data) return null;
				const updated = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ ...data, ...copiedColumns(data), ...settlement(row, data) },
				);
				if (updated && updated.status !== row.status) {
					// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
					const nextStatus = updated.status as PaymentReceiptStatus;
					await emitReceiptLifecycleEvent(updated, nextStatus);
				}
				return updated ? paymentReceiptResponse(updated) : null;
			}),

		findUnclaimedPaymentReceipts: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "provider", value: query.provider },
					{
						field: "payment_reference",
						value: referenceCases(query.payment_reference),
						operator: "in",
					},
					{ field: "amount", value: query.amount },
					{ field: "payment_intent_id", value: null },
					{ field: "matched_invoice_id", value: null },
					{
						field: "occurred_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "occurred_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10 },
			);
			return rows.map(paymentReceiptResponse);
		},

		listPaymentReceiptsInReview: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "provider", value: query.provider },
					{ field: "network", value: query.network },
					{ field: "status", value: "NEEDS_REVIEW" },
					{ field: "review_reason", value: query.review_reason },
				],
				{
					limit: query.limit,
					sortBy: { field: "created_at", direction: "asc" },
				},
			);
			return rows.map(paymentReceiptResponse);
		},

		listUnverifiedPaymentReceipts: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "provider", value: query.provider },
					{ field: "network", value: query.network },
					{ field: "status", value: "DETECTED" },
				],
				{
					limit: query.limit,
					sortBy: { field: "created_at", direction: "desc" },
				},
			);
			return rows.map(paymentReceiptResponse);
		},

		findPaymentReceiptsByReference: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "provider", value: query.provider },
					{
						field: "payment_reference",
						value: referenceCases(query.payment_reference),
						operator: "in",
					},
					{ field: "amount", value: query.amount },
					{
						field: "occurred_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "occurred_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10, sortBy: { field: "id", direction: "asc" } },
			);
			return rows.map(paymentReceiptResponse);
		},

		claimPaymentReceipt: async (receiptId, paymentIntentId, settledAt) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[
						{ field: "id", value: receiptId },
						{ field: "payment_intent_id", value: null },
					],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				await checkPaymentInstanceMode(
					async () => paymentIntentId,
					async () => ({ provider: row.provider, network: row.network }),
				);
				const resolvedSettledAt =
					settledAt ?? (await resolveIntentClearingCreatedAt(paymentIntentId));
				const result = await update(
					"payment_receipts",
					[
						{ field: "id", value: receiptId },
						{ field: "payment_intent_id", value: null },
					],
					{
						payment_intent_id: paymentIntentId,
						...settlement(
							row,
							{ payment_intent_id: paymentIntentId },
							resolvedSettledAt,
						),
					},
				);
				if (result) {
					if (result.status !== row.status) {
						// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
						const nextStatus = result.status as PaymentReceiptStatus;
						await emitReceiptLifecycleEvent(result, nextStatus);
					}
					await recordAllocationIfIntentSucceeded(result, paymentIntentId);
				}
				return result ? paymentReceiptResponse(result) : null;
			}),

		reviewPaymentReceipt: async (receiptId, reason) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				await checkPaymentInstanceMode(
					async () => row.payment_intent_id,
					async () => ({ provider: row.provider, network: row.network }),
				);
				const move = statusMove(row, "NEEDS_REVIEW");
				if (move.status === undefined) return null;
				const result = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ ...move, review_reason: reason },
				);
				if (result && result.status !== row.status) {
					// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
					const nextStatus = result.status as PaymentReceiptStatus;
					await emitReceiptLifecycleEvent(result, nextStatus);
				}
				return result ? paymentReceiptResponse(result) : null;
			}),

		flagSettledPaymentReceiptNeedsReview: async (receiptId, reason) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ limit: 1, lock: "update" },
				);
				if (!row || row.status !== "SETTLED") return null;
				await checkPaymentInstanceMode(
					async () => row.payment_intent_id,
					async () => ({ provider: row.provider, network: row.network }),
				);
				if (row.review_reason === reason) {
					return paymentReceiptResponse(row);
				}
				const result = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ review_reason: reason },
				);
				if (!result) return null;
				const receiptView = await describePaymentReceipt(
					adapter,
					result,
					paymentLineOptionsFor(adapterOptions.paymentErrorRegistry?.()),
				);
				const apiVersion = adapterOptions.apiVersion ?? DEFAULT_VERSION;
				const created = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW,
					data: {
						payment_receipt: receiptView,
						review_reason: reason,
					},
					object_type: "payment_receipt",
					object_id: addPrefix("payment_receipts", result.id),
					api_version: apiVersion,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW,
						`${stripPrefix(result.id)}:SETTLED:${reason}`,
					),
				});
				await adapterOptions.onInternalEventCreated?.(created);
				return paymentReceiptResponse(result);
			}),
	};
};
