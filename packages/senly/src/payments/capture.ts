import type { CurrencyCode } from "@senly/shared";

import { readCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { stripPrefix } from "@/core/db/utils";
import { invoicePaymentTax } from "@/core/invoices/invoice-vat";
import { SETTLEABLE_INVOICE_STATUSES } from "@/core/invoices/settle-invoice";
import {
	captureTaxPortion,
	getVatBasis,
	paymentCapturedPosting,
	postLedgerGroup,
} from "@/core/ledger";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

import { ledgerNetwork } from "./ledger-network";
import { quantizeToShillingMinorUnits } from "./money-scale";
import { findPaymentTransactionId } from "./payment-transaction";

const resolveCaptureTaxPortion = async (
	paymentIntent: { id: string; amount: number; invoice_id?: string | null },
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	context: Pick<PaymentContext, "options" | "logger">,
): Promise<number> => {
	if (getVatBasis(context.options) !== "cash") {
		return 0;
	}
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
			return captureTaxPortion({
				gross: paymentIntent.amount,
				invoiceTotal: agentOrder.total_amount,
				invoiceTax: agentOrder.line_items.reduce(
					(sum, lineItem) => sum + lineItem.tax_amount,
					0,
				),
			});
		}
		const chargeSnapshot = checkoutSession
			? readCheckoutChargeSnapshot(
					await internalAdapter.findCheckoutSessionInternalMetadata(
						stripPrefix(checkoutSession.id),
					),
					paymentIntent.id,
				)
			: null;
		if (chargeSnapshot) {
			return captureTaxPortion({
				gross: paymentIntent.amount,
				invoiceTotal: chargeSnapshot.net_amount + chargeSnapshot.tax_amount,
				invoiceTax: chargeSnapshot.tax_amount,
			});
		}
		context.logger.warn(
			"Payment capture has no linked invoice; posting full gross to REVENUE — flag for review",
			{ payment: { paymentIntentId: paymentIntent.id } },
		);
		return 0;
	}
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
		return 0;
	}
	return invoicePaymentTax(
		adapter,
		invoice,
		paymentIntent.amount,
		paymentIntent.id,
	);
};

export const postPaymentCapture = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	context: Pick<PaymentContext, "options" | "logger">,
	paymentIntent: {
		id: string;
		amount: number;
		currency: CurrencyCode;
		provider: string;
		invoice_id?: string | null;
	},
) => {
	let applied: number | undefined;
	if (paymentIntent.invoice_id) {
		await internalAdapter.lockInvoiceWithOwners(paymentIntent.invoice_id);
		const invoice = await internalAdapter.findInvoiceById(
			paymentIntent.invoice_id,
		);
		if (invoice) {
			applied = SETTLEABLE_INVOICE_STATUSES.some(
				(status) => status === invoice.status,
			)
				? Math.min(paymentIntent.amount, invoice.amount_due)
				: 0;
		}
	}
	const tax = await resolveCaptureTaxPortion(
		{ ...paymentIntent, amount: applied ?? paymentIntent.amount },
		internalAdapter,
		adapter,
		context,
	);
	await postLedgerGroup(
		adapter,
		paymentCapturedPosting({
			amount: paymentIntent.amount,
			currency: paymentIntent.currency,
			network: ledgerNetwork(paymentIntent.provider),
			tax,
			applied,
			settlementExcess:
				quantizeToShillingMinorUnits(paymentIntent.amount) -
				paymentIntent.amount,
			sourceId: stripPrefix(paymentIntent.id),
			transactionId: await findPaymentTransactionId(
				internalAdapter,
				paymentIntent.id,
			),
		}),
	);
};

export const postRefundableCapture = (
	adapter: DBAdapter,
	capture: {
		paymentIntentId: string;
		amount: number;
		currency: CurrencyCode;
		provider: string;
		transactionId: string;
	},
) =>
	postLedgerGroup(
		adapter,
		paymentCapturedPosting({
			amount: capture.amount,
			currency: capture.currency,
			network: ledgerNetwork(capture.provider),
			applied: 0,
			settlementExcess:
				quantizeToShillingMinorUnits(capture.amount) - capture.amount,
			sourceId: stripPrefix(capture.paymentIntentId),
			transactionId: stripPrefix(capture.transactionId),
		}),
	);
