import { stripPrefix } from "@/core/db/utils";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import type { PaymentContext } from "@/core/types/context";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export const buildCreditNotePdfUrl = (
	baseUrl: string,
	token: string,
	creditNoteId: string,
): string =>
	`${buildInvoicePaymentUrl(baseUrl, token)}/credit_notes/${creditNoteId}/pdf`;

export const enqueueCreditNoteEmail = async (
	context: PaymentContext,
	creditNote: CreditNoteResponse,
	invoice: InvoiceResponse,
): Promise<void> => {
	const queues = context.internalQueues;
	const emailEnabled =
		queues?.email && context.options.invoices?.creditNoteEmail !== false;
	const sms = billingSmsEnabled(context, "creditNoteIssued");
	if (!queues || (!emailEnabled && !sms) || invoice.number === null) return;
	const customer = await context.internalAdapter.findCustomerById(
		creditNote.customer_id,
	);
	if (!customer) return;
	const email = emailEnabled && customer.email;
	if (!email && !(sms && customer.phone_number)) return;
	const token = context.baseURL
		? await context.internalAdapter.ensureInvoicePaymentToken(
				stripPrefix(invoice.id),
			)
		: null;
	const notice = {
		type: "credit_note.issued" as const,
		customer_id: creditNote.customer_id,
		data: {
			credit_note_id: creditNote.id,
			credit_note_number: creditNote.number,
			invoice_number: invoice.number,
			amount: creditNote.amount,
			currency: creditNote.currency,
			reason: creditNote.reason,
			pdf_link:
				token && context.baseURL
					? buildCreditNotePdfUrl(context.baseURL, token, creditNote.id)
					: null,
		},
	};
	const key = `credit_note.issued-${creditNote.id}`;
	await Promise.all([
		email &&
			enqueueEmail(queues, { ...notice, to: email }, { jobId: `email-${key}` }),
		sms && enqueueBillingSms(context, notice, key, customer),
	]);
};
