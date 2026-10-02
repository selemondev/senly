import { AuditAction, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { stripPrefix } from "@/core/db/utils";
import type { VoidInvoiceWriter } from "@/core/invoices/void-invoice";
import {
	enqueueInvoiceAutoCharge,
	enqueueInvoiceFinalize,
	scheduleSubscriptionRenewal,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	InvoiceResponse,
	SubscriptionResponse,
	SubscriptionResumeRequest,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export interface ResumedSubscription {
	subscription: SubscriptionResponse;
	/** True when the resume came at or after period end and started a new period from now. */
	periodRestarted: boolean;
	/** Created the way renewal creates one. */
	renewalInvoice: InvoiceResponse | null;
	renewalInvoiceEvent: EventResponse | null;
}

/** Restarting a period invoices it like renewal does, so the renewal job never bills the paused periods. */
export const resumeSubscriptionInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	prorationBehavior: SubscriptionResumeRequest["proration_behavior"],
	writer: VoidInvoiceWriter,
): Promise<ResumedSubscription | null> => {
	const resumed = await internalAdapter.resumeSubscription(subscriptionId, {
		proration_behavior: prorationBehavior,
	});
	if (!resumed) return null;

	if (!resumed.period_restarted) {
		return {
			subscription: resumed.subscription,
			periodRestarted: false,
			renewalInvoice: null,
			renewalInvoiceEvent: null,
		};
	}

	const invoice = await internalAdapter.createRenewalInvoice(
		subscriptionId,
		resumed.unbilled_usage_period ?? undefined,
	);
	if (!invoice) {
		return {
			subscription: resumed.subscription,
			periodRestarted: true,
			renewalInvoice: null,
			renewalInvoiceEvent: null,
		};
	}

	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_CREATED,
		data: { invoice },
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_CREATED,
			invoice.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		changes: { after: invoice },
		api_version: writer.apiVersion,
		...writer.audit,
	});

	return {
		subscription: resumed.subscription,
		periodRestarted: true,
		renewalInvoice: invoice,
		renewalInvoiceEvent: event,
	};
};

/** Run after commit, matching what the renewal job does for a period it opens. */
export const startRestartedPeriod = async (
	context: PaymentContext & { requestId?: string },
	queues: InternalQueues,
	resumed: ResumedSubscription,
) => {
	const { renewalInvoice, renewalInvoiceEvent, subscription } = resumed;
	if (renewalInvoice) {
		await runPostCommitEffects(
			{ context },
			{
				event: renewalInvoiceEvent,
				scope: "invoice.created.resume",
				task: async () => {
					emitEvent(context, {
						type: "invoice.created",
						data: buildEventData({
							domain: "invoice",
							action: "created",
							resource: renewalInvoice,
							apiEvent: getApiEventMeta(renewalInvoiceEvent),
						}),
					});
				},
			},
		);
		await enqueueInvoiceFinalize(queues, { invoice_id: renewalInvoice.id });
	}

	if (resumed.periodRestarted && subscription.current_period_end !== null) {
		const periodEnd = new Date(subscription.current_period_end * 1000);
		await scheduleSubscriptionRenewal(
			queues,
			{ subscription_id: subscription.id, period_end: periodEnd.toISOString() },
			periodEnd,
		);
	}
};

/** A collection job that ran while paused keeps its id for the retention window, so these ids are scoped to `resumeKey`. */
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
