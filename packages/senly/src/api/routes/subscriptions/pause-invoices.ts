import { AuditAction, EventsEnum, InvoiceStatus } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { stripPrefix } from "@/core/db/utils";
import type { VoidInvoiceWriter } from "@/core/invoices/void-invoice";
import type { EventResponse, InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

export interface UncollectibleInvoice {
	invoice: InvoiceResponse;
	event: EventResponse;
}

/**
 * Marks every OPEN invoice of a pausing subscription uncollectible with the
 * event and audit rows the mark-uncollectible route writes. Call it inside the
 * pause transaction.
 */
export const markSubscriptionInvoicesUncollectibleInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	writer: VoidInvoiceWriter,
): Promise<UncollectibleInvoice[]> => {
	const marked: UncollectibleInvoice[] = [];
	const pending =
		await internalAdapter.findPendingSubscriptionInvoices(subscriptionId);

	for (const open of pending) {
		if (open.status !== InvoiceStatus.OPEN) continue;
		// A concurrent settle moved the invoice; nothing is left to mark.
		const invoice = await internalAdapter.markUncollectible(open.id);
		if (!invoice) continue;

		const event = await internalAdapter.createEvent({
			type: EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
			data: { invoice },
			object_type: "invoice",
			object_id: stripPrefix(invoice.id),
			api_version: writer.apiVersion,
			request_id: writer.requestId ?? undefined,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
				invoice.id,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			object_type: "invoice",
			object_id: stripPrefix(invoice.id),
			changes: {
				before: { status: open.status },
				after: {
					status: invoice.status,
					marked_uncollectible_at: invoice.marked_uncollectible_at,
				},
			},
			api_version: writer.apiVersion,
			...writer.audit,
		});
		marked.push({ invoice, event });
	}

	return marked;
};

/** After commit: webhooks and the runtime event for each invoice marked uncollectible. */
export const runUncollectibleInvoiceEffects = async (
	context: PaymentContext & { requestId?: string },
	marked: UncollectibleInvoice,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event: marked.event,
			scope: "invoice.mark_uncollectible",
			task: async () => {
				emitEvent(context, {
					type: "invoice.marked_uncollectible",
					data: buildEventData({
						domain: "invoice",
						action: "marked_uncollectible",
						resource: marked.invoice,
						apiEvent: getApiEventMeta(marked.event),
						details: { previousStatus: InvoiceStatus.OPEN },
					}),
				});
			},
		},
	);
};
