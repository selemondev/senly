import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { nowUnix } from "@/core/context/clock";
import {
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import { receiptPayerFitsIntentPhone } from "@/core/payments/receipt-payer-phone";
import {
	parseStkCallbackBody,
	stkCallbackSchema,
} from "@/core/providers/daraja/contracts";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

import {
	announceLinkedPaymentReceipt,
	type LinkedReceiptContext,
} from "./linked-payment-receipt";
import { providerAmountStep, quantizeToAmountStep } from "./money-scale";
import { isClaimableReceipt } from "./payment-receipt-state";
import { adoptReceiptAsTransactionReference } from "./payment-transaction";
import { wakeRefundsAwaitingReceipt } from "./refund-reversal-claim";

const RECEIPT_WINDOW_BEFORE_SECONDS = 60;
const RECEIPT_WINDOW_AFTER_SECONDS = 10 * 60;

const stkProviderMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
		checkout_request_id: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

export const stkAccountReference = (
	intent: Pick<PaymentIntentResponse, "id">,
) => intent.id.replace(/[^0-9A-Za-z]/g, "").slice(-12);

export const stkReceiptNumber = (source: {
	provider_metadata?: unknown;
	raw?: unknown;
}) =>
	stkProviderMetadataSchema.parse(source.provider_metadata ?? source.raw)
		.provider_receipt_number ?? null;

const stkCallbackSummarySchema = z.object({
	checkout_request_id: z.string(),
	provider_receipt_number: z.string().min(1).optional(),
});

type StkCallbackReport = z.output<typeof stkCallbackSummarySchema>;

const stkCallbackReport = (rawPayload: string): StkCallbackReport | null => {
	const payload: unknown = JSON.parse(rawPayload);
	const summary = stkCallbackSummarySchema.safeParse(payload);
	if (summary.success) return summary.data;
	if (!stkCallbackSchema.safeParse(payload).success) return null;
	const callback = parseStkCallbackBody(payload);
	return {
		checkout_request_id: callback.checkout_request_id,
		provider_receipt_number: callback.provider_receipt_number,
	};
};

export const stkCallbackReceiptNumber = (rawPayload: string): string | null =>
	stkCallbackReport(rawPayload)?.provider_receipt_number ?? null;

const stkCallbackReports = async (adapter: DBAdapter, where: Where[]) =>
	(
		await getAdapterOperations(adapter).findMany(
			"provider_event_records",
			[{ field: "event_type", value: "stk.callback" }, ...where],
			{ limit: 20 },
		)
	).flatMap((record) => {
		const reported = stkCallbackReport(String(record.raw_payload));
		return reported ? [reported] : [];
	});

const promptCallbackReports = async (
	adapter: DBAdapter,
	intent: { id: string; checkoutRequestId: string },
) =>
	(
		await stkCallbackReports(adapter, [
			{ field: "payment_intent_id", value: stripPrefix(intent.id) },
			{
				field: "raw_payload",
				value: intent.checkoutRequestId,
				operator: "contains",
			},
		])
	).filter(
		(reported) => reported.checkout_request_id === intent.checkoutRequestId,
	);

export const ownStkCallbackReceipts = async (
	adapter: DBAdapter,
	intent: { id: string; checkoutRequestId: string },
) =>
	(await promptCallbackReports(adapter, intent)).flatMap((reported) =>
		reported.provider_receipt_number ? [reported.provider_receipt_number] : [],
	);

export const hasStkCallbackReport = async (
	adapter: DBAdapter,
	intent: { id: string; checkoutRequestId: string },
) => (await promptCallbackReports(adapter, intent)).length > 0;

type ReversibleIntent = Pick<
	PaymentIntentResponse,
	| "id"
	| "amount"
	| "invoice_id"
	| "subscription_id"
	| "created_at"
	| "completed_at"
> &
	Partial<Pick<PaymentIntentResponse, "currency">> & {
		provider?: string;
		phone_number?: string;
		provider_transaction_id?: string | null;
		provider_metadata?: unknown;
	};

const claimPulledReceipt = async (
	context: LinkedReceiptContext &
		Pick<PaymentContext, "logger"> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	adapter: DBAdapter,
	intent: ReversibleIntent,
	writer: { apiVersion: string; requestId?: string | null },
) => {
	const { internalAdapter } = context;
	const state = await readIntentProviderState(internalAdapter, intent.id);
	const intentProvider = intent.provider ?? state.provider;
	const intentPhone = intent.phone_number ?? state.phone_number;
	const intentProviderTransactionId =
		intent.provider_transaction_id !== undefined
			? intent.provider_transaction_id
			: state.provider_transaction_id;
	const intentProviderMetadata =
		intent.provider_metadata !== undefined
			? intent.provider_metadata
			: state.provider_metadata;
	const step = providerAmountStep(
		context.paymentRegistry?.router(),
		intentProvider,
		intent.currency,
	);
	const siblingIntents = intent.invoice_id
		? await internalAdapter.findPaymentIntentsByInvoice(intent.invoice_id)
		: [];
	const siblingAttempts =
		siblingIntents.length > 0
			? await internalAdapter.findLatestPaymentAttempts(
					siblingIntents.map((item) => item.id),
				)
			: new Map();
	const siblingReceipts = new Set(
		siblingIntents
			.map((item) =>
				stkReceiptNumber({
					provider_metadata: attemptProviderMetadata(
						siblingAttempts.get(item.id),
					),
				}),
			)
			.filter((receipt): receipt is string => receipt !== null),
	);
	const candidatesFor = async (paymentReference: string) => {
		const fitting = (
			await internalAdapter.findUnclaimedPaymentReceipts({
				provider: "DARAJA",
				payment_reference: paymentReference,
				amount: quantizeToAmountStep(intent.amount, step),
				recorded_from: intent.created_at - RECEIPT_WINDOW_BEFORE_SECONDS,
				recorded_to:
					(intent.completed_at ?? nowUnix()) + RECEIPT_WINDOW_AFTER_SECONDS,
			})
		).filter(
			(receipt) =>
				isClaimableReceipt(receipt) &&
				!siblingReceipts.has(receipt.provider_transaction_id) &&
				receiptPayerFitsIntentPhone(receipt, intentPhone),
		);
		if (fitting.length === 0 || !intentProviderTransactionId) return fitting;
		const ownReceipts = await ownStkCallbackReceipts(adapter, {
			id: intent.id,
			checkoutRequestId: intentProviderTransactionId,
		});
		return fitting.filter((receipt) =>
			ownReceipts.every((own) => own === receipt.provider_transaction_id),
		);
	};
	const current = await candidatesFor(stkAccountReference(intent));
	const candidates = current.length
		? current
		: await candidatesFor(
				(intent.invoice_id ?? intent.subscription_id ?? intent.id).slice(0, 12),
			);
	const [match] = candidates;
	if (!match || candidates.length > 1) return null;

	const receipt = await runWithTransaction(
		adapter,
		async () => {
			const claimed = await internalAdapter.claimPaymentReceipt(
				match.id,
				intent.id,
			);
			if (!claimed) return null;
			await internalAdapter.updatePaymentIntent(intent.id, {
				provider_metadata: {
					...stkProviderMetadataSchema.parse(intentProviderMetadata),
					provider_receipt_number: claimed.provider_transaction_id,
				},
			});
			await adoptReceiptAsTransactionReference(
				internalAdapter,
				intent.id,
				claimed.provider_transaction_id,
			);
			await announceLinkedPaymentReceipt(context, claimed, writer);
			return claimed.provider_transaction_id;
		},
		{ requireTransaction: true },
	);
	if (receipt) await wakeRefundsAwaitingReceipt(context, intent.id);
	return receipt;
};

export const findStkPromptReceipts = async (
	stores: { adapter: DBAdapter; internalAdapter: InternalAdapter },
	paid: Pick<PaymentIntentResponse, "id" | "invoice_id" | "subscription_id"> & {
		provider_metadata?: unknown;
	},
	prompt: {
		amount: number;
		payerPhone: string;
		sentFrom: Date;
		expiresAt: Date;
		step?: number;
	},
): Promise<PaymentReceiptRecord[]> => {
	const { adapter, internalAdapter } = stores;
	const paidAttempt =
		paid.provider_metadata === undefined
			? (await internalAdapter.findLatestPaymentAttempts([paid.id])).get(
					paid.id,
				)
			: undefined;
	const paidReceipt = stkReceiptNumber({
		provider_metadata:
			paid.provider_metadata ?? attemptProviderMetadata(paidAttempt),
	});
	const candidatesFor = async (paymentReference: string) => {
		const fitting = (
			await internalAdapter.findUnclaimedPaymentReceipts({
				provider: "DARAJA",
				payment_reference: paymentReference,
				amount: quantizeToAmountStep(prompt.amount, prompt.step ?? 100),
				recorded_from:
					Math.floor(prompt.sentFrom.getTime() / 1000) -
					RECEIPT_WINDOW_BEFORE_SECONDS,
				recorded_to: Math.ceil(prompt.expiresAt.getTime() / 1000),
			})
		).filter(
			(receipt) =>
				isClaimableReceipt(receipt) &&
				receipt.provider_transaction_id !== paidReceipt &&
				receiptPayerFitsIntentPhone(receipt, prompt.payerPhone),
		);
		const unowned: PaymentReceiptRecord[] = [];
		for (const receipt of fitting) {
			const receiptNumber = receipt.provider_transaction_id;
			if (
				(await internalAdapter.findPaymentIntentByProviderTransactionId(
					"DARAJA",
					receiptNumber,
				)) ||
				(await internalAdapter.findTransactionByProviderReference(
					receiptNumber,
				)) ||
				(
					await stkCallbackReports(adapter, [
						{
							field: "raw_payload",
							value: receiptNumber,
							operator: "contains",
						},
					])
				).some((reported) => reported.provider_receipt_number === receiptNumber)
			) {
				continue;
			}
			unowned.push(receipt);
		}
		return unowned;
	};
	const current = await candidatesFor(stkAccountReference(paid));
	return current.length
		? current
		: candidatesFor(
				(paid.invoice_id ?? paid.subscription_id ?? paid.id).slice(0, 12),
			);
};

export const resolveReversalTransactionId = async (
	context: LinkedReceiptContext & Pick<PaymentContext, "logger">,
	adapter: DBAdapter,
	intent: ReversibleIntent,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<string | null> => {
	const latestAttempt =
		intent.provider_metadata === undefined ||
		intent.provider_transaction_id === undefined
			? (
					await context.internalAdapter.findLatestPaymentAttempts([intent.id])
				).get(intent.id)
			: undefined;
	const providerMetadata =
		intent.provider_metadata !== undefined
			? intent.provider_metadata
			: attemptProviderMetadata(latestAttempt);
	const providerTransactionId =
		intent.provider_transaction_id !== undefined
			? intent.provider_transaction_id
			: attemptProviderTransactionId(latestAttempt);
	const receipt = stkReceiptNumber({ provider_metadata: providerMetadata });
	if (receipt) return receipt;
	const { checkout_request_id: checkoutRequestId } =
		stkProviderMetadataSchema.parse(providerMetadata);
	if (!providerTransactionId) return null;
	if (checkoutRequestId !== providerTransactionId) {
		return providerTransactionId;
	}
	return claimPulledReceipt(context, adapter, intent, writer);
};
