import { ApiError } from "@senly/errors";
import type { AuditActor } from "@senly/shared";
import {
	AuditAction,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { now } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { closeLiveAttempts } from "@/core/payments/attempts/attempt-rounds";
import type { AttemptStores } from "@/core/payments/attempts/attempt-rounds";
import type {
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { Metadata } from "@/core/utils/metadata";

export const CANCELABLE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.FAILED,
];

export const IN_FLIGHT_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

const paymentInProgress = (invoiceId: string) =>
	new ApiError(
		`A payment for invoice '${invoiceId}' is in progress; try again once it settles.`,
		"PAYMENT_IN_PROGRESS",
		409,
	);

export interface VoidInvoiceWriter {
	apiVersion: string;
	requestId?: string | null;
	audit: {
		actor_type: AuditActor;
		ip_address?: string;
		user_agent?: string;
		metadata?: Metadata;
	};
}

export interface CanceledInvoicePaymentIntent {
	paymentIntent: PaymentIntentResponse;
	previousStatus: PaymentIntentStatus;
	event: EventResponse;
}

export interface UncollectibleInvoice {
	invoice: InvoiceResponse;
	previousStatus: InvoiceResponse["status"];
	event: EventResponse;
	paymentIntents: CanceledInvoicePaymentIntent[];
}

export interface VoidedInvoice extends UncollectibleInvoice {
	balanceEvents: EventResponse[];
}

export type InvoicePaymentCancellationReason =
	| "invoice_voided"
	| "invoice_marked_uncollectible"
	| "checkout_session_expired"
	| "invoice_collection_stopped"
	| "payment_initiation_failed"
	| "payment_superseded"
	| "test_clock_deleted"
	| "invoice_amount_reduced";

const cancelPaymentIntentRow = async (
	internalAdapter: InternalAdapter,
	live: PaymentIntentResponse,
	writer: VoidInvoiceWriter,
	cancellationReason: InvoicePaymentCancellationReason,
): Promise<CanceledInvoicePaymentIntent | null> => {
	const previousStatus = live.status;
	const paymentIntent =
		await internalAdapter.updatePaymentIntentStatusIfCurrent(
			live.id,
			[previousStatus],
			{
				status: PaymentIntentStatus.CANCELED,
				canceled_at: now(),
				metadata: {
					...live.metadata,
					canceled_from_status: previousStatus,
					cancellation_reason: cancellationReason,
				},
			},
		);
	if (!paymentIntent) return null;

	const event = await internalAdapter.createEvent({
		type: EventsEnum.PAYMENT_INTENT_CANCELED,
		data: { payment_intent: paymentIntent },
		object_type: "payment_intent",
		object_id: stripPrefix(paymentIntent.id),
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.PAYMENT_INTENT_CANCELED,
			paymentIntent.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CANCEL,
		object_type: "payment_intent",
		object_id: stripPrefix(paymentIntent.id),
		changes: {
			before: { status: previousStatus },
			after: {
				status: PaymentIntentStatus.CANCELED,
				cancellation_reason: cancellationReason,
			},
		},
		api_version: writer.apiVersion,
		...writer.audit,
	});
	return { paymentIntent, previousStatus, event };
};

export const cancelUnsentPaymentIntentInTransaction = async (
	stores: AttemptStores,
	live: PaymentIntentResponse,
	writer: VoidInvoiceWriter,
	cancellationReason: InvoicePaymentCancellationReason,
): Promise<CanceledInvoicePaymentIntent | null> => {
	const canceled = await cancelPaymentIntentRow(
		stores.internalAdapter,
		live,
		writer,
		cancellationReason,
	);
	if (canceled) {
		await closeLiveAttempts(
			stores,
			canceled.paymentIntent.id,
			cancellationReason === "payment_superseded" ? "REPLACE" : "SUPERSEDE",
		);
	}
	return canceled;
};

const closeInvoiceInTransaction = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	writer: VoidInvoiceWriter,
	close: {
		apply: (invoiceId: string) => Promise<InvoiceResponse | null>;
		eventType:
			| typeof EventsEnum.INVOICE_VOIDED
			| typeof EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE;
		after: (invoice: InvoiceResponse) => Partial<InvoiceResponse>;
		cancellationReason: InvoicePaymentCancellationReason;
		cancelableStatuses?: readonly PaymentIntentStatus[];
	},
): Promise<UncollectibleInvoice | null> => {
	const before = await internalAdapter.findInvoiceById(invoiceId);
	if (!before) return null;

	const invoice = await close.apply(invoiceId);
	if (!invoice) return null;

	const linked = await internalAdapter.findPaymentIntentsByInvoice(invoiceId);
	if (
		linked.some((intent) =>
			IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
		)
	) {
		throw paymentInProgress(before.id);
	}

	const requestId = writer.requestId ?? undefined;
	const event = await internalAdapter.createEvent({
		type: close.eventType,
		data: { invoice },
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		api_version: writer.apiVersion,
		request_id: requestId,
		idempotency_key: generateEventIdempotencyKey(close.eventType, invoice.id),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		changes: {
			before: { status: before.status },
			after: close.after(invoice),
		},
		api_version: writer.apiVersion,
		...writer.audit,
	});

	const cancelableStatuses =
		close.cancelableStatuses ?? CANCELABLE_PAYMENT_INTENT_STATUSES;
	const paymentIntents: CanceledInvoicePaymentIntent[] = [];
	for (const live of linked) {
		if (!cancelableStatuses.includes(live.status)) continue;

		const canceled = await cancelPaymentIntentRow(
			internalAdapter,
			live,
			writer,
			close.cancellationReason,
		);
		if (!canceled) throw paymentInProgress(before.id);
		paymentIntents.push(canceled);
	}

	return {
		invoice,
		previousStatus: before.status,
		event,
		paymentIntents,
	};
};

