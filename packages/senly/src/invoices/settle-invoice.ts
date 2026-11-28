import { ApiError } from "@senly/errors";
import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";
import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import {
	type LateCheckoutCreditKind,
	lateCheckoutCreditKey,
} from "@/core/checkout/late-payment-credit";
import { supersededCheckoutPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import { runWithTransaction } from "@/core/context";
import { creditableOnPayment } from "@/core/credit-notes/credit-notes";
import {
	creditBalance,
	lockCustomer,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { providerOfIntent } from "@/core/payments/attempts/intent-provider-state";
import {
	floorToAmountStep,
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import {
	operatorApprovalReasons,
	requestOperatorApproval,
	reversalAssetAmount,
} from "@/core/payments/operator-controls";
import {
	maskRefundAddress,
	REFUND_DESTINATION_ROLE,
} from "@/core/payments/recorded-refund";
import {
	type RefundDestinationTarget,
	screenRefundDestination,
} from "@/core/payments/refund-destination";
import { lateCreditTax } from "@/core/payments/refund-ledger";
import { enqueueRefundSendJob } from "@/core/queue/queues/jobs";
import type {
	CheckoutSessionResponse,
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/schemas";
import {
	restoreSubscriptionAfterPayment,
	runSubscriptionRestoredEffects,
	type SubscriptionStatusChange,
} from "@/core/subscriptions/dunning";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

export const SETTLEABLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "PAY",
});

const PROCESSABLE_REFUND_STATUSES = refundLifecycle.sources({
	type: "PROCESS",
});

export interface InvoicePaymentApplied {
	kind: "applied";
	before: InvoiceResponse;
	invoice: InvoiceResponse;
	paymentEvent: EventResponse;
	event: EventResponse | null;
	restored: SubscriptionStatusChange | null;
	excessRefund: { refund: RefundResponse; event: EventResponse } | null;
}

export interface InvoicePaymentRefunded {
	kind: "refunded";
	invoice: InvoiceResponse;
	refund: RefundResponse;
	event: EventResponse;
}

export type InvoicePaymentOutcome =
	| InvoicePaymentApplied
	| InvoicePaymentRefunded
	| null;

const automaticRefundIdempotencyKey = (paymentIntentId: string) =>
	`auto_refund_${stripPrefix(paymentIntentId)}`;

export const receiptRefundIdempotencyKey = (receiptNumber: string) =>
	`auto_refund_${receiptNumber}`;

const reversibleExcess = (
	paymentAmount: number,
	unapplied: number,
	step: number,
) => {
	const reversible =
		quantizeToAmountStep(paymentAmount, step) - (paymentAmount - unapplied);
	return Math.min(unapplied, floorToAmountStep(reversible, step));
};
const invoicePaymentEventKey = (paymentIntentId: string) =>
	generateEventIdempotencyKey(
		EventsEnum.INVOICE_PAYMENT_SUCCEEDED,
		stripPrefix(paymentIntentId),
	);

export const applySucceededPaymentToInvoice = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	options: {
		apiVersion: string;
		requestId: string;
		refundUnapplied: boolean;
		paymentRegistry?: PaymentContext["paymentRegistry"];
	},
): Promise<InvoicePaymentOutcome> => {
	if (!paymentIntent.invoice_id) return null;
	await internalAdapter.lockInvoiceWithOwners(paymentIntent.invoice_id);
	const before = await internalAdapter.findInvoiceById(
		paymentIntent.invoice_id,
	);
	if (!before) return null;
	if (
		await internalAdapter.findEventByIdempotencyKey(
			invoicePaymentEventKey(paymentIntent.id),
		)
	) {
		return null;
	}

	if (SETTLEABLE_INVOICE_STATUSES.some((status) => status === before.status)) {
		const paid = await internalAdapter.payInvoiceIfCurrent(
			before.id,
			SETTLEABLE_INVOICE_STATUSES,
			{
				amount_paid: paymentIntent.amount,
				payment_intent_id: paymentIntent.id,
				paid_at: getCurrentUnixTimestamp(),
				...(before.payment_method_id !== null && {
					payment_method_id: before.payment_method_id,
				}),
			},
		);
		if (paid) {
			const { invoice } = paid;
			const paymentEvent = await internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAYMENT_SUCCEEDED,
				data: {
					invoice,
					payment: {
						payment_intent_id: paymentIntent.id,
						amount: paymentIntent.amount - paid.unapplied,
						partial: invoice.status !== InvoiceStatus.PAID,
					},
				},
				object_type: "invoice",
				object_id: paymentIntent.invoice_id,
				api_version: options.apiVersion,
				request_id: options.requestId,
				idempotency_key: invoicePaymentEventKey(paymentIntent.id),
			});
			const event =
				invoice.status === InvoiceStatus.PAID
					? await internalAdapter.createEvent({
							type: EventsEnum.INVOICE_PAID,
							data: { invoice },
							object_type: "invoice",
							object_id: paymentIntent.invoice_id,
							api_version: options.apiVersion,
							request_id: options.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_PAID,
								paymentIntent.invoice_id,
							),
						})
					: null;
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "invoice",
				object_id: before.id,
				changes: { before, after: invoice },
				api_version: options.apiVersion,
				metadata: { request_id: options.requestId },
			});
			const intentProvider = await providerOfIntent(
				internalAdapter,
				paymentIntent.id,
			);
			const excess = reversibleExcess(
				paymentIntent.amount,
				paid.unapplied,
				providerAmountStep(
					options.paymentRegistry?.router(),
					intentProvider,
					paymentIntent.currency,
				),
			);
			return {
				kind: "applied",
				before,
				invoice,
				paymentEvent,
				event,
				restored: await restoreSubscriptionAfterPayment(
					internalAdapter,
					invoice,
					options,
				),
				excessRefund:
					excess > 0
						? await createAutomaticRefund(internalAdapter, paymentIntent, {
								apiVersion: options.apiVersion,
								requestId: options.requestId,
								amount: excess,
								reason: RefundReason.OTHER,
								description: `Automatic refund: the payment exceeded the amount invoice ${invoice.number} owed`,
								metadata: {
									invoice_id: invoice.id,
									invoice_status: invoice.status,
								},
							})
						: null,
			};
		}
	}

	if (!options.refundUnapplied) return null;
	const invoice = await internalAdapter.findInvoiceById(before.id);
	if (!invoice) return null;
	const paidByAnotherPayment =
		invoice.status === InvoiceStatus.PAID &&
		stripPrefix(invoice.payment_intent_id ?? "") !==
			stripPrefix(paymentIntent.id);
	if (invoice.status !== InvoiceStatus.VOID && !paidByAnotherPayment) {
		return null;
	}

	const { refund, event } = await createAutomaticRefund(
		internalAdapter,
		paymentIntent,
		{
			...options,
			reason: paidByAnotherPayment
				? RefundReason.DUPLICATE
				: RefundReason.OTHER,
			description: paidByAnotherPayment
				? `Automatic refund: invoice ${invoice.number} was already paid by another payment`
				: `Automatic refund: invoice ${invoice.number} was void when this payment succeeded`,
			metadata: { invoice_id: invoice.id, invoice_status: invoice.status },
		},
	);
	return { kind: "refunded", invoice, refund, event };
};

