import { ApiError, TestClockNotFoundError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	CheckoutSessionStatus,
	EventsEnum,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
	SubscriptionStatus,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import {
	recordBenefitWork,
	deliverBenefitWork,
} from "@/core/benefits/recovery";
import { now } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	BULK_VOIDABLE_INVOICE_STATUSES,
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
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import { returnRefundBalance } from "@/core/payments/refund-balance";
import {
	isReconciliationPending,
	REVERSAL_FAILURE_CONFIRMED_AT,
} from "@/core/payments/refund-reversal-claim";
import { returnPayoutBalance } from "@/core/payouts/payout-balance";
import {
	FAILABLE_PAYOUT_STATUSES,
	isPayoutReconciliationPending,
} from "@/core/payouts/send-state";
import type {
	CheckoutSessionResponse,
	EventResponse,
	RefundResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { SUBSCRIPTION_CANCEL_SOURCES } from "@/core/subscriptions/lifecycle";
import type {
	PaymentContext,
	PayoutRecord,
	TestClockRef,
	TestClockResponse,
} from "@/core/types/context";
import { jsonValueSchema } from "@/core/utils/metadata";

const refundProviderMetadataSchema = z.record(
	z.string(),
	jsonValueSchema.optional(),
);

const PAGE = 100;
const CANCELLATION_REASON = "test_clock_deleted";

const FAILABLE_REFUND_STATUSES = refundLifecycle.sources({
	type: "REFUND_FAILED",
});

const CANCELABLE_TEST_CLOCK_PAYOUT_STATUSES: PayoutStatus[] = [
	PayoutStatus.PENDING,
];

export const CANCELABLE_TEST_CLOCK_REFUND_STATUSES: RefundStatus[] = [
	RefundStatus.PENDING,
];

type CanceledSubscription = {
	benefitWork: Awaited<ReturnType<typeof recordBenefitWork>>;
	subscription: SubscriptionResponse & TestClockRef;
	previousStatus: SubscriptionStatus;
	event: EventResponse;
};

type CanceledRefund = {
	refund: RefundResponse & TestClockRef;
	previousStatus: RefundStatus;
	event: EventResponse;
};

type CanceledPayout = {
	payout: PayoutRecord;
	previousStatus: PayoutStatus;
	event: EventResponse;
};

export type TestClockDeletion = {
	subscriptions: CanceledSubscription[];
	invoices: VoidedInvoice[];
	paymentIntents: CanceledInvoicePaymentIntent[];
	refunds: CanceledRefund[];
	failedRefunds: (CanceledRefund & { lastError: PaymentError })[];
	payouts: CanceledPayout[];
	failedPayouts: (CanceledPayout & { lastError: PaymentError })[];
	checkoutSessions: {
		session: CheckoutSessionResponse;
		event: EventResponse;
	}[];
	balanceEvents: EventResponse[];
};

const moneyInFlight = (
	testClockId: string,
	object: { type: string; id: string },
) =>
	new ApiError(
		`Test clock '${testClockId}' has money in flight on ${object.type} '${object.id}'. Advance the clock until the payment, refund or payout settles, or pay the invoice, then delete the clock again.`,
		"PAYMENT_IN_PROGRESS",
		409,
		{
			test_clock_id: testClockId,
			object_type: object.type,
			object_id: object.id,
		},
	);

const paidThroughIntents = (
	amountPaid: number,
	balanceApplied: number | string | bigint | null | undefined,
) => amountPaid - Number(balanceApplied);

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

const afterId = (after: string | null) =>
	after === null
		? []
		: [{ field: "id", value: after, operator: "gt" as const }];

const eachById = async <T extends Record<string, unknown>>(
	nextPage: (after: string | null) => Promise<T[]>,
	visit: (row: T) => Promise<void>,
): Promise<void> => {
	let after: string | null = null;
	for (;;) {
		const rows = await nextPage(after);
		for (const row of rows) await visit(row);
		const last = rows.at(-1);
		if (!last || rows.length < PAGE) return;
		after = String(last.id);
	}
};

export const deleteTestClockInTransaction = async (
	context: PaymentContext,
	clock: TestClockResponse,
	writer: VoidInvoiceWriter,
): Promise<TestClockDeletion> => {
	const { internalAdapter } = context;
	const { findMany, findAll } = getAdapterOperations(context.adapter);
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
		failedRefunds: [],
		payouts: [],
		failedPayouts: [],
		checkoutSessions: [],
		balanceEvents: [],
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
	const unansweredRefunds = new Map<string, string>();
	for (const row of await findAll("refunds", [
		onClock,
		{ field: "status", value: RefundStatus.PROCESSING },
	])) {
		const reference = row.provider_reference;
		if (
			reference &&
			isReconciliationPending({ provider_metadata: row.provider_metadata }) &&
			(await internalAdapter.findSimulatedResult(clock.id, reference)) ===
				"no_response"
		) {
			unansweredRefunds.set(row.id, reference);
			continue;
		}
		throw moneyInFlight(clock.id, {
			type: "refund",
			id: addPrefix("refunds", row.id),
		});
	}
	const unansweredPayouts = new Map<string, string>();
	for (const row of await findAll("payouts", [
		onClock,
		{ field: "status", value: PayoutStatus.PROCESSING },
	])) {
		if (
			isPayoutReconciliationPending({
				provider_metadata: row.provider_metadata,
			}) &&
			(await internalAdapter.findSimulatedResult(
				clock.id,
				row.originator_conversation_id,
			)) === "no_response"
		) {
			unansweredPayouts.set(row.id, row.originator_conversation_id);
			continue;
		}
		throw moneyInFlight(clock.id, {
			type: "payout",
			id: addPrefix("payouts", row.id),
		});
	}
	await eachById(
		(after) =>
			findMany(
				"invoices",
				[
					onClock,
					{
						field: "status",
						value: BULK_VOIDABLE_INVOICE_STATUSES,
						operator: "in",
					},
					{ field: "amount_paid", value: 0, operator: "gt" },
					...afterId(after),
				],
				page,
			),
		async (row) => {
			if (paidThroughIntents(row.amount_paid, row.balance_applied) > 0) {
				throw moneyInFlight(clock.id, {
					type: "invoice",
					id: addPrefix("invoices", row.id),
				});
			}
		},
	);

	await changeEachPage(
		() =>
			findMany(
				"subscriptions",
				[
					onClock,
					{
						field: "status",
						value: SUBSCRIPTION_CANCEL_SOURCES,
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
				benefitWork: await recordBenefitWork(
					internalAdapter,
					event.id,
					subscription.id,
					"revoke",
				),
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
					{
						field: "status",
						value: BULK_VOIDABLE_INVOICE_STATUSES,
						operator: "in",
					},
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
			if (
				paidThroughIntents(
					voided.invoice.amount_paid,
					voided.invoice.balance_applied,
				) > 0
			) {
				throw moneyInFlight(clock.id, {
					type: "invoice",
					id: voided.invoice.id,
				});
			}
			deletion.invoices.push(voided);
			return true;
		},
	);

	await eachById(
		(after) =>
			findMany(
				"checkout_sessions",
				[
					onClock,
					{ field: "status", value: CheckoutSessionStatus.OPEN },
					...afterId(after),
				],
				page,
			),
		async (row) => {
			const session = await internalAdapter.expireCheckoutSession(row.id);
			if (!session) return;
			const intent = session.payment_intent_id
				? await internalAdapter.findPaymentIntentById(
						stripPrefix(session.payment_intent_id),
					)
				: null;
			if (
				intent &&
				intent.status !== PaymentIntentStatus.CANCELED &&
				!CANCELABLE_PAYMENT_INTENT_STATUSES.includes(intent.status)
			) {
				throw moneyInFlight(clock.id, {
					type: "payment_intent",
					id: intent.id,
				});
			}
			const event = await internalAdapter.createEvent({
				type: EventsEnum.CHECKOUT_SESSION_EXPIRED,
				data: { checkout_session: session },
				object_type: "checkout_session",
				object_id: session.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.CHECKOUT_SESSION_EXPIRED,
					session.id,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				object_type: "checkout_session",
				object_id: session.id,
				changes: {
					before: { status: CheckoutSessionStatus.OPEN },
					after: { status: session.status },
				},
				api_version: writer.apiVersion,
				...writer.audit,
			});
			deletion.checkoutSessions.push({ session, event });
		},
	);

	await eachById(
		(after) =>
			findMany(
				"payment_intents",
				[
					onClock,
					{
						field: "status",
						value: [
							...CANCELABLE_PAYMENT_INTENT_STATUSES,
							...IN_FLIGHT_PAYMENT_INTENT_STATUSES,
						],
						operator: "in",
					},
					...afterId(after),
				],
				page,
			),
		async (row) => {
			await internalAdapter.lockPaymentIntent(row.id);
			const live = await internalAdapter.findPaymentIntentById(row.id);
			if (!live) return;
			if (IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(live.status)) {
				throw moneyInFlight(clock.id, {
					type: "payment_intent",
					id: live.id,
				});
			}
			if (!CANCELABLE_PAYMENT_INTENT_STATUSES.includes(live.status)) return;
			const canceled = await cancelUnsentPaymentIntentInTransaction(
				{ adapter: context.adapter, internalAdapter },
				live,
				writer,
				CANCELLATION_REASON,
			);
			if (!canceled) {
				throw moneyInFlight(clock.id, {
					type: "payment_intent",
					id: live.id,
				});
			}
			deletion.paymentIntents.push(canceled);
		},
	);

	const failUnansweredRefund = async (current: RefundResponse) => {
		const reference = unansweredRefunds.get(stripPrefix(current.id));
		if (
			!reference ||
			current.provider_reference !== reference ||
			!isReconciliationPending(current)
		) {
			throw moneyInFlight(clock.id, { type: "refund", id: current.id });
		}
		const lastError = paymentErrorForOwner(
			context.paymentRegistry,
			{ provider: current.provider },
			"reversal_no_response",
			now(),
		);
		const parsedProviderMetadata = refundProviderMetadataSchema.safeParse(
			current.provider_metadata,
		);
		const existingProviderMetadata = parsedProviderMetadata.success
			? parsedProviderMetadata.data
			: {};
		const refund = await internalAdapter.updateRefundStatusIfCurrent(
			current.id,
			FAILABLE_REFUND_STATUSES,
			{
				status: RefundStatus.FAILED,
				failed_at: now(),
				last_error: lastError,
				provider_metadata: {
					...existingProviderMetadata,
					[REVERSAL_FAILURE_CONFIRMED_AT]: now().getTime(),
				},
			},
		);
		if (!refund) {
			throw moneyInFlight(clock.id, { type: "refund", id: current.id });
		}
		const event = await internalAdapter.createEvent({
			type: EventsEnum.REFUND_FAILED,
			data: { refund, error: lastError },
			object_type: "refund",
			object_id: current.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId ?? undefined,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.REFUND_FAILED,
				`${current.id}:failed`,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			object_type: "refund",
			object_id: current.id,
			changes: {
				before: { status: RefundStatus.PROCESSING },
				after: { status: RefundStatus.FAILED, last_error: lastError },
			},
			api_version: writer.apiVersion,
			...writer.audit,
		});
		deletion.failedRefunds.push({
			refund,
			previousStatus: RefundStatus.PROCESSING,
			event,
			lastError,
		});
	};

	await eachById(
		(after) =>
			findMany(
				"refunds",
				[
					onClock,
					{
						field: "status",
						value: [RefundStatus.PENDING, RefundStatus.PROCESSING],
						operator: "in",
					},
					...afterId(after),
				],
				page,
			),
		async (row) => {
			if (row.from_balance) {
				await internalAdapter.lockCustomer(row.customer_id);
			}
			const current = await internalAdapter.lockRefund(row.id);
			if (current?.status === RefundStatus.PROCESSING) {
				await failUnansweredRefund(current);
				return;
			}
			if (current?.status !== RefundStatus.PENDING) return;
			const refund = await internalAdapter.updateRefundStatusIfCurrent(
				current.id,
				CANCELABLE_TEST_CLOCK_REFUND_STATUSES,
				{ status: RefundStatus.CANCELED, canceled_at: now() },
			);
			if (!refund) {
				throw moneyInFlight(clock.id, { type: "refund", id: current.id });
			}
			const returned = await returnRefundBalance(
				internalAdapter,
				context.adapter,
				refund,
				writer,
			);
			if (returned) deletion.balanceEvents.push(returned);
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
					before: { status: RefundStatus.PENDING },
					after: {
						status: RefundStatus.CANCELED,
						cancellation_reason: CANCELLATION_REASON,
					},
				},
				api_version: writer.apiVersion,
				...writer.audit,
			});
			deletion.refunds.push({
				refund,
				previousStatus: RefundStatus.PENDING,
				event,
			});
		},
	);

	const failUnansweredPayout = async (current: PayoutRecord) => {
		const reference = unansweredPayouts.get(stripPrefix(current.id));
		if (
			!reference ||
			current.originator_conversation_id !== reference ||
			!isPayoutReconciliationPending(current)
		) {
			throw moneyInFlight(clock.id, { type: "payout", id: current.id });
		}
		const lastError = paymentErrorForOwner(
			context.paymentRegistry,
			{ provider: current.provider },
			"payout_no_response",
			now(),
		);
		const payout = await internalAdapter.updatePayoutStatusIfCurrent(
			current.id,
			FAILABLE_PAYOUT_STATUSES,
			{ status: PayoutStatus.FAILED, failed_at: now(), last_error: lastError },
		);
		if (!payout) {
			throw moneyInFlight(clock.id, { type: "payout", id: current.id });
		}
		const returned = await returnPayoutBalance(
			internalAdapter,
			context.adapter,
			payout,
			writer,
		);
		if (returned) deletion.balanceEvents.push(returned);
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PAYOUT_FAILED,
			data: { payout, error: lastError },
			object_type: "payout",
			object_id: current.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId ?? undefined,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYOUT_FAILED,
				`${current.id}:failed`,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			object_type: "payout",
			object_id: current.id,
			changes: {
				before: { status: PayoutStatus.PROCESSING },
				after: { status: PayoutStatus.FAILED, last_error: lastError },
			},
			api_version: writer.apiVersion,
			...writer.audit,
		});
		deletion.failedPayouts.push({
			payout,
			previousStatus: PayoutStatus.PROCESSING,
			event,
			lastError,
		});
	};

	await eachById(
		(after) =>
			findMany(
				"payouts",
				[
					onClock,
					{
						field: "status",
						value: [PayoutStatus.PENDING, PayoutStatus.PROCESSING],
						operator: "in",
					},
					...afterId(after),
				],
				page,
			),
		async (row) => {
			if (row.from_balance) {
				await internalAdapter.lockCustomer(row.customer_id);
			}
			const current = await internalAdapter.lockPayout(row.id);
			if (current?.status === PayoutStatus.PROCESSING) {
				await failUnansweredPayout(current);
				return;
			}
			if (current?.status !== PayoutStatus.PENDING) return;
			const payout = await internalAdapter.updatePayoutStatusIfCurrent(
				current.id,
				CANCELABLE_TEST_CLOCK_PAYOUT_STATUSES,
				{ status: PayoutStatus.CANCELED, canceled_at: now() },
			);
			if (!payout) {
				throw moneyInFlight(clock.id, { type: "payout", id: current.id });
			}
			const returned = await returnPayoutBalance(
				internalAdapter,
				context.adapter,
				payout,
				writer,
			);
			if (returned) deletion.balanceEvents.push(returned);
			const event = await internalAdapter.createEvent({
				type: EventsEnum.PAYOUT_CANCELED,
				data: { payout },
				object_type: "payout",
				object_id: row.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYOUT_CANCELED,
					row.id,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.CANCEL,
				object_type: "payout",
				object_id: row.id,
				changes: {
					before: { status: PayoutStatus.PENDING },
					after: {
						status: PayoutStatus.CANCELED,
						cancellation_reason: CANCELLATION_REASON,
					},
				},
				api_version: writer.apiVersion,
				...writer.audit,
			});
			deletion.payouts.push({
				payout,
				previousStatus: PayoutStatus.PENDING,
				event,
			});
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
		benefitWork,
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
					await deliverBenefitWork(context, benefitWork);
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
	for (const {
		refund,
		previousStatus,
		event,
		lastError,
	} of deletion.failedRefunds) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "refund.failed",
				task: async () => {
					emitEvent(context, {
						type: "refund.failed",
						data: buildEventData({
							domain: "refund",
							action: "failed",
							outcome: "failed",
							resource: refund,
							apiEvent: getApiEventMeta(event),
							error: {
								name: "ProviderError",
								message: lastError.message,
								code: lastError.code,
								statusCode: 402,
							},
							details: { previousStatus },
						}),
					});
				},
			},
		);
	}
	for (const { payout, previousStatus, event } of deletion.payouts) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "payout.cancel",
				task: async () => {
					emitEvent(context, {
						type: "payout.canceled",
						data: buildEventData({
							domain: "payout",
							action: "canceled",
							resource: payout,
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
	for (const {
		payout,
		previousStatus,
		event,
		lastError,
	} of deletion.failedPayouts) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "payout.failed",
				task: async () => {
					emitEvent(context, {
						type: "payout.failed",
						data: buildEventData({
							domain: "payout",
							action: "failed",
							outcome: "failed",
							resource: payout,
							apiEvent: getApiEventMeta(event),
							error: {
								name: "ProviderError",
								message: lastError.message,
								code: lastError.code,
								statusCode: 502,
							},
							details: { previousStatus },
						}),
					});
				},
			},
		);
	}
	await runCustomerBalanceEffects(context, {
		events: deletion.balanceEvents,
	});
	for (const { session, event } of deletion.checkoutSessions) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "checkout.session.expire",
				task: async () => {
					emitEvent(context, {
						type: "checkout_session.expired",
						data: buildEventData({
							domain: "checkout_session",
							action: "expired",
							resource: session,
							apiEvent: getApiEventMeta(event),
						}),
					});
				},
			},
		);
	}
};
