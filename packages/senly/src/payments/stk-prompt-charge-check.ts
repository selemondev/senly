import { PaymentIntentStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import {
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import { stripPrefix } from "@/core/db/utils";
import type { ProviderTiming } from "@/core/payments/contract";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { DARAJA_CATALOG_NETWORK } from "@/core/providers/catalog";
import { enqueueAttemptCheckJob } from "@/core/queue/queues/jobs";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";

import {
	type AttemptWindow,
	attemptWindowAt,
	promptWindowMs,
	stkPromptTiming,
} from "./attempts/windows";
import { isClaimableReceipt } from "./payment-receipt-state";
import { bookStkDuplicateCharge } from "./stk-duplicate-charge";
import {
	hasStkCallbackReport,
	ownStkCallbackReceipts,
	stkReceiptNumber,
} from "./stk-receipt";

type PromptStores = Pick<PaymentContext, "internalQueues"> & {
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
};

type UnsettledPrompt = PaymentAttemptRecord & { provider_reference: string };

const UNSETTLED_PROMPT_STATUSES: Partial<Record<PaymentAttemptStatus, true>> = {
	SUPERSEDED: true,
	FAILED: true,
};

const isUnsettledOtherPrompt = (
	paidProviderTransactionId: string | null,
	attempt: PaymentAttemptRecord,
): attempt is UnsettledPrompt =>
	attempt.flow === "PUSH_PROMPT" &&
	attempt.provider_reference !== null &&
	attempt.provider_reference !== paidProviderTransactionId &&
	UNSETTLED_PROMPT_STATUSES[attempt.status] === true;

export const stkPromptWindow = (
	attempt: Pick<
		PaymentAttemptRecord,
		"created_at" | "expires_at" | "watch_until"
	>,
	timing: Pick<
		ProviderTiming,
		"promptExpiresAfterMs" | "promptWatchAfterMs"
	> = stkPromptTiming(),
): AttemptWindow | null => {
	if (attempt.expires_at && attempt.watch_until) {
		return { expires_at: attempt.expires_at, watch_until: attempt.watch_until };
	}
	const window = promptWindowMs(timing);
	return window && attemptWindowAt(attempt.created_at, window);
};

export const scheduleStkPromptChargeChecks = async (
	stores: Pick<PromptStores, "adapter" | "internalAdapter"> & {
		internalQueues: InternalQueues;
		paymentRegistry?: Pick<ProviderRegistry, "timing"> | undefined;
	},
	paid: PaymentIntentResponse,
	_providerAccountId: string,
) => {
	if (paid.status !== PaymentIntentStatus.SUCCEEDED || paid.test_clock_id) {
		return;
	}
	const latestAttempt = (
		await stores.internalAdapter.findLatestPaymentAttempts([paid.id])
	).get(paid.id);
	const paidProviderTransactionId = attemptProviderTransactionId(latestAttempt);
	for (const attempt of await stores.internalAdapter.listPaymentAttemptsForIntent(
		paid.id,
	)) {
		if (
			!isUnsettledOtherPrompt(paidProviderTransactionId, attempt) ||
			(await hasStkCallbackReport(stores.adapter, {
				id: paid.id,
				checkoutRequestId: attempt.provider_reference,
			}))
		) {
			continue;
		}
		const timing =
			stores.paymentRegistry?.timing(
				attempt.provider,
				paid.test_clock_id ?? null,
			) ?? stkPromptTiming();
		const window = stkPromptWindow(attempt, timing);
		if (!window) continue;
		await enqueueAttemptCheckJob(
			stores.internalQueues,
			{
				attempt_id: attempt.id,
				attempt: 0,
				network: attempt.network,
			},
			{ delay: Math.max(0, window.expires_at.getTime() - now().getTime()) },
		);
	}
};

export const findUnreportedStkPrompt = async (
	stores: Pick<PromptStores, "adapter" | "internalAdapter">,
	paid: PaymentIntentResponse,
	checkoutRequestId: string,
): Promise<UnsettledPrompt | null> => {
	if (paid.status !== PaymentIntentStatus.SUCCEEDED) return null;
	const attempt =
		await stores.internalAdapter.findPaymentAttemptByProviderReference(
			"DARAJA",
			checkoutRequestId,
		);
	const latestAttempt = (
		await stores.internalAdapter.findLatestPaymentAttempts([paid.id])
	).get(paid.id);
	const paidProviderTransactionId = attemptProviderTransactionId(latestAttempt);
	if (
		!attempt ||
		stripPrefix(attempt.payment_intent_id) !== stripPrefix(paid.id) ||
		!isUnsettledOtherPrompt(paidProviderTransactionId, attempt)
	) {
		return null;
	}
	return (await hasStkCallbackReport(stores.adapter, {
		id: paid.id,
		checkoutRequestId,
	}))
		? null
		: attempt;
};

export const isPaidReceiptKnown = async (
	stores: Pick<PromptStores, "adapter" | "internalAdapter">,
	paid: Pick<PaymentIntentResponse, "id"> & {
		provider_transaction_id?: string | null;
		provider_metadata?: unknown;
	},
) => {
	const latestAttempt =
		paid.provider_transaction_id === undefined ||
		paid.provider_metadata === undefined
			? (await stores.internalAdapter.findLatestPaymentAttempts([paid.id])).get(
					paid.id,
				)
			: undefined;
	const providerTransactionId =
		paid.provider_transaction_id !== undefined
			? paid.provider_transaction_id
			: attemptProviderTransactionId(latestAttempt);
	const providerMetadata =
		paid.provider_metadata !== undefined
			? paid.provider_metadata
			: attemptProviderMetadata(latestAttempt);
	if (
		stkReceiptNumber({ provider_metadata: providerMetadata }) ||
		!providerTransactionId
	) {
		return true;
	}
	const settledBy =
		await stores.internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			DARAJA_CATALOG_NETWORK.id,
			providerTransactionId,
		);
	if (settledBy) return true;
	return (
		(
			await ownStkCallbackReceipts(stores.adapter, {
				id: paid.id,
				checkoutRequestId: providerTransactionId,
			})
		).length > 0
	);
};

export const bookStkPromptCharge = (
	stores: PromptStores,
	paid: PaymentIntentResponse,
	prompt: UnsettledPrompt,
	receiptNumber: string,
	writer: { apiVersion: string; requestId: string },
) =>
	runWithTransaction(
		stores.adapter,
		async () => {
			const receipt =
				await stores.internalAdapter.lockPaymentReceiptByProviderTransactionId(
					"DARAJA",
					DARAJA_CATALOG_NETWORK.id,
					receiptNumber,
				);
			const lockedAttempts =
				await stores.internalAdapter.lockPaymentAttemptsForIntent(paid.id);
			const current = lockedAttempts.find(
				(attempt) => attempt.id === prompt.id,
			);
			const latestAttempt = (
				await stores.internalAdapter.findLatestPaymentAttempts([paid.id])
			).get(paid.id);
			const paidProviderTransactionId =
				attemptProviderTransactionId(latestAttempt);
			if (
				!receipt ||
				!isClaimableReceipt(receipt) ||
				!current ||
				!isUnsettledOtherPrompt(paidProviderTransactionId, current)
			) {
				return null;
			}
			return bookStkDuplicateCharge(
				stores,
				{
					paymentIntentId: paid.id,
					checkoutRequestId: current.provider_reference,
					receiptNumber,
					amount: receipt.amount,
					receipt,
				},
				writer,
			);
		},
		{ requireTransaction: true },
	);
