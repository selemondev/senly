import { InvoiceStatus } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import {
	markInvoiceUncollectibleInTransaction,
	runCanceledInvoicePaymentIntentEffects,
	type UncollectibleInvoice,
	type VoidInvoiceWriter,
} from "@/core/invoices/void-invoice";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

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
		const result = await markInvoiceUncollectibleInTransaction(
			internalAdapter,
			open.id,
			writer,
		);
		if (result) marked.push(result);
	}

	return marked;
};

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
						details: { previousStatus: marked.previousStatus },
					}),
				});
			},
		},
	);
	await runCanceledInvoicePaymentIntentEffects(
		context,
		marked.paymentIntents,
		"invoice_marked_uncollectible",
	);
};
