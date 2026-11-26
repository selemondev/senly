import { InvoiceStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { paymentLines } from "@/core/payments/payment-line";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { EmailJobData } from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export type PaidEmailContext = Pick<
	PaymentContext,
	"baseURL" | "networkDirectory" | "internalQueues"
> & {
	internalAdapter: Pick<
		InternalAdapter,
		| "findInvoiceById"
		| "findCustomerById"
		| "ensureInvoicePaymentToken"
		| "findPaymentIntentsByInvoice"
		| "findLatestPaymentAttempts"
	>;
};

export const enqueueInvoicePaidEmail = async (
	context: PaidEmailContext,
	invoiceId: string,
): Promise<void> => {
	const queues = context.internalQueues;
	if (!queues?.email) return;
	const invoice = await context.internalAdapter.findInvoiceById(invoiceId);
	if (!invoice || invoice.status !== InvoiceStatus.PAID || !invoice.number) {
		return;
	}
	const customer = await context.internalAdapter.findCustomerById(
		invoice.customer_id,
	);
	if (!customer?.email) return;
	const token = context.baseURL
		? await context.internalAdapter.ensureInvoicePaymentToken(
				stripPrefix(invoice.id),
			)
		: null;
	const lines = (await paymentLines(context, invoice)).map((line) => line.text);
	const data: Extract<EmailJobData, { type: "invoice.paid" }>["data"] = {
		invoice_id: invoice.id,
		invoice_number: invoice.number,
		amount_paid: invoice.amount_paid,
		currency: invoice.currency,
		receipt_link:
			token && context.baseURL
				? `${buildInvoicePaymentUrl(context.baseURL, token)}/receipt.pdf`
				: null,
		payment_lines: lines,
	};
	await enqueueEmail(
		queues,
		{
			type: "invoice.paid",
			to: customer.email,
			customer_id: invoice.customer_id,
			data,
		},
		{ jobId: `email-invoice.paid-${invoice.id}` },
	);
};
