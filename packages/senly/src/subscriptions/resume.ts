import {
	enqueueInvoiceAutoCharge,
	enqueueInvoiceFinalize,
} from "@/core/queue/queues/jobs";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

/**
 * Re-queues the collection a pause held back, from one read of the invoices:
 * due drafts are finalized (finalize queues their charge) and invoices already
 * OPEN are charged. A collection job that ran while paused completed without
 * work and keeps its id for the queue's retention window, so these jobs take
 * ids scoped to `resumeKey`.
 */
export const requeueHeldCollection = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	subscriptionId: string,
	resumeKey: string,
) => {
	const held = await internalAdapter.findHeldSubscriptionCollection(
		subscriptionId,
		new Date(),
	);

	for (const invoice of held.due_drafts) {
		await enqueueInvoiceFinalize(
			queues,
			{ invoice_id: invoice.id },
			{ jobId: `inv-fin-${invoice.id}-${resumeKey}` },
		);
	}
	for (const invoice of held.open_charges) {
		await enqueueInvoiceAutoCharge(
			queues,
			{
				invoice_id: invoice.id,
				payment_intent_id: invoice.payment_intent_id ?? undefined,
			},
			{ jobId: `inv-ac-${invoice.id}-${resumeKey}` },
		);
	}
};