export const voidInvoiceInTransaction = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	writer: VoidInvoiceWriter,
): Promise<VoidedInvoice | null> => {
	const voided = await closeInvoiceInTransaction(
		internalAdapter,
		invoiceId,
		writer,
		{
			apply: (id) => internalAdapter.voidInvoice(id),
			eventType: EventsEnum.INVOICE_VOIDED,
			after: (invoice) => ({
				status: invoice.status,
				voided_at: invoice.voided_at,
			}),
			cancellationReason: "invoice_voided",
		},
	);
	if (!voided) return null;
	const returned = await internalAdapter.returnAppliedInvoiceBalance(
		invoiceId,
		{ apiVersion: writer.apiVersion, requestId: writer.requestId },
	);
	return { ...voided, balanceEvents: returned?.events ?? [] };
};

export const markInvoiceUncollectibleInTransaction = (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	writer: VoidInvoiceWriter,
): Promise<UncollectibleInvoice | null> =>
	closeInvoiceInTransaction(internalAdapter, invoiceId, writer, {
		apply: (id) => internalAdapter.markUncollectible(id),
		eventType: EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
		after: (invoice) => ({
			status: invoice.status,
			marked_uncollectible_at: invoice.marked_uncollectible_at,
		}),
		cancellationReason: "invoice_marked_uncollectible",
		cancelableStatuses: [PaymentIntentStatus.REQUIRES_CONFIRMATION],
	});

export const BULK_VOIDABLE_INVOICE_STATUSES: InvoiceStatus[] = [
	InvoiceStatus.DRAFT,
	InvoiceStatus.OPEN,
];
const INVOICE_PAGE = 100;

export const voidSubscriptionInvoicesInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	writer: VoidInvoiceWriter,
): Promise<VoidedInvoice[]> => {
	const invoiceIds: string[] = [];
	for (const status of BULK_VOIDABLE_INVOICE_STATUSES) {
		let startingAfter: string | undefined;
		for (;;) {
			const page = await internalAdapter.listInvoices(
				INVOICE_PAGE,
				startingAfter,
				undefined,
				{ subscription_id: subscriptionId, status },
			);
			invoiceIds.push(...page.data.map((invoice) => stripPrefix(invoice.id)));
			const last = page.data[page.data.length - 1];
			if (!page.has_more || !last) break;
			startingAfter = last.id;
		}
	}
	invoiceIds.sort();
	for (const invoiceId of invoiceIds) {
		await internalAdapter.lockInvoice(invoiceId);
	}
	const voided: VoidedInvoice[] = [];
	for (const invoiceId of invoiceIds) {
		const result = await voidInvoiceInTransaction(
			internalAdapter,
			invoiceId,
			writer,
		);
		if (result) voided.push(result);
	}
	return voided;
};

export const runVoidedInvoiceEffects = async (
	context: PaymentContext & { requestId?: string },
	voided: VoidedInvoice,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event: voided.event,
			scope: "invoice.void",
			task: async () => {
				emitEvent(context, {
					type: "invoice.voided",
					data: buildEventData({
						domain: "invoice",
						action: "voided",
						resource: voided.invoice,
						apiEvent: getApiEventMeta(voided.event),
						details: { previousStatus: voided.previousStatus },
					}),
				});
			},
		},
	);

	await runCanceledInvoicePaymentIntentEffects(
		context,
		voided.paymentIntents,
		"invoice_voided",
	);
	await runCustomerBalanceEffects(context, { events: voided.balanceEvents });
};

export const runCanceledInvoicePaymentIntentEffects = async (
	context: PaymentContext & { requestId?: string },
	paymentIntents: CanceledInvoicePaymentIntent[],
	cancellationReason: InvoicePaymentCancellationReason,
) => {
	for (const canceled of paymentIntents) {
		await runPostCommitEffects(
			{ context },
			{
				event: canceled.event,
				scope: "payment_intent.cancel",
				task: async () => {
					emitEvent(context, {
						type: "payment_intent.canceled",
						data: buildEventData({
							domain: "payment_intent",
							action: "canceled",
							resource: canceled.paymentIntent,
							apiEvent: getApiEventMeta(canceled.event),
							details: {
								previousStatus: canceled.previousStatus,
								cancellation_reason: cancellationReason,
							},
						}),
					});
				},
			},
		);
	}
};
