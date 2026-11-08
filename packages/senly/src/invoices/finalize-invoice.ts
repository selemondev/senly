import {
	AuditAction,
	CollectionMethod,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import {
	type InvoiceFinalizationBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { enqueueInvoiceFinalizedEmail } from "@/core/invoices/finalized-email";
import type { VoidInvoiceWriter } from "@/core/invoices/void-invoice";
import { enqueueInvoiceAutoCharge } from "@/core/queue/queues/jobs";
import type { EventResponse, InvoiceResponse } from "@/core/schemas";
import {
	restoreSubscriptionAfterPayment,
	runSubscriptionRestoredEffects,
	type SubscriptionStatusChange,
} from "@/core/subscriptions/dunning";
import { SUBSCRIPTION_PRORATION_PURPOSE_KEY } from "@/core/subscriptions/proration";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

export interface FinalizedInvoice {
	invoice: InvoiceResponse;
	event: EventResponse;
	paidEvent: EventResponse | null;
	balanceEvents: EventResponse[];
	restored: SubscriptionStatusChange | null;
	autoCharge: boolean;
}

const prorationPurposeOf = (invoice: InvoiceResponse): string | null => {
	const purpose = invoice.metadata?.[SUBSCRIPTION_PRORATION_PURPOSE_KEY];
	return typeof purpose === "string" ? purpose : null;
};

export const finalizeSubscriptionDraftsInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	prorationPurpose: string | null,
	writer: VoidInvoiceWriter,
	options: { applyBalance?: boolean } = {},
): Promise<FinalizedInvoice[]> => {
	const pending = await internalAdapter.findPendingSubscriptionInvoices(
		stripPrefix(subscriptionId),
	);
	const drafts = pending
		.filter(
			(draft) =>
				draft.status === InvoiceStatus.DRAFT &&
				draft.auto_advance &&
				prorationPurposeOf(draft) === prorationPurpose,
		)
		.map((draft) => stripPrefix(draft.id))
		.sort();
	const [firstDraft] = drafts;
	if (firstDraft) await internalAdapter.lockInvoiceWithOwners(firstDraft);
	for (const draftId of drafts) {
		await internalAdapter.lockInvoice(draftId);
	}
	const finalized: FinalizedInvoice[] = [];
	for (const draftId of drafts) {
		const balance: InvoiceFinalizationBalance = {
			apiVersion: writer.apiVersion,
			requestId: writer.requestId,
			events: [],
			skip: options.applyBalance === false,
		};
		const invoice = await internalAdapter.finalizeInvoice(draftId, undefined, {
			balance,
		});
		if (!invoice) continue;
		const event = await internalAdapter.createEvent({
			type: EventsEnum.INVOICE_FINALIZED,
			data: { invoice },
			object_type: "invoice",
			object_id: stripPrefix(invoice.id),
			api_version: writer.apiVersion,
			request_id: writer.requestId ?? undefined,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.INVOICE_FINALIZED,
				invoice.id,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			object_type: "invoice",
			object_id: stripPrefix(invoice.id),
			changes: {
				before: { status: InvoiceStatus.DRAFT },
				after: { status: invoice.status, finalized_at: invoice.finalized_at },
			},
			api_version: writer.apiVersion,
			...writer.audit,
		});
		const paidEvent =
			invoice.status === InvoiceStatus.PAID
				? await internalAdapter.createEvent({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice },
						object_type: "invoice",
						object_id: stripPrefix(invoice.id),
						api_version: writer.apiVersion,
						request_id: writer.requestId ?? undefined,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_PAID,
							invoice.id,
						),
					})
				: null;
		const autoCharge =
			invoice.status === InvoiceStatus.OPEN &&
			invoice.auto_advance &&
			invoice.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY &&
			(await internalAdapter.findPaymentIntentsByInvoice(invoice.id)).every(
				(intent) => intent.status === PaymentIntentStatus.CANCELED,
			);
		const restored =
			balance.events.length > 0
				? await restoreSubscriptionAfterPayment(internalAdapter, invoice, {
						apiVersion: writer.apiVersion,
						requestId: writer.requestId ?? "",
					})
				: null;
		finalized.push({
			invoice,
			event,
			paidEvent,
			balanceEvents: balance.events,
			restored,
			autoCharge,
		});
	}
	return finalized;
};

export const runFinalizedInvoiceEffects = async (
	context: PaymentContext & { requestId?: string },
	finalized: readonly FinalizedInvoice[],
) => {
	for (const {
		invoice,
		event,
		paidEvent,
		balanceEvents,
		restored,
		autoCharge,
	} of finalized) {
		await runCustomerBalanceEffects(context, { events: balanceEvents });
		await runSubscriptionRestoredEffects(context, restored);
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "invoice.finalized.subscription",
				task: async () => {
					emitEvent(context, {
						type: "invoice.finalized",
						data: buildEventData({
							domain: "invoice",
							action: "finalized",
							resource: invoice,
							apiEvent: getApiEventMeta(event),
						}),
					});
					const queues = context.internalQueues;
					if (!queues) return;
					if (autoCharge) {
						await enqueueInvoiceAutoCharge(queues, { invoice_id: invoice.id });
					}
					await enqueueInvoiceFinalizedEmail(
						context,
						context.internalAdapter,
						queues,
						invoice,
					);
				},
			},
		);
		if (paidEvent) {
			await runPostCommitEffects(
				{ context },
				{ event: paidEvent, scope: "invoice.finalized.subscription.paid" },
			);
		}
	}
};
