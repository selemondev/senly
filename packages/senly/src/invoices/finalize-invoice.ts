import { ApiError } from "@senly/errors";
import {
	AuditAction,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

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
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import type { AmountRules } from "@/core/payments/payment-method-router";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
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
	const parsed = z
		.string()
		.safeParse(invoice.metadata?.[SUBSCRIPTION_PRORATION_PURPOSE_KEY]);
	return parsed.success ? parsed.data : null;
};

export interface FinalizedDraftInvoice {
	invoice: InvoiceResponse;
	event: EventResponse;
	paidEvent: EventResponse | null;
	balanceEvents: EventResponse[];
	lineItemCount: number;
}

export const finalizeDraftInvoiceInTransaction = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	data: { auto_advance?: boolean },
	writer: VoidInvoiceWriter,
	amountRules: (currency: string) => AmountRules,
): Promise<FinalizedDraftInvoice> => {
	const lineItemCount =
		await internalAdapter.lockDraftInvoiceLineCount(invoiceId);
	if (lineItemCount === 0) {
		throw new ApiError(
			`Invoice '${invoiceId}' has no line items. Add at least one before finalizing.`,
			"INVOICE_NO_LINE_ITEMS",
			400,
		);
	}

	const balance: InvoiceFinalizationBalance = {
		apiVersion: writer.apiVersion,
		requestId: writer.requestId ?? undefined,
		events: [],
	};
	const invoice =
		lineItemCount === null
			? null
			: await internalAdapter.finalizeInvoice(invoiceId, data, { balance });
	if (lineItemCount === null || !invoice) {
		throw new ApiError(
			`Invoice '${invoiceId}' left DRAFT status concurrently and can no longer be finalized`,
			"INVALID_STATUS_TRANSITION",
			409,
		);
	}
	if (invoice.due_date !== null && invoice.status === InvoiceStatus.OPEN) {
		refuseAmountOffStep(
			invoice.amount_due,
			invoice.currency,
			amountRules(invoice.currency),
			`The amount due on invoice '${invoiceId}'`,
			"amount_due",
		);
	}

	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_FINALIZED,
		data: { invoice },
		object_type: "invoice",
		object_id: invoiceId,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_FINALIZED,
			invoiceId,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		object_type: "invoice",
		object_id: invoiceId,
		changes: {
			before: { status: InvoiceStatus.DRAFT },
			after: { status: invoice.status, finalized_at: invoice.finalized_at },
		},
		api_version: event.api_version,
		...writer.audit,
	});
	const paidEvent =
		invoice.status === InvoiceStatus.PAID
			? await internalAdapter.createEvent({
					type: EventsEnum.INVOICE_PAID,
					data: { invoice },
					object_type: "invoice",
					object_id: invoiceId,
					api_version: writer.apiVersion,
					request_id: writer.requestId ?? undefined,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.INVOICE_PAID,
						invoiceId,
					),
				})
			: null;

	return {
		invoice,
		event,
		paidEvent,
		balanceEvents: balance.events,
		lineItemCount,
	};
};

export const finalizeSubscriptionDraftsInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	prorationPurpose: string | null,
	writer: VoidInvoiceWriter,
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
			invoice.due_date === null &&
			!currencySupportsPushPrompt(invoice.currency) &&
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