export const createAutomaticRefund = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	options: {
		apiVersion: string;
		requestId: string;
		amount?: number;
		reason: RefundReason;
		description: string;
		metadata: Record<string, string>;
		idempotencyKey?: string;
		fromBalance?: boolean;
		start?: boolean;
		recorded?: Parameters<InternalAdapter["createRefund"]>[0]["recorded"];
	},
): Promise<{ refund: RefundResponse; event: EventResponse }> => {
	const intentProvider = await providerOfIntent(
		internalAdapter,
		paymentIntent.id,
	);
	const created = await internalAdapter.createRefund({
		payment_intent_id: paymentIntent.id,
		customer_id: paymentIntent.customer_id,
		amount: options.amount ?? paymentIntent.amount,
		currency: paymentIntent.currency,
		reason: options.reason,
		provider: intentProvider,
		description: options.description,
		from_balance: options.fromBalance,
		idempotency_key:
			options.idempotencyKey ?? automaticRefundIdempotencyKey(paymentIntent.id),
		metadata: { automatic_refund: true, ...options.metadata },
		recorded: options.recorded,
	});
	const refund =
		options.start === false
			? created
			: await internalAdapter.updateRefundStatusIfCurrent(
					created.id,
					PROCESSABLE_REFUND_STATUSES,
					{ status: RefundStatus.PROCESSING },
				);
	if (!refund) {
		throw new Error(`Automatic refund ${created.id} could not start`);
	}
	const event = await internalAdapter.createEvent({
		type: EventsEnum.REFUND_CREATED,
		data: { refund },
		object_type: "refund",
		object_id: refund.id,
		api_version: options.apiVersion,
		request_id: options.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.REFUND_CREATED,
			refund.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		actor_type: AuditActor.SYSTEM,
		object_type: "refund",
		object_id: refund.id,
		changes: { after: refund },
		api_version: options.apiVersion,
		metadata: { request_id: options.requestId },
	});
	return { refund, event };
};

