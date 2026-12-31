import { InvoiceStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { InvoiceResponse } from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { buildInvoiceEmailPaymentUrl } from "@/core/utils/checkout-links";

export const enqueueInvoiceFinalizedEmail = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	invoice: InvoiceResponse,
	channels: "configured" | "sms" = "configured",
) => {
	const sms = billingSmsEnabled(context, "invoiceFinalized");
	const sendEmail = channels === "configured" && queues.email;
	if (!sendEmail && !sms) return;
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	if (!customer) {
		if (!sendEmail) return;
		throw new Error(`Customer ${invoice.customer_id} not found`);
	}
	const email = sendEmail && customer.email;
	if (!email && !(sms && customer.phone_number)) return;

	const sendInvoice = invoice.collection_method === "SEND_INVOICE";
	const payable =
		invoice.status === InvoiceStatus.OPEN && invoice.amount_due > 0;
	const paymentToken =
		payable && context.baseURL
			? await internalAdapter.ensureInvoicePaymentToken(stripPrefix(invoice.id))
			: sendInvoice
				? await internalAdapter.findInvoicePaymentToken(invoice.id)
				: null;
	const paymentLink =
		paymentToken && context.baseURL
			? buildInvoiceEmailPaymentUrl(
					context.baseURL,
					paymentToken,
					invoice.subscription_id,
				)
			: undefined;

	if (email && payable && !paymentLink) {
		context.logger.warn(
			"Finalized an open invoice without a payment link; customers cannot pay it over email. Ensure baseURL (SENLY_URL) is configured.",
			{
				invoice: { invoiceId: invoice.id },
				details: {
					hasBaseUrl: Boolean(context.baseURL),
					hasPaymentToken: Boolean(paymentToken),
				},
			},
		);
	}

	const data: Extract<
		Parameters<typeof enqueueEmail>[1],
		{ type: "invoice.finalized" }
	>["data"] = {
		invoice_id: invoice.id,
		invoice_number: finalizedInvoiceNumber(invoice),
		amount_due: invoice.amount_due,
		currency: invoice.currency,
	};
	if (paymentLink) {
		data.payment_link = paymentLink;
	}
	if (invoice.due_date) {
		data.due_date = invoice.due_date;
	}

	const notice = {
		type: "invoice.finalized" as const,
		customer_id: invoice.customer_id,
		data,
	};
	const key = `invoice-finalized-${stripPrefix(invoice.id)}`;
	await Promise.all([
		email &&
			enqueueEmail(queues, { ...notice, to: email }, { jobId: `email-${key}` }),
		sms && enqueueBillingSms(context, notice, key, customer),
	]);
};
