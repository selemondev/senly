import { ApiError } from "@senly/errors";
import { RefundReason, RefundStatus } from "@senly/shared";
import * as z from "zod";

import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	correctionCreditByIntent,
	listReceiptAllocations,
	listUncanceledReceiptAllocations,
} from "@/core/payments/receipt-allocations";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";

export const RELOCATED_TRANSFER_REVIEW_REASON = "relocated_transfer" as const;
export const RELOCATED_TRANSFER_CONFLICT_CODE =
	"PAYMENT_RECEIPT_RELOCATED_TRANSFER" as const;

const REVERSAL_REFUND_REASONS: RefundReason[] = [
	RefundReason.TRANSFER_MISSING,
	RefundReason.EXTERNAL_REVERSAL,
];

const receiptOriginSchema = z
	.looseObject({
		transaction: z.string().min(1).optional().catch(undefined),
		origin: z
			.looseObject({
				blockId: z.string().min(1).optional().catch(undefined),
			})
			.nullable()
			.optional()
			.catch(undefined),
	})
	.catch({});

type RelocatedTransferCandidate =
	| DbPaymentReceipt
	| {
			id: string;
			provider: string;
			network: string;
			asset_id: string;
			asset_amount: string;
			amount: number;
			currency?: string;
			account: string;
			payer_type: string | null;
			payer_identifier: string | null;
			payer_hash?: string | null;
			payer_removed_at?: Date | number | null;
			provider_transaction_id: string;
			status: string;
			review_reason: string | null;
			raw: unknown;
	  };

export interface RelocatedTransferConflict {
	sibling: DbPaymentReceipt;
	transaction: string;
	reason: "block_changed" | "prior_missing" | "relocated_review";
}

export const extractReceiptBlockId = (raw: unknown): string | null => {
	const value = receiptOriginSchema.parse(raw).origin?.blockId?.trim();
	return value ? value : null;
};

const normalizeTransactionForNetwork = (
	network: string,
	value: string,
	registry?: PaymentContext["paymentRegistry"],
): string => {
	const trimmed = value.trim();
	const normalized =
		registry
			?.router()
			.byNetwork(network)
			?.adapter.collect?.normalizeTransaction?.(network, trimmed) ?? null;
	return normalized ?? trimmed;
};

export const extractReceiptTransactionKey = (
	receipt: RelocatedTransferCandidate,
	registry?: PaymentContext["paymentRegistry"],
): string | null => {
	const providerTxId = receipt.provider_transaction_id.trim();
	const colonIdx = providerTxId.indexOf(":");
	const fromComposite =
		colonIdx > 0 ? providerTxId.slice(0, colonIdx).trim() : null;
	const fromRaw =
		receiptOriginSchema.parse(receipt.raw).transaction?.trim() || null;
	if (fromComposite === null) {
		if (fromRaw === null || fromRaw === providerTxId) return null;
	}
	const tx = fromRaw ?? fromComposite;
	if (!tx) return null;
	return normalizeTransactionForNetwork(receipt.network, tx, registry);
};

const samePartyAddress = (
	network: string,
	left: string,
	right: string,
	registry?: PaymentContext["paymentRegistry"],
): boolean => {
	const trimmedLeft = left.trim();
	const trimmedRight = right.trim();
	if (trimmedLeft === trimmedRight) return true;
	const collect = registry?.router().byNetwork(network)?.adapter.collect;
	if (collect !== undefined) {
		const normLeft = collect.normalizePayer(network, trimmedLeft);
		const normRight = collect.normalizePayer(network, trimmedRight);
		if (normLeft !== null && normRight !== null) {
			return normLeft === normRight;
		}
	}
	if (
		trimmedLeft.startsWith("0x") &&
		trimmedRight.startsWith("0x") &&
		trimmedLeft.toLowerCase() === trimmedRight.toLowerCase()
	) {
		return true;
	}
	return false;
};

const samePayer = (
	candidate: RelocatedTransferCandidate,
	sibling: DbPaymentReceipt,
	registry?: PaymentContext["paymentRegistry"],
): boolean => {
	const leftPayer = candidate.payer_identifier?.trim() || null;
	const rightPayer = sibling.payer_identifier?.trim() || null;
	if (leftPayer !== null && rightPayer !== null) {
		return samePartyAddress(candidate.network, leftPayer, rightPayer, registry);
	}
	if (candidate.payer_removed_at || sibling.payer_removed_at) {
		if (candidate.payer_hash && sibling.payer_hash) {
			return candidate.payer_hash === sibling.payer_hash;
		}
		return true;
	}
	return leftPayer === rightPayer;
};