const queueAutomaticRefund = async (
	context: PaymentContext,
	refund: RefundResponse,
	providerAccountId: string,
) => {
	if (!context.internalQueues) {
		throw new Error(
			`Payment queues are not configured; automatic refund ${refund.id} is not queued`,
		);
	}
	await enqueueRefundSendJob(context.internalQueues, {
		refund_id: refund.id,
	});
};

export const runInvoicePaymentEffects = async (
	context: PaymentContext,
	outcome: InvoicePaymentOutcome,
	providerAccountId: string,
) => {
	if (!outcome) return;
	if (outcome.kind === "applied") {
		const paymentEvent = outcome.paymentEvent;
		await runPostCommitEffects(
			{ context },
			{
				event: paymentEvent,
				scope: "invoice.payment_succeeded",
				task: async () => {
					emitEvent(context, {
						type: "invoice.payment_succeeded",
						data: buildEventData({
							domain: "invoice",
							action: "payment_succeeded",
							resource: outcome.invoice,
							apiEvent: getApiEventMeta(paymentEvent),
							details: {
								amount:
									outcome.invoice.amount_paid - outcome.before.amount_paid,
								partial: outcome.invoice.status !== InvoiceStatus.PAID,
							},
						}),
					});
				},
			},
		);
		if (outcome.event) {
			const paidEvent = outcome.event;
			await runPostCommitEffects(
				{ context },
				{
					event: paidEvent,
					scope: "invoice.paid",
					task: async () => {
						emitEvent(context, {
							type: "invoice.paid",
							data: buildEventData({
								domain: "invoice",
								action: "paid",
								resource: outcome.invoice,
								apiEvent: getApiEventMeta(paidEvent),
							}),
						});
					},
				},
			);
		}
		await runSubscriptionRestoredEffects(context, outcome.restored);
		if (outcome.excessRefund) {
			await runAutomaticRefundEffects(
				context,
				outcome.excessRefund,
				providerAccountId,
				{
					invoice_id: outcome.invoice.id,
					invoice_status: outcome.invoice.status,
				},
			);
		}
		return;
	}

	await runAutomaticRefundEffects(context, outcome, providerAccountId, {
		invoice_id: outcome.invoice.id,
		invoice_status: outcome.invoice.status,
	});
};

export const runAutomaticRefundEffects = async (
	context: PaymentContext,
	created: { refund: RefundResponse; event: EventResponse },
	providerAccountId: string,
	details: Record<string, string>,
) => {
	await queueAutomaticRefund(context, created.refund, providerAccountId);
	await emitAutomaticRefundCreated(context, created, details);
};

const emitAutomaticRefundCreated = (
	context: PaymentContext,
	created: { refund: RefundResponse; event: EventResponse },
	details: Record<string, string>,
) =>
	runPostCommitEffects(
		{ context },
		{
			event: created.event,
			scope: "refund.created.automatic",
			task: async () => {
				emitEvent(context, {
					type: "refund.created",
					data: buildEventData({
						domain: "refund",
						action: "created",
						resource: created.refund,
						apiEvent: getApiEventMeta(created.event),
						related: { paymentIntentId: created.refund.payment_intent_id },
						details: { automatic: true, ...details },
					}),
				});
			},
		},
	);

const LATE_PAYMENT_APPROVAL_ACTOR = "late-checkout-payment";

const recordedHoldTarget = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
): Promise<RefundDestinationTarget | null> => {
	const attempt = (
		await internalAdapter.listPaymentAttemptsForIntent(paymentIntent.id)
	).find(
		(candidate) =>
			candidate.status === "SUCCEEDED" || candidate.status === "SUCCEEDED_LATE",
	);
	const payer =
		(await internalAdapter.findSettledReceiptForPaymentIntent(paymentIntent.id))
			?.payer_identifier ??
		attempt?.payer_identifier ??
		null;
	return attempt === undefined || payer === null
		? null
		: { network: attempt.network, assetId: attempt.asset_id, address: payer };
};

