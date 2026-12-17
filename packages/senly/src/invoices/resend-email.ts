import { ApiError } from "@senly/errors";
import { EventsEnum, InvoiceStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { stripPrefix } from "@/core/db/utils";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { buildInvoiceEmailPaymentUrl } from "@/core/utils/checkout-links";

const PAYMENT_LINK_REQUIRED =
	"The invoice email needs a payment link; configure baseURL (SENLY_URL)";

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

export const requireInvoiceEmailDelivery = (
	context: PaymentContext,
	queues: InternalQueues,
): string => {
	if (!queues.email) {
		throw new ApiError(
			"No email adapter is configured, so Senly cannot send the invoice email",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}
	if (!context.baseURL) {
		throw new ApiError(PAYMENT_LINK_REQUIRED, "SERVICE_UNAVAILABLE", 503);
	}
	return context.baseURL;
};

export const createInvoiceSentEvent = (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	writer: { apiVersion: string; requestId?: string | null },
) =>
	internalAdapter.createEvent({
		type: EventsEnum.INVOICE_SENT,
		data: { invoice },
		object_type: "invoice",
		object_id: invoice.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_SENT,
			invoice.id,
		),
	});

export const enqueueInvoiceResendEmail = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	invoice: InvoiceResponse,
	jobId: string,
): Promise<void> => {
	const baseURL = requireInvoiceEmailDelivery(context, queues);
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	if (!customer) {
		throw new ApiError(
			`Customer '${invoice.customer_id}' not found`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}
	const paymentToken = await internalAdapter.ensureInvoicePaymentToken(
		stripPrefix(invoice.id),
	);
	if (!paymentToken) {
		throw new ApiError(PAYMENT_LINK_REQUIRED, "SERVICE_UNAVAILABLE", 503);
	}

	try {
		await enqueueEmail(
			queues,
			{
				type: "invoice.finalized",
				to: customer.email,
				customer_id: invoice.customer_id,
				data: {
					invoice_id: invoice.id,
					invoice_number: finalizedInvoiceNumber(invoice),
					amount_due: invoice.amount_due,
					payment_link: buildInvoiceEmailPaymentUrl(
						baseURL,
						paymentToken,
						invoice.subscription_id,
					),
					due_date: invoice.due_date ?? undefined,
				},
			},
			{ jobId },
		);
	} catch (cause) {
		const refusal = new ApiError(
			"Senly could not queue the invoice email; retry with the same Idempotency-Key",
			"SERVICE_UNAVAILABLE",
			503,
		);
		refusal.cause = cause;
		throw refusal;
	}
};
