import { InvoiceStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export const enqueueInvoicePaidEmail = async <Options extends SenlyOptions>(
	context: PaymentContext<Options>,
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
	await enqueueEmail(
		queues,
		{
			type: "invoice.paid",
			to: customer.email,
			customer_id: invoice.customer_id,
			data: {
				invoice_id: invoice.id,
				invoice_number: invoice.number,
				amount_paid: invoice.amount_paid,
				receipt_link:
					token && context.baseURL
						? `${buildInvoicePaymentUrl(context.baseURL, token)}/receipt.pdf`
						: null,
			},
		},
		{ jobId: `email-invoice.paid-${invoice.id}` },
	);
};
