import type { Currency } from "@senly/shared";
import * as z from "zod";

import { readCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	accrualRecoveryTaxPortion,
	invoicePaymentTax,
} from "@/core/invoices/invoice-vat";
import { SETTLEABLE_INVOICE_STATUSES } from "@/core/invoices/settle-invoice";
import {
	captureTaxPortion,
	getVatBasis,
	parseVatBasis,
	paymentCapturedPosting,
	postLedgerGroup,
	type VatBasis,
} from "@/core/ledger";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { Metadata } from "@/core/utils/metadata";

import {
	providerOfIntent,
	requireIntentProvider,
} from "./attempts/intent-provider-state";
import { ledgerNetwork } from "./ledger-network";
import { providerAmountStep, quantizeToAmountStep } from "./money-scale";
import { findPaymentTransactionId } from "./payment-transaction";

const intentCheckoutSessionSchema = z.object({
	checkout_session_id: z.string().transform(stripPrefix).pipe(z.uuid()),
});

const resolveCaptureTax = async (
	paymentIntent: {
		id: string;
		amount: number;
		invoice_id?: string | null;
		metadata?: Metadata | null;
	},
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	context: Pick<PaymentContext, "options" | "logger"> &
		Partial<Pick<PaymentContext, "paymentRegistry" | "vatBasis">>,
	invoiceVatBasis: VatBasis | null = null,
): Promise<{ tax: number; hasRelief: boolean }> => {
	if (!paymentIntent.invoice_id) {
		const checkoutSession =
			await internalAdapter.findCheckoutSessionByPaymentIntentId(
				paymentIntent.id,
			);
		const agentOrder = checkoutSession
			? await internalAdapter.findAgentOrderByCheckoutSessionId(
					stripPrefix(checkoutSession.id),
				)
			: null;
		if (
			agentOrder &&
			stripPrefix(agentOrder.payment_intent_id ?? "") ===
				stripPrefix(paymentIntent.id)
		) {
			return {
				tax: captureTaxPortion({
					gross: paymentIntent.amount,
					invoiceTotal: agentOrder.total_amount,
					invoiceTax: agentOrder.line_items.reduce(
						(sum, lineItem) => sum + lineItem.tax_amount,
						0,
					),
				}),
				hasRelief: false,
			};
		}
		const checkoutSessionId = checkoutSession
			? stripPrefix(checkoutSession.id)
			: intentCheckoutSessionSchema.safeParse(paymentIntent.metadata).data
					?.checkout_session_id;
		const chargeSnapshot = checkoutSessionId
			? readCheckoutChargeSnapshot(
					await internalAdapter.findCheckoutSessionInternalMetadata(
						checkoutSessionId,
					),
					paymentIntent.id,
				)
			: null;
		if (chargeSnapshot) {
			return {
				tax: captureTaxPortion({
					gross: paymentIntent.amount,
					invoiceTotal: chargeSnapshot.net_amount + chargeSnapshot.tax_amount,
					invoiceTax: chargeSnapshot.tax_amount,
				}),
				hasRelief: false,
			};
		}
		context.logger.warn(
			"Payment capture has no linked invoice; posting full gross to REVENUE — flag for review",
			{ payment: { paymentIntentId: paymentIntent.id } },
		);
		return { tax: 0, hasRelief: false };
	}
	const basis =
		invoiceVatBasis ?? context.vatBasis ?? getVatBasis(context.options);
	const invoice = await internalAdapter.findInvoiceById(
		paymentIntent.invoice_id,
	);
	if (!invoice) {
		context.logger.warn(
			"Payment capture references a missing invoice; posting full gross to REVENUE — flag for review",
			{
				payment: { paymentIntentId: paymentIntent.id },
				invoice: { invoiceId: paymentIntent.invoice_id },
			},
		);
		return { tax: 0, hasRelief: false };
	}
	if (basis === "accrual") {
		return accrualRecoveryTaxPortion(
			adapter,
			invoice,
			paymentIntent.amount,
			paymentIntent.id,
		);
	}
	return {
		tax: await invoicePaymentTax(
			adapter,
			invoice,
			paymentIntent.amount,
			paymentIntent.id,
		),
		hasRelief: false,
	};
};

const latestOccurredAt = (
	dates: readonly (Date | null | undefined)[],
): Date | null => {
	let latest: Date | null = null;
	for (const date of dates) {
		if (!date) continue;
		if (latest === null || date.getTime() > latest.getTime()) {
			latest = date;
		}
	}
	return latest;
};

