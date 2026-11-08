import { ApiError, TestClockNotFoundError } from "@senly/errors";
import {
	AuditAction,
	EventsEnum,
	InvoiceStatus,
	RefundStatus,
	SubscriptionStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { revokeBenefitsForScope } from "@/core/benefits/grant-service";
import { now } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	CANCELABLE_PAYMENT_INTENT_STATUSES,
	type CanceledInvoicePaymentIntent,
	cancelUnsentPaymentIntentInTransaction,
	IN_FLIGHT_PAYMENT_INTENT_STATUSES,
	runCanceledInvoicePaymentIntentEffects,
	runVoidedInvoiceEffects,
	type VoidedInvoice,
	type VoidInvoiceWriter,
	voidInvoiceInTransaction,
} from "@/core/invoices/void-invoice";
import type {
	EventResponse,
	RefundResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import type {
	PaymentContext,
	TestClockRef,
	TestClockResponse,
} from "@/core/types/context";

const PAGE = 100;
const CANCELLATION_REASON = "test_clock_deleted";

const CANCELABLE_SUBSCRIPTION_STATUSES = [
	SubscriptionStatus.INCOMPLETE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.UNPAID,
	SubscriptionStatus.PAUSED,
];

const VOIDABLE_INVOICE_STATUSES = [InvoiceStatus.DRAFT, InvoiceStatus.OPEN];

type CanceledSubscription = {
	subscription: SubscriptionResponse & TestClockRef;
	previousStatus: SubscriptionStatus;
	event: EventResponse;
};

type CanceledRefund = {
	refund: RefundResponse & TestClockRef;
	previousStatus: RefundStatus;
	event: EventResponse;
};

export type TestClockDeletion = {
	subscriptions: CanceledSubscription[];
	invoices: VoidedInvoice[];
	paymentIntents: CanceledInvoicePaymentIntent[];
	refunds: CanceledRefund[];
};

const moneyInFlight = (
	testClockId: string,
	object: { type: string; id: string },
) =>
	new ApiError(
		`Test clock '${testClockId}' has money in flight on ${object.type} '${object.id}'. Advance the clock until the payment or refund settles, then delete the clock again.`,
		"PAYMENT_IN_PROGRESS",
		409,
		{
			test_clock_id: testClockId,
			object_type: object.type,
			object_id: object.id,
		},
	);

const changeEachPage = async <T>(
	nextPage: () => Promise<T[]>,
	change: (row: T) => Promise<boolean>,
): Promise<void> => {
	for (;;) {
		const page = await nextPage();
		let changed = false;
		for (const row of page) {
			if (await change(row)) changed = true;
		}
		if (page.length < PAGE || !changed) return;
	}
};

export const deleteTestClockInTransaction = async (
	context: PaymentContext,
	clock: TestClockResponse,
	writer: VoidInvoiceWriter,
): Promise<TestClockDeletion> => {
	const { internalAdapter } = context;
	const { findMany } = getAdapterOperations(context.adapter);
	const onClock = { field: "test_clock_id", value: stripPrefix(clock.id) };
	const page = {
		limit: PAGE,
		sortBy: { field: "id", direction: "asc" as const },
	};
	const deletion: TestClockDeletion = {
		subscriptions: [],
		invoices: [],
		paymentIntents: [],
		refunds: [],
	};

	const [inFlightIntent] = await findMany(
		"payment_intents",
		[
			onClock,
			{
				field: "status",
				value: IN_FLIGHT_PAYMENT_INTENT_STATUSES,
				operator: "in",
			},
		],
		{ limit: 1 },
	);
	if (inFlightIntent) {
		throw moneyInFlight(clock.id, {
			type: "payment_intent",
			id: addPrefix("payment_intents", inFlightIntent.id),
		});
	}
	const [inFlightRefund] = await findMany(
		"refunds",
		[onClock, { field: "status", value: RefundStatus.PROCESSING }],
		{ limit: 1 },
	);
	if (inFlightRefund) {
		throw moneyInFlight(clock.id, {
			type: "refund",
			id: addPrefix("refunds", inFlightRefund.id),
		});
	}
	const [paidInvoice] = await findMany(
		"invoices",
		[
			onClock,
			{ field: "status", value: VOIDABLE_INVOICE_STATUSES, operator: "in" },
			{ field: "amount_paid", value: 0, operator: "gt" },
		],
		{ limit: 1 },
	);
	if (paidInvoice) {
		throw moneyInFlight(clock.id, {
			type: "invoice",
			id: addPrefix("invoices", paidInvoice.id),
		});
	}

	await changeEachPage(
		() =>
			findMany(
				"subscriptions",
				[
					onClock,
					{
						field: "status",
						value: CANCELABLE_SUBSCRIPTION_STATUSES,
						operator: "in",
					},
				],
				page,
			),
		async (row) => {
			const subscription = await internalAdapter.cancelTestClockSubscription(
				row.id,
				now(),
			);
			if (!subscription) return false;
			const event = await internalAdapter.createEvent({
				type: EventsEnum.SUBSCRIPTION_CANCELED,
				data: { subscription },
				object_type: "subscription",
				object_id: row.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_CANCELED,
					row.id,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.CANCEL,
				object_type: "subscription",
				object_id: row.id,
				changes: {
					before: { status: row.status },
					after: {
						status: SubscriptionStatus.CANCELED,
						cancellation_reason: CANCELLATION_REASON,
					},
				},
				api_version: writer.apiVersion,
				...writer.audit,
			});
			deletion.subscriptions.push({
				subscription,
				previousStatus: row.status,
				event,
			});
			return true;
		},
	);

	if (!(await internalAdapter.softDeleteTestClock(clock.id))) {
		throw new TestClockNotFoundError(clock.id);
	}

	await changeEachPage(
		() =>
			findMany(
				"invoices",
				[
					onClock,
					{ field: "status", value: VOIDABLE_INVOICE_STATUSES, operator: "in" },
				],
				page,
			),
		async (row) => {
			const voided = await voidInvoiceInTransaction(
				internalAdapter,
				row.id,
				writer,
			);
			if (!voided) return false;
			if (voided.invoice.amount_paid > 0) {
				throw moneyInFlight(clock.id, {
					type: "invoice",
					id: voided.invoice.id,
				});
			}
			deletion.invoices.push(voided);
			return true;
		},
	);

	await changeEachPage(
		() =>
			findMany(
				"payment_intents",
				[
					onClock,
					{
						field: "status",
						value: CANCELABLE_PAYMENT_INTENT_STATUSES,
						operator: "in",
					},
				],
				page,
			),
		async (row) => {
			const live = await internalAdapter.findPaymentIntentById(row.id);
			if (live && CANCELABLE_PAYMENT_INTENT_STATUSES.includes(live.status)) {
				const canceled = await cancelUnsentPaymentIntentInTransaction(
					internalAdapter,
					live,
					writer,
					CANCELLATION_REASON,
				);
				if (canceled) {
					deletion.paymentIntents.push(canceled);
					return true;
				}
			}
			const current = await internalAdapter.findPaymentIntentById(row.id);
			if (
				current &&
				IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(current.status)
			) {
				throw moneyInFlight(clock.id, {
					type: "payment_intent",
					id: current.id,
				});
			}
			return false;
		},
	);

	await changeEachPage(
		() =>
			findMany(
				"refunds",
				[onClock, { field: "status", value: RefundStatus.PENDING }],
				page,
			),
		async (row) => {
			const refund = await internalAdapter.updateRefundStatusIfCurrent(
				row.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.CANCELED, canceled_at: now() },
			);
			if (!refund) {
				const current = await internalAdapter.findRefundById(row.id);
				if (current?.status === RefundStatus.PROCESSING) {
					throw moneyInFlight(clock.id, { type: "refund", id: current.id });
				}
				return false;
			}
			const event = await internalAdapter.createEvent({
				type: EventsEnum.REFUND_CANCELED,
				data: { refund },
				object_type: "refund",
				object_id: row.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_CANCELED,
					row.id,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.CANCEL,
				object_type: "refund",
				object_id: row.id,
				changes: {
					before: { status: row.status },
					after: {
						status: RefundStatus.CANCELED,
						cancellation_reason: CANCELLATION_REASON,
					},
				},
				api_version: writer.apiVersion,
				...writer.audit,
			});
			deletion.refunds.push({ refund, previousStatus: row.status, event });
			return true;
		},
	);

	return deletion;
};

