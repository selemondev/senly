import { stripPrefix } from "@/core/db/utils";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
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
	if (context.options.invoices?.creditNoteEmail === false) return;
	const queues = context.internalQueues;
	if (!queues?.email || invoice.number === null) return;
	const customer = await context.internalAdapter.findCustomerById(
		creditNote.customer_id,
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
			type: "credit_note.issued",
			to: customer.email,
			customer_id: creditNote.customer_id,
			data: {
				credit_note_id: creditNote.id,
				credit_note_number: creditNote.number,
				invoice_number: invoice.number,
				amount: creditNote.amount,
				reason: creditNote.reason,
				pdf_link:
					token && context.baseURL
						? buildCreditNotePdfUrl(context.baseURL, token, creditNote.id)
						: null,
			},
		},
		{ jobId: `email-credit_note.issued-${creditNote.id}` },
	);
};