const sameTransferIdentity = (
	candidate: RelocatedTransferCandidate,
	sibling: DbPaymentReceipt,
	registry?: PaymentContext["paymentRegistry"],
): boolean =>
	candidate.provider === sibling.provider &&
	candidate.network === sibling.network &&
	candidate.asset_id === sibling.asset_id &&
	(candidate.currency === undefined ||
		candidate.currency === sibling.currency) &&
	String(candidate.asset_amount) === String(sibling.asset_amount) &&
	Number(candidate.amount) === Number(sibling.amount) &&
	samePartyAddress(
		candidate.network,
		candidate.account,
		sibling.account,
		registry,
	) &&
	samePayer(candidate, sibling, registry);

const isReceiptSettlementOutstanding = async (
	adapter: DBAdapter,
	sibling: DbPaymentReceipt,
): Promise<boolean> => {
	if (sibling.status === "HELD") return true;
	if (sibling.status !== "SETTLED") return false;
	if (adapter.findMany === undefined) return true;

	const ops = getAdapterOperations(adapter);
	const allAllocations = await listReceiptAllocations(adapter, sibling.id);
	if (allAllocations.length > 0) {
		const activeAllocations = await listUncanceledReceiptAllocations(
			adapter,
			sibling.id,
		);
		if (activeAllocations.length === 0) return false;
		const intentIds = [
			...new Set(activeAllocations.map((row) => row.payment_intent_id)),
		];
		const [intentAllocations, corrections, reversals] = await Promise.all([
			ops.findAll("payment_receipt_allocations", [
				{ field: "payment_intent_id", value: intentIds, operator: "in" },
			]),
			correctionCreditByIntent(adapter, intentIds),
			ops.findAll("refunds", [
				{ field: "payment_intent_id", value: intentIds, operator: "in" },
				{ field: "status", value: RefundStatus.SUCCEEDED },
				{ field: "reason", value: REVERSAL_REFUND_REASONS, operator: "in" },
			]),
		]);
		const allocatedByIntent = new Map<string, number>();
		for (const row of intentAllocations) {
			allocatedByIntent.set(
				row.payment_intent_id,
				(allocatedByIntent.get(row.payment_intent_id) ?? 0) +
					Number(row.amount),
			);
		}
		const reversedByIntent = new Map<string, number>();
		for (const refund of reversals) {
			reversedByIntent.set(
				refund.payment_intent_id,
				(reversedByIntent.get(refund.payment_intent_id) ?? 0) +
					Number(refund.amount),
			);
		}
		for (const intentId of intentIds) {
			const netAllocated = Math.max(
				0,
				(allocatedByIntent.get(intentId) ?? 0) -
					(corrections.get(intentId) ?? 0),
			);
			const reversed = reversedByIntent.get(intentId) ?? 0;
			if (reversed < netAllocated) return true;
		}
		return false;
	}

	if (sibling.payment_intent_id) {
		const rawIntentId = stripPrefix(sibling.payment_intent_id);
		const reversals = await ops.findAll("refunds", [
			{ field: "payment_intent_id", value: rawIntentId },
			{ field: "status", value: RefundStatus.SUCCEEDED },
			{ field: "reason", value: REVERSAL_REFUND_REASONS, operator: "in" },
		]);
		const reversedTotal = reversals.reduce(
			(sum, refund) => sum + Number(refund.amount),
			0,
		);
		const settledAmount = Number(sibling.settled_amount ?? sibling.amount);
		return reversedTotal < settledAmount;
	}

	return true;
};

export const listTransactionSiblingReceipts = async (
	adapter: DBAdapter,
	input: {
		provider: string;
		network: string;
		transaction: string;
		lock?: "update";
	},
): Promise<readonly DbPaymentReceipt[]> => {
	if (adapter.findMany === undefined) return [];
	const ops = getAdapterOperations(adapter);
	return ops.findAll(
		"payment_receipts",
		[
			{ field: "provider", value: input.provider },
			{ field: "network", value: input.network },
			{
				field: "provider_transaction_id",
				value: input.transaction,
				operator: "starts_with",
			},
		],
		input.lock === "update"
			? {
					sortBy: { field: "id", direction: "asc" },
					lock: "update",
				}
			: {
					sortBy: { field: "id", direction: "asc" },
				},
	);
};

