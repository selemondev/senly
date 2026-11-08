import { AuditAction, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { now } from "@/core/context/clock";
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

import type { RecordedScheduleTransition } from "./schedule-events";
import { applyDueSubscriptionSchedule } from "./schedule-events";

export interface ResumedSubscription {
	subscription: SubscriptionResponse;
	periodRestarted: boolean;
	renewalInvoice: InvoiceResponse | null;
	renewalInvoiceEvent: EventResponse | null;
	scheduleChange: RecordedScheduleTransition | null;
	itemSwap: { result: SubscriptionResponse; event: EventResponse } | null;
}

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
			scheduleChange: null,
			itemSwap: null,
		};
	}

	const scheduleChange = await applyDueSubscriptionSchedule(
		internalAdapter,
		subscriptionId,
		new Date(resumed.subscription.current_period_start * 1000),
		{ apiVersion: writer.apiVersion, requestId: writer.requestId ?? undefined },
	);
	const usageItems = scheduleChange?.usageItems;
	const subscription = usageItems
		? ((await internalAdapter.findSubscriptionById(subscriptionId)) ??
			resumed.subscription)
		: resumed.subscription;
	const boundaryUnix = resumed.subscription.current_period_start;
	const itemSwap =
		scheduleChange && scheduleChange.outcome !== "failed"
			? {
					result: subscription,
					event: await internalAdapter.createEvent({
						type: EventsEnum.SUBSCRIPTION_UPDATED,
						data: {
							subscription,
							previous_attributes: { items: resumed.subscription.items },
						},
						object_type: "subscription",
						object_id: subscriptionId,
						api_version: writer.apiVersion,
						request_id: writer.requestId ?? undefined,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_UPDATED,
							`${subscriptionId}:schedule:${boundaryUnix}`,
						),
					}),
				}
			: null;
	const usagePeriod = resumed.unbilled_usage_period;
	const invoice = await internalAdapter.createRenewalInvoice(
		subscriptionId,
		usageItems && usagePeriod ? { ...usagePeriod, usageItems } : usagePeriod,
	);
	if (!invoice) {
		return {
			subscription,
			periodRestarted: true,
			renewalInvoice: null,
			renewalInvoiceEvent: null,
			scheduleChange,
			itemSwap,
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
		subscription,
		periodRestarted: true,
		renewalInvoice: invoice,
		renewalInvoiceEvent: event,
		scheduleChange,
		itemSwap,
	};
};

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

export const requeueHeldCollection = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	subscriptionId: string,
	resumeKey: string,
) => {
	const held = await internalAdapter.findHeldSubscriptionCollection(
		subscriptionId,
		now(),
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