const holdRefundForMerchant = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: {
		paymentIntent: PaymentIntentResponse;
		creditKey: string;
		refundMode: "recorded" | "none";
		reason: RefundReason;
		description: string;
		metadata: Record<string, string>;
		options: { apiVersion: string; requestId: string };
	},
) => {
	const { paymentIntent } = input;
	const credited = await getAdapterOperations(adapter).findOne(
		"customer_balance_transactions",
		[{ field: "idempotency_key", value: input.creditKey }],
	);
	if (
		credited ||
		(await internalAdapter.findRefundByIdempotencyKey(
			automaticRefundIdempotencyKey(paymentIntent.id),
		))
	) {
		return;
	}
	const target =
		input.refundMode === "recorded"
			? await recordedHoldTarget(internalAdapter, paymentIntent)
			: null;
	const screening =
		target === null
			? null
			: await screenRefundDestination(context.options.screenTransfer, {
					network: target.network,
					assetId: target.assetId,
					address: target.address,
					paymentIntentId: paymentIntent.id,
				});
	let held: {
		refund: RefundResponse;
		event: EventResponse;
		approvalEvent: EventResponse | null;
	} | null;
	try {
		held = await runWithTransaction(
			adapter,
			async () => {
				await internalAdapter.lockPaymentIntent(paymentIntent.id);
				const remaining = await creditableOnPayment(
					internalAdapter,
					adapter,
					paymentIntent,
				);
				if (remaining <= 0) return null;
				const approvalReasons =
					target === null
						? []
						: operatorApprovalReasons({
								destinationOverride: false,
								screening: screening?.result ?? null,
								...(await reversalAssetAmount(
									internalAdapter,
									context.paymentRegistry,
									paymentIntent,
									remaining,
								)),
							});
				const created = await createAutomaticRefund(
					internalAdapter,
					paymentIntent,
					{
						apiVersion: input.options.apiVersion,
						requestId: input.options.requestId,
						amount: remaining,
						reason: input.reason,
						description: input.description,
						metadata: input.metadata,
						start: false,
						recorded:
							target === null
								? undefined
								: {
										destination: maskRefundAddress(target.address),
										destination_override: false,
										transfer_status:
											approvalReasons.length > 0
												? "awaiting_approval"
												: "awaiting_transfer",
										screening_result: screening?.result ?? null,
										screened_at: screening?.screenedAt ?? null,
									},
					},
				);
				if (target === null) return { ...created, approvalEvent: null };
				await internalAdapter.createRefundParty({
					refund_id: created.refund.id,
					role: REFUND_DESTINATION_ROLE,
					payer_type: "address",
					payer_identifier: target.address,
				});
				const approval =
					approvalReasons.length === 0
						? null
						: await requestOperatorApproval(
								internalAdapter,
								adapter,
								{
									request: {
										action: "refund.transfer",
										payload: {
											amount: created.refund.amount,
											destination: created.refund.destination ?? "",
											destination_override: false,
										},
									},
									reasons: approvalReasons,
									objectType: "refund",
									objectId: created.refund.id,
									amount: created.refund.amount,
									currency: created.refund.currency,
									actor: LATE_PAYMENT_APPROVAL_ACTOR,
								},
								{
									apiVersion: input.options.apiVersion,
									requestId: input.options.requestId,
									ipAddress: undefined,
									userAgent: undefined,
									paymentRegistry: context.paymentRegistry,
								},
							);
				return { ...created, approvalEvent: approval?.event ?? null };
			},
			{ requireTransaction: true },
		);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) return;
		throw error;
	}
	if (held === null) return;
	context.logger?.warn(
		"Kept a late checkout payment as a PENDING refund for the merchant: its customer no longer exists and the provider sends no refunds",
		{ paymentIntentId: paymentIntent.id, refundId: held.refund.id },
	);
	await emitAutomaticRefundCreated(context, held, input.metadata);
	await runPostCommitEffects(
		{ context },
		{
			event: held.approvalEvent,
			scope: "refund.transfer.approval_requested",
		},
	);
};