const resolveCaptureEffectiveAt = async (
	adapter: DBAdapter,
	paymentIntentId: string,
): Promise<Date | null> => {
	const rawIntentId = stripPrefix(paymentIntentId);
	const ops = getAdapterOperations(adapter);
	const [directReceipts, attempts] = await Promise.all([
		ops.findAll("payment_receipts", [
			{ field: "payment_intent_id", value: rawIntentId },
			{ field: "status", value: "SETTLED" },
		]),
		ops.findAll("payment_attempts", [
			{ field: "payment_intent_id", value: rawIntentId },
		]),
	]);
	const seen = new Set(directReceipts.map((receipt) => receipt.id));
	const attemptReceiptIds = [
		...new Set(
			attempts.flatMap((attempt) =>
				attempt.receipt_id && !seen.has(attempt.receipt_id)
					? [attempt.receipt_id]
					: [],
			),
		),
	];
	const attemptReceipts =
		attemptReceiptIds.length > 0
			? await ops.findAll("payment_receipts", [
					{ field: "id", value: attemptReceiptIds, operator: "in" },
					{ field: "status", value: "SETTLED" },
				])
			: [];
	return latestOccurredAt(
		[...directReceipts, ...attemptReceipts].map(
			(receipt) => receipt.occurred_at,
		),
	);
};

const captureExcess = (
	registry: PaymentContext["paymentRegistry"] | undefined,
	provider: string,
	{ amount, currency }: { amount: number; currency: Currency },
) => {
	if (
		registry?.configured?.sources.some(
			(source) => source.registration === provider,
		)
	)
		return 0;
	const step = providerAmountStep(registry?.router(), provider, currency);
	return quantizeToAmountStep(amount, step) - amount;
};

export const postPaymentCapture = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	context: Pick<PaymentContext, "options" | "logger"> &
		Partial<Pick<PaymentContext, "paymentRegistry" | "vatBasis">>,
	paymentIntent: {
		id: string;
		amount: number;
		currency: Currency;
		provider?: string;
		invoice_id?: string | null;
		metadata?: Metadata | null;
		effective_at?: Date | null;
	},
	createdAt?: Date,
) => {
	const provider = requireIntentProvider(
		paymentIntent.provider ??
			(await providerOfIntent(internalAdapter, paymentIntent.id)),
	);
	let applied: number | undefined;
	let invoiceVatBasis: VatBasis | null = null;
	if (paymentIntent.invoice_id) {
		await internalAdapter.lockInvoiceWithOwners(paymentIntent.invoice_id);
		const [invoice, storedInvoice] = await Promise.all([
			internalAdapter.findInvoiceById(paymentIntent.invoice_id),
			getAdapterOperations(adapter).findOne("invoices", [
				{ field: "id", value: stripPrefix(paymentIntent.invoice_id) },
			]),
		]);
		invoiceVatBasis = parseVatBasis(storedInvoice?.vat_basis);
		if (invoice) {
			applied = SETTLEABLE_INVOICE_STATUSES.some(
				(status) => status === invoice.status,
			)
				? Math.min(paymentIntent.amount, invoice.amount_due)
				: 0;
		}
	}
	const { tax, hasRelief } = await resolveCaptureTax(
		{ ...paymentIntent, amount: applied ?? paymentIntent.amount },
		internalAdapter,
		adapter,
		context,
		invoiceVatBasis,
	);
	const effectiveAt =
		paymentIntent.effective_at !== undefined
			? paymentIntent.effective_at
			: await resolveCaptureEffectiveAt(adapter, paymentIntent.id);
	const settlementExcess = captureExcess(
		context.paymentRegistry,
		provider,
		paymentIntent,
	);
	const x402Payment = paymentIntent.invoice_id
		? null
		: await internalAdapter.lockX402PaymentByIntent(paymentIntent.id);
	const undelivered =
		x402Payment !== null && x402Payment.status !== "DELIVERED";
	if (x402Payment !== null && undelivered) {
		await internalAdapter.moveX402Payment(x402Payment.id, {
			type: "SETTLED_UNDELIVERED",
		});
	}
	const posting = paymentCapturedPosting({
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		network: ledgerNetwork(provider),
		tax,
		applied,
		vatInvoice:
			invoiceVatBasis !== null
				? { vatBasis: invoiceVatBasis, hasRelief }
				: null,
		settlementExcess,
		sourceId: stripPrefix(paymentIntent.id),
		transactionId: await findPaymentTransactionId(
			internalAdapter,
			paymentIntent.id,
		),
		effectiveAt,
		undelivered,
	});
	if (createdAt) {
		posting.createdAt = createdAt;
	}
	await postLedgerGroup(adapter, posting);
	return { clearingAmount: paymentIntent.amount + settlementExcess };
};

export const postRefundableCapture = async (
	adapter: DBAdapter,
	capture: {
		paymentIntentId: string;
		amount: number;
		currency: Currency;
		provider: string;
		transactionId: string;
		effectiveAt?: Date | null;
		paymentRegistry?: PaymentContext["paymentRegistry"];
	},
) => {
	const effectiveAt =
		capture.effectiveAt !== undefined
			? capture.effectiveAt
			: await resolveCaptureEffectiveAt(adapter, capture.paymentIntentId);
	return postLedgerGroup(
		adapter,
		paymentCapturedPosting({
			amount: capture.amount,
			currency: capture.currency,
			network: ledgerNetwork(capture.provider),
			applied: 0,
			settlementExcess: captureExcess(
				capture.paymentRegistry,
				capture.provider,
				capture,
			),
			sourceId: stripPrefix(capture.paymentIntentId),
			transactionId: stripPrefix(capture.transactionId),
			effectiveAt,
		}),
	);
};
