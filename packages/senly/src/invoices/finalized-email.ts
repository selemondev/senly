import { InvoiceStatus, SubscriptionStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export const enqueueInvoiceFinalizedEmail = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	invoice: InvoiceResponse,
) => {
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	if (!customer) {
		throw new Error(`Customer ${invoice.customer_id} not found`);
	}

	const sendInvoice = invoice.collection_method === "SEND_INVOICE";
	const withheldCharge =
		!sendInvoice &&
		invoice.status === InvoiceStatus.OPEN &&
		invoice.subscription_id !== null &&
		(await internalAdapter.findSubscriptionById(invoice.subscription_id))
			?.status === SubscriptionStatus.UNPAID;
	const paymentToken = sendInvoice
		? await internalAdapter.findInvoicePaymentToken(invoice.id)
		: withheldCharge && context.baseURL
			? await internalAdapter.ensureInvoicePaymentToken(stripPrefix(invoice.id))
			: null;
	const paymentLink =
		paymentToken && context.baseURL
			? buildInvoicePaymentUrl(context.baseURL, paymentToken)
			: undefined;

	if (invoice.collection_method === "SEND_INVOICE" && !paymentLink) {
		context.logger.warn(
			"Finalized a SEND_INVOICE invoice without a payment link; customers cannot pay it over email. Ensure baseURL (SENLY_URL) is configured.",
			{
				invoice: { invoiceId: invoice.id },
				details: {
					hasBaseUrl: Boolean(context.baseURL),
					hasPaymentToken: Boolean(paymentToken),
				},
			},
		);
	}

	const emailData: Extract<
		Parameters<typeof enqueueEmail>[1],
		{ type: "invoice.finalized" }
	>["data"] = {
		invoice_id: invoice.id,
		invoice_number: finalizedInvoiceNumber(invoice),
		amount_due: invoice.amount_due,
	};
	if (paymentLink) {
		emailData.payment_link = paymentLink;
	}
	if (invoice.due_date) {
		emailData.due_date = invoice.due_date;
	}

	await enqueueEmail(queues, {
		type: "invoice.finalized",
		to: customer.email,
		customer_id: invoice.customer_id,
		data: emailData,
	});
};