export const runTestClockDeletionEffects = async (
	context: PaymentContext & { requestId?: string },
	deletion: TestClockDeletion,
): Promise<void> => {
	for (const {
		subscription,
		previousStatus,
		event,
	} of deletion.subscriptions) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "subscription.cancel",
				task: async () => {
					emitEvent(context, {
						type: "subscription.canceled",
						data: buildEventData({
							domain: "subscription",
							action: "canceled",
							resource: subscription,
							apiEvent: getApiEventMeta(event),
							details: {
								previousStatus,
								cancellation_reason: CANCELLATION_REASON,
							},
						}),
					});
					await revokeBenefitsForScope(context, {
						customerId: subscription.customer_id,
						subscriptionId: subscription.id,
					});
				},
			},
		);
	}
	for (const voided of deletion.invoices) {
		await runVoidedInvoiceEffects(context, voided);
	}
	await runCanceledInvoicePaymentIntentEffects(
		context,
		deletion.paymentIntents,
		CANCELLATION_REASON,
	);
	for (const { refund, previousStatus, event } of deletion.refunds) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "refund.cancel",
				task: async () => {
					emitEvent(context, {
						type: "refund.canceled",
						data: buildEventData({
							domain: "refund",
							action: "canceled",
							resource: refund,
							apiEvent: getApiEventMeta(event),
							details: {
								previousStatus,
								cancellation_reason: CANCELLATION_REASON,
							},
						}),
					});
				},
			},
		);
	}
};
