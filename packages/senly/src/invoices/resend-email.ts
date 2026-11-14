import { ApiError } from "@senly/errors";
import { InvoiceStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

export const requireResendableInvoice = (invoice: InvoiceResponse): void => {
	if (invoice.status === InvoiceStatus.OPEN) return;
	if (invoice.status === InvoiceStatus.DRAFT) {
		throw new ApiError(
			`Invoice '${invoice.id}' is a draft; finalize it before sending it`,
			"INVOICE_NOT_FINALIZED",
			409,
			{ status: invoice.status },
		);
	}
	if (invoice.status === InvoiceStatus.PAID) {
		throw new ApiError(
			`Invoice '${invoice.id}' is already paid`,
			"INVOICE_ALREADY_PAID",
			409,
			{ status: invoice.status },
		);
	}
	throw new ApiError(
		`Invoice '${invoice.id}' is ${invoice.status}; only OPEN invoices can be sent`,
		"INVOICE_NOT_OPEN",
		409,
		{ status: invoice.status },
	);
};

export const enqueueInvoiceResendEmail = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	invoice: InvoiceResponse,
): Promise<void> => {
	if (!queues.email) {
		throw new ApiError(
			"No email adapter is configured, so Senly cannot send the invoice email",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	if (!customer) {
		throw new ApiError(
			`Customer '${invoice.customer_id}' not found`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}
	const paymentToken = context.baseURL
		? await internalAdapter.ensureInvoicePaymentToken(stripPrefix(invoice.id))
		: null;
	if (!context.baseURL || !paymentToken) {
		throw new ApiError(
			"The invoice email needs a payment link; configure baseURL (SENLY_URL)",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}

	await enqueueEmail(queues, {
		type: "invoice.finalized",
		to: customer.email,
		customer_id: invoice.customer_id,
		data: {
			invoice_id: invoice.id,
			invoice_number: finalizedInvoiceNumber(invoice),
			amount_due: invoice.amount_due,
			payment_link: buildInvoicePaymentUrl(context.baseURL, paymentToken),
			...(invoice.due_date ? { due_date: invoice.due_date } : {}),
		},
	});
};