export const lockReceiptWithTransactionSiblings = async (
	adapter: DBAdapter,
	rawReceiptId: string,
	registry?: PaymentContext["paymentRegistry"],
): Promise<{
	receipt: DbPaymentReceipt | null;
	siblings: DbPaymentReceipt[];
}> => {
	if (adapter.findMany === undefined) {
		return { receipt: null, siblings: [] };
	}
	const ops = getAdapterOperations(adapter);
	const [initial] = await ops.findMany(
		"payment_receipts",
		[{ field: "id", value: rawReceiptId }],
		{ limit: 1 },
	);
	if (!initial) {
		return { receipt: null, siblings: [] };
	}
	const tx = extractReceiptTransactionKey(initial, registry);
	if (tx === null) {
		const [locked] = await ops.findMany(
			"payment_receipts",
			[{ field: "id", value: rawReceiptId }],
			{ limit: 1, lock: "update" },
		);
		return { receipt: locked ?? null, siblings: [] };
	}
	const lockedGroup = await listTransactionSiblingReceipts(adapter, {
		provider: initial.provider,
		network: initial.network,
		transaction: tx,
		lock: "update",
	});
	const lockedReceipt =
		lockedGroup.find((row) => row.id === rawReceiptId) ??
		(
			await ops.findMany(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{ limit: 1, lock: "update" },
			)
		)[0] ??
		null;
	return {
		receipt: lockedReceipt,
		siblings: lockedGroup.filter((row) => row.id !== rawReceiptId),
	};
};

export const findOutstandingRelocatedTransferConflict = async (
	adapter: DBAdapter,
	candidate: RelocatedTransferCandidate,
	options: {
		paymentRegistry?: PaymentContext["paymentRegistry"];
		lock?: "update";
		lockedSiblings?: readonly DbPaymentReceipt[];
		onChainReceiptKeys?: ReadonlySet<string>;
	} = {},
): Promise<RelocatedTransferConflict | null> => {
	if (adapter.findMany === undefined) return null;
	const tx = extractReceiptTransactionKey(candidate, options.paymentRegistry);
	if (tx === null) return null;

	const siblings =
		options.lockedSiblings ??
		(await listTransactionSiblingReceipts(adapter, {
			provider: candidate.provider,
			network: candidate.network,
			transaction: tx,
			lock: options.lock,
		}));

	const rawCandidateId = candidate.id ? stripPrefix(candidate.id) : "";
	const candidateBlockId = extractReceiptBlockId(candidate.raw);

	for (const sibling of siblings) {
		if (rawCandidateId !== "" && sibling.id === rawCandidateId) continue;
		if (sibling.provider_transaction_id === candidate.provider_transaction_id) {
			continue;
		}
		const siblingTx = extractReceiptTransactionKey(
			sibling,
			options.paymentRegistry,
		);
		const siblingMatchesTx =
			siblingTx === tx ||
			normalizeTransactionForNetwork(
				sibling.network,
				sibling.provider_transaction_id,
				options.paymentRegistry,
			) === tx;
		if (!siblingMatchesTx) continue;
		if (!sameTransferIdentity(candidate, sibling, options.paymentRegistry)) {
			continue;
		}

		const siblingBlockId = extractReceiptBlockId(sibling.raw);
		const priorMissing =
			sibling.review_reason === "settled_transfer_missing" ||
			(options.onChainReceiptKeys !== undefined &&
				!options.onChainReceiptKeys.has(sibling.provider_transaction_id));
		const blockChanged =
			candidateBlockId !== null &&
			siblingBlockId !== null &&
			candidateBlockId !== siblingBlockId;
		const alreadyFlagged =
			candidate.review_reason === RELOCATED_TRANSFER_REVIEW_REASON;

		if (!priorMissing && !blockChanged && !alreadyFlagged) continue;

		if (await isReceiptSettlementOutstanding(adapter, sibling)) {
			return {
				sibling,
				transaction: tx,
				reason: priorMissing
					? "prior_missing"
					: blockChanged
						? "block_changed"
						: "relocated_review",
			};
		}
	}

	return null;
};

export const assertNoOutstandingRelocatedTransfer = async (
	adapter: DBAdapter,
	receipt: RelocatedTransferCandidate,
	options: {
		paymentRegistry?: PaymentContext["paymentRegistry"];
		lockedSiblings?: readonly DbPaymentReceipt[];
	} = {},
): Promise<void> => {
	const conflict = await findOutstandingRelocatedTransferConflict(
		adapter,
		receipt,
		options,
	);
	if (!conflict) return;

	const publicReceiptId = addPrefix(
		"payment_receipts",
		stripPrefix(receipt.id),
	);
	const conflictingReceiptId = addPrefix(
		"payment_receipts",
		conflict.sibling.id,
	);
	const conflictingIntentId = conflict.sibling.payment_intent_id
		? addPrefix("payment_intents", conflict.sibling.payment_intent_id)
		: null;
	throw new ApiError(
		`Payment receipt ${publicReceiptId} relocates transfer ${conflict.transaction} whose prior receipt ${conflictingReceiptId} is still ${conflict.sibling.status}; reverse or reconcile the prior settlement first`,
		RELOCATED_TRANSFER_CONFLICT_CODE,
		409,
		{
			conflicting_receipt_id: conflictingReceiptId,
			conflicting_payment_intent_id: conflictingIntentId,
			conflicting_receipt_status: conflict.sibling.status,
			conflicting_review_reason: conflict.sibling.review_reason,
			transaction: conflict.transaction,
		},
	);
};
