import { realClock } from "@/core/context/clock";
import {
	canRecoverFirstCharge,
	COLLECTION_HOOK,
} from "@/core/invoices/collection-recovery";
import { enqueueInvoiceAutoCharge } from "@/core/queue/queues/jobs";
import type {
	InternalAdapter,
	PaymentContext,
	PluginHookDeliveryRecord,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

import { sweepDueRows } from "./shared";

const LEASE_MS = 120_000;

export const recoverInvoiceCharge = async (
	store: InternalAdapter,
	queues: InternalQueues,
	delivery: PluginHookDeliveryRecord,
	staleBefore: Date,
) => {
	if (
		delivery.hook !== COLLECTION_HOOK ||
		(delivery.claimed_at && delivery.claimed_at >= staleBefore)
	)
		return;
	if (!(await store.claimPluginHookDelivery(delivery))) return;
	const event = await store.findEventById(delivery.event_id);
	if (!event?.object_id) throw new Error("Missing invoice finalization event");
	const invoice = await store.findInvoiceById(event.object_id);
	if (!invoice) throw new Error("Missing finalized invoice");
	if (await canRecoverFirstCharge(store, invoice, delivery.event_id)) {
		await enqueueInvoiceAutoCharge(queues, {
			invoice_id: invoice.id,
			recovery_event_id: delivery.event_id,
		});
	}
	await store.completePluginHookDelivery(delivery.id);
};

export const recoverInvoiceCharges = async (
	context: PaymentContext,
	store: InternalAdapter,
	queues: InternalQueues,
) => {
	const staleBefore = new Date(realClock.now().getTime() - LEASE_MS);
	return sweepDueRows(
		context,
		"first_charge",
		100,
		(page) =>
			store.listPendingPluginHookDeliveries({
				...page,
				collectionBefore: staleBefore,
			}),
		async (delivery) => {
			try {
				await recoverInvoiceCharge(store, queues, delivery, staleBefore);
			} catch (error) {
				context.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						details: {
							operation: "first_charge_recovery",
							eventId: delivery.event_id,
						},
					},
				);
			}
		},
	);
};