const refundCheckoutPayment = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntentId: string,
	session: CheckoutSessionResponse,
	refund: { reason: RefundReason; description: string },
	options: { apiVersion: string; requestId: string; providerAccountId: string },
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		stripPrefix(paymentIntentId),
	);
	if (paymentIntent?.status !== PaymentIntentStatus.SUCCEEDED) return;
	const existing = await internalAdapter.findRefundByIdempotencyKey(
		automaticRefundIdempotencyKey(paymentIntent.id),
	);
	if (existing) {
		await resumeAutomaticRefund(
			context,
			internalAdapter,
			paymentIntent.id,
			options.providerAccountId,
		);
		return;
	}

	let created: { refund: RefundResponse; event: EventResponse } | null;
	try {
		created = await runWithTransaction(
			adapter,
			async () => {
				await lockCustomer(adapter, paymentIntent.customer_id);
				await internalAdapter.lockPaymentIntent(paymentIntent.id);
				const remaining = await creditableOnPayment(
					internalAdapter,
					adapter,
					paymentIntent,
				);
				if (remaining <= 0) return null;
				return createAutomaticRefund(internalAdapter, paymentIntent, {
					apiVersion: options.apiVersion,
					requestId: options.requestId,
					amount: remaining,
					reason: refund.reason,
					description: refund.description,
					metadata: {
						checkout_session_id: session.id,
						checkout_session_status: session.status,
					},
				});
			},
			{ requireTransaction: true },
		);
	} catch (error) {
		if (isUniqueConstraintViolation(error)) {
			await resumeAutomaticRefund(
				context,
				internalAdapter,
				paymentIntent.id,
				options.providerAccountId,
			);
			return;
		}
		throw error;
	}
	if (created === null) return;
	await runAutomaticRefundEffects(context, created, options.providerAccountId, {
		checkout_session_id: session.id,
	});
};

type LateCheckoutOptions = {
	apiVersion: string;
	requestId: string;
	providerAccountId: string;
	provider?: string;
	refundMode?: "provider" | "recorded" | "none";
};

const returnLateCheckoutPayment = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntentId: string,
	session: CheckoutSessionResponse,
	late: {
		refundReason: RefundReason;
		creditKind: LateCheckoutCreditKind;
		description: string;
	},
	options: LateCheckoutOptions,
) => {
	const currentIntent = await internalAdapter.findPaymentIntentById(
		stripPrefix(paymentIntentId),
	);
	if (currentIntent?.status !== PaymentIntentStatus.SUCCEEDED) return;

	let refundMode = options.refundMode;
	if (!refundMode) {
		const provider =
			options.provider ??
			(await providerOfIntent(internalAdapter, currentIntent.id));
		if (
			provider &&
			context.paymentRegistry?.has(
				provider,
				currentIntent.test_clock_id ?? null,
			)
		) {
			refundMode = context.paymentRegistry
				.adapter(provider, currentIntent.test_clock_id ?? null)
				.describe().refunds;
		} else {
			refundMode = "provider";
		}
	}

	if (refundMode === "recorded" || refundMode === "none") {
		if (currentIntent.amount <= 0) return;
		const metadata = {
			checkout_session_id: session.id,
			checkout_session_status: session.status,
		};
		const creditKey = lateCheckoutCreditKey(late.creditKind, currentIntent.id);
		try {
			const movement = await runWithTransaction(
				adapter,
				async () => {
					await lockCustomer(adapter, currentIntent.customer_id);
					await internalAdapter.lockPaymentIntent(currentIntent.id);
					const remaining = await creditableOnPayment(
						internalAdapter,
						adapter,
						currentIntent,
					);
					if (remaining <= 0) return null;
					return creditBalance(
						internalAdapter,
						adapter,
						{
							customerId: currentIntent.customer_id,
							type: "ADJUSTMENT",
							amount: remaining,
							currency: currentIntent.currency,
							tax: await lateCreditTax(
								internalAdapter,
								adapter,
								currentIntent.id,
								remaining,
							),
							paymentIntentId: currentIntent.id,
							idempotencyKey: creditKey,
							description: `Customer balance credit: ${late.description}`,
							metadata,
						},
						{
							apiVersion: options.apiVersion,
							requestId: options.requestId,
						},
					);
				},
				{ requireTransaction: true },
			);
			if (movement?.event) {
				await runCustomerBalanceEffects(context, { event: movement.event });
			}
		} catch (error) {
			if (
				!(error instanceof ApiError) ||
				error.errorCode !== "CUSTOMER_NOT_FOUND"
			) {
				throw error;
			}
			await holdRefundForMerchant(context, internalAdapter, adapter, {
				paymentIntent: currentIntent,
				creditKey,
				refundMode,
				reason: late.refundReason,
				description: `Refund awaiting the merchant: ${late.description}, and its customer no longer exists`,
				metadata,
				options,
			});
		}
		return;
	}

	await refundCheckoutPayment(
		context,
		internalAdapter,
		adapter,
		currentIntent.id,
		session,
		{
			reason: late.refundReason,
			description: `Automatic refund: ${late.description}`,
		},
		options,
	);
};

