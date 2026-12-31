import { InvoiceStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { emailPaymentLines } from "@/core/payments/payment-line";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { EmailJobData } from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export type PaidEmailContext = Pick<
	PaymentContext,
	"baseURL" | "networkDirectory" | "internalQueues"
> & {
	options?: Pick<PaymentContext["options"], "smsWriters">;
	logger?: PaymentContext["logger"];
	secret?: string;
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
	const sms = billingSmsEnabled(context, "invoicePaid");
	if (!queues || (!queues.email && !sms)) return;
	const invoice = await context.internalAdapter.findInvoiceById(invoiceId);
	if (!invoice || invoice.status !== InvoiceStatus.PAID || !invoice.number) {
		return;
	}
	const customer = await context.internalAdapter.findCustomerById(
		invoice.customer_id,
	);
	if (!customer) return;
	const email = queues.email && customer.email;
	if (!email && !(sms && customer.phone_number)) return;
	const token = context.baseURL
		? await context.internalAdapter.ensureInvoicePaymentToken(
				stripPrefix(invoice.id),
			)
		: null;
	const lines = await emailPaymentLines(context, invoice);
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
	const notice = {
		type: "invoice.paid" as const,
		customer_id: invoice.customer_id,
		data,
	};
	const key = `invoice.paid-${invoice.id}`;
	await Promise.all([
		email &&
			enqueueEmail(queues, { ...notice, to: email }, { jobId: `email-${key}` }),
		sms && enqueueBillingSms(context, notice, key, customer),
	]);
};