export const refundPaymentForExpiredCheckoutSession = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	session: CheckoutSessionResponse,
	options: LateCheckoutOptions,
) => {
	if (!session.payment_intent_id) return;
	await returnLateCheckoutPayment(
		context,
		internalAdapter,
		adapter,
		session.payment_intent_id,
		session,
		{
			refundReason: RefundReason.OTHER,
			creditKind: "expired_checkout",
			description: `checkout session ${session.id} had expired when this payment succeeded`,
		},
		options,
	);
};

const checkoutSessionMetadataSchema = z
	.looseObject({
		checkout_session_id: z.string().min(1).optional(),
		cancellation_reason: z.string().min(1).optional(),
	})
	.catch({});

export const findSupersededCheckoutSessionForIntent = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findCheckoutSessionById" | "findCheckoutSessionInternalMetadata"
	>,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "metadata">,
): Promise<CheckoutSessionResponse | null> => {
	const parsed = checkoutSessionMetadataSchema.parse(
		paymentIntent.metadata ?? {},
	);
	if (!parsed.checkout_session_id) return null;
	const sessionId = stripPrefix(parsed.checkout_session_id);
	if (!z.uuid().safeParse(sessionId).success) return null;
	const session = await internalAdapter.findCheckoutSessionById(sessionId);
	if (!session) return null;
	const internalMetadata =
		await internalAdapter.findCheckoutSessionInternalMetadata(sessionId);
	if (
		!supersededCheckoutPaymentIntent(internalMetadata, paymentIntent.id) &&
		parsed.cancellation_reason !== "currency_switched"
	) {
		return null;
	}
	return session;
};

export const refundPaymentForSupersededCheckoutSession = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "metadata">,
	options: LateCheckoutOptions,
) => {
	const session = await findSupersededCheckoutSessionForIntent(
		internalAdapter,
		paymentIntent,
	);
	if (!session) return;
	await returnLateCheckoutPayment(
		context,
		internalAdapter,
		adapter,
		paymentIntent.id,
		session,
		{
			refundReason: RefundReason.DUPLICATE,
			creditKind: "superseded_checkout",
			description: `checkout session ${session.id} had moved to another payment attempt when this payment succeeded`,
		},
		options,
	);
};

export const returnLateCheckoutPaymentForIntent = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "metadata">,
	options: LateCheckoutOptions,
) => {
	if (
		!checkoutSessionMetadataSchema.parse(paymentIntent.metadata ?? {})
			.checkout_session_id
	) {
		return;
	}
	const session = await internalAdapter.findCheckoutSessionByPaymentIntentId(
		stripPrefix(paymentIntent.id),
	);
	if (!session) {
		await refundPaymentForSupersededCheckoutSession(
			context,
			internalAdapter,
			adapter,
			paymentIntent,
			options,
		);
		return;
	}
	if (
		session.status === CheckoutSessionStatus.EXPIRED &&
		session.mode !== CheckoutSessionMode.SUBSCRIPTION
	) {
		await refundPaymentForExpiredCheckoutSession(
			context,
			internalAdapter,
			adapter,
			session,
			options,
		);
	}
};

const resumeRefundByIdempotencyKey = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	idempotencyKey: string,
	providerAccountId: string,
) => {
	const refund =
		await internalAdapter.findRefundByIdempotencyKey(idempotencyKey);
	if (refund?.status !== RefundStatus.PROCESSING || refund.provider_reference) {
		return;
	}
	const metadata = refund.provider_metadata;
	if (
		metadata &&
		typeof metadata === "object" &&
		"awaiting_receipt" in metadata &&
		metadata.awaiting_receipt === true
	) {
		return;
	}
	await queueAutomaticRefund(context, refund, providerAccountId);
};

export const resumeAutomaticRefund = (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	providerAccountId: string,
) =>
	resumeRefundByIdempotencyKey(
		context,
		internalAdapter,
		automaticRefundIdempotencyKey(paymentIntentId),
		providerAccountId,
	);

export const resumeReceiptRefund = (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	receiptNumber: string,
	providerAccountId: string,
) =>
	resumeRefundByIdempotencyKey(
		context,
		internalAdapter,
		receiptRefundIdempotencyKey(receiptNumber),
		providerAccountId,
	);
