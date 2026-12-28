import { ApiError } from "@senly/errors";
import {
	AuditAction,
	type AuditActor,
	CheckoutSessionStatus,
	CollectionMethod,
	type Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	parseCurrency,
	SubscriptionStatus,
} from "@senly/shared";
import * as z from "zod";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import {
	readCheckoutDaysUntilDue,
	readTrackedDiscountRedemptionIds,
} from "@/core/checkout/alternate-currencies";
import { claimCheckoutDiscount } from "@/core/checkout/session-discount";
import { now } from "@/core/context/clock";
import { DEFAULT_DUE_DAYS } from "@/core/db/adapters/internal/adapter-constants";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { sameDiscountStack } from "@/core/discounts/stored-stack";
import {
	type FinalizedInvoice,
	finalizeSubscriptionDraftsInTransaction,
	runFinalizedInvoiceEffects,
} from "@/core/invoices/finalize-invoice";
import {
	runVoidedInvoiceEffects,
	type VoidedInvoice,
	type VoidInvoiceWriter,
	voidSubscriptionInvoicesInTransaction,
} from "@/core/invoices/void-invoice";
import { phonePayer } from "@/core/payments/payer-identifier";
import type { PaymentRoute } from "@/core/payments/payment-method-router";
import { promptProvider } from "@/core/providers/catalog";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import type {
	CheckoutSessionResponse,
	EventResponse,
	InvoiceResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { SUBSCRIPTION_EXPIRE_SOURCES } from "@/core/subscriptions/lifecycle";
import type {
	InternalAdapter,
	PaymentContext,
	SubscriptionCreateInput,
} from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export const STRAY_PAYMENT_INTENT_CANCELABLE_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
];

export interface CheckoutSubscriptionStart {
	subscription: SubscriptionResponse;
	events: EventResponse[];
	finalized: FinalizedInvoice[];
}

export interface CheckoutSubscriptionWriter {
	apiVersion: string;
	requestId: string;
	actor: AuditActor;
}

export class CheckoutSubscriptionSuperseded extends Error {}

// STRUCTURAL: normalizes unknown thrown values from catch blocks into an ApiError.
const subscriptionRefusal = (error: unknown): ApiError =>
	error instanceof ApiError
		? error
		: new ApiError(
				error instanceof Error
					? error.message
					: "The subscription for this checkout session cannot start.",
				"CHECKOUT_SUBSCRIPTION_NOT_STARTABLE",
				409,
			);

export const startCheckoutSubscription = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: InternalAdapter,
	session: CheckoutSessionResponse,
	input: {
		phoneNumber: string;
		writer: CheckoutSubscriptionWriter;
		refuseUnchargeable: (
			amount: number,
			currency: Currency,
		) => Promise<PaymentRoute>;
	},
): Promise<CheckoutSubscriptionStart> => {
	const { writer } = input;
	const ops = getAdapterOperations(adapter);
	const audit = {
		actor_type: writer.actor,
		api_version: writer.apiVersion,
		metadata: { request_id: writer.requestId },
	};
	const events: EventResponse[] = [];

	await internalAdapter.lockCustomer(stripPrefix(session.customer_id));
	const currentSession = await internalAdapter.findCheckoutSessionById(
		session.id,
	);
	if (
		!currentSession ||
		currentSession.subscription_id ||
		currentSession.currency !== session.currency
	) {
		throw new CheckoutSubscriptionSuperseded();
	}
	const ownedRedemptionIds = readTrackedDiscountRedemptionIds(
		await internalAdapter.findCheckoutSessionInternalMetadata(
			stripPrefix(session.id),
		),
	);
	for (const entry of [...session.discounts].sort((a, b) =>
		stripPrefix(a.discount_id).localeCompare(stripPrefix(b.discount_id)),
	)) {
		if (
			!(await claimCheckoutDiscount(adapter, {
				discount_id: entry.discount_id,
				customer_id: session.customer_id,
				discount_code_id: entry.discount_code_id,
				owned_redemption_ids: ownedRedemptionIds,
			}))
		) {
			throw new ApiError(
				"A promotion code on this checkout session reached its redemption limit or is no longer valid.",
				"DISCOUNT_NOT_APPLICABLE",
				422,
				{ reason: "DISCOUNT_MAX_USES_REACHED" },
			);
		}
	}

	const supportsPushPrompt = currencySupportsPushPrompt(session.currency);
	let paymentMethodId: string | undefined;

	if (supportsPushPrompt) {
		if (!input.phoneNumber.trim()) {
			throw new ApiError(
				"A phone number is required to start this subscription checkout.",
				"PAYMENT_PAYER_INVALID",
				400,
			);
		}

		let paymentMethod = await internalAdapter.findPaymentMethodByCustomerPayer(
			stripPrefix(session.customer_id),
			phonePayer(input.phoneNumber),
		);
		if (!paymentMethod) {
			paymentMethod = await internalAdapter.createPaymentMethod({
				customer_id: session.customer_id,
				payer: phonePayer(input.phoneNumber),
				provider: promptProvider(session.currency),
				metadata: { checkout_session_id: session.id },
			});
			events.push(
				await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_METHOD_CREATED,
					data: { payment_method: paymentMethod },
					object_type: "payment_method",
					object_id: paymentMethod.id,
					api_version: writer.apiVersion,
					request_id: writer.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_METHOD_CREATED,
						paymentMethod.id,
					),
				}),
			);
			await internalAdapter.createAuditLog({
				action: AuditAction.CREATE,
				object_type: "payment_method",
				object_id: paymentMethod.id,
				changes: { after: paymentMethod },
				...audit,
			});
		}
		paymentMethodId = paymentMethod.id;
	}

	const createInput: SubscriptionCreateInput = {
		customer_id: session.customer_id,
		currency: session.currency,
		items: session.line_items.map((item) => ({
			price_id: item.price_id,
			quantity: item.quantity,
		})),
		discounts: session.discounts.map((entry) => ({
			discount_id: entry.discount_id,
		})),
		trial_period_days: session.trial_period_days ?? undefined,
		cancel_at_period_end: false,
		collection_method: CollectionMethod.SEND_INVOICE,
		metadata: { checkout_session_id: session.id },
	};
	if (paymentMethodId !== undefined) {
		createInput.payment_method_id = paymentMethodId;
	} else {
		const sessionDaysUntilDue = readCheckoutDaysUntilDue(
			await internalAdapter.findCheckoutSessionInternalMetadata(
				stripPrefix(session.id),
			),
		);
		createInput.days_until_due = sessionDaysUntilDue ?? DEFAULT_DUE_DAYS;
	}

	let created: SubscriptionResponse;
	try {
		created = await internalAdapter.createSubscription(createInput);
	} catch (error) {
		throw subscriptionRefusal(error);
	}
	events.push(
		await internalAdapter.createEvent({
			type: EventsEnum.SUBSCRIPTION_CREATED,
			data: { subscription: created },
			object_type: "subscription",
			object_id: created.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.SUBSCRIPTION_CREATED,
				created.id,
			),
		}),
	);
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		object_type: "subscription",
		object_id: created.id,
		changes: { after: created },
		...audit,
	});

	for (const entry of session.discounts) {
		if (!entry.discount_code_id) continue;
		await ops.update(
			"discount_redemptions",
			[
				{ field: "subscription_id", value: stripPrefix(created.id) },
				{ field: "discount_id", value: stripPrefix(entry.discount_id) },
				{ field: "discount_code_id", value: null },
			],
			{ discount_code_id: stripPrefix(entry.discount_code_id) },
		);
	}

	const linked = await ops.update(
		"checkout_sessions",
		[
			{ field: "id", value: stripPrefix(session.id) },
			{ field: "status", value: CheckoutSessionStatus.OPEN },
			{ field: "currency", value: session.currency },
			{ field: "subscription_id", value: null },
			{
				field: "payment_intent_id",
				value: session.payment_intent_id
					? stripPrefix(session.payment_intent_id)
					: null,
			},
			{
				field: "discount_id",
				value: session.discount_id ? stripPrefix(session.discount_id) : null,
			},
		],
		{ subscription_id: stripPrefix(created.id) },
	);
	if (
		!linked ||
		!sameDiscountStack(
			linked,
			session.discounts.map((entry) => entry.discount_id),
		)
	) {
		throw new CheckoutSubscriptionSuperseded();
	}

	const [firstDraft] = (
		await internalAdapter.findPendingSubscriptionInvoices(
			stripPrefix(created.id),
		)
	).filter((invoice) => invoice.status === InvoiceStatus.DRAFT);
	if (firstDraft) {
		if (supportsPushPrompt && firstDraft.amount_due > 0) {
			await input.refuseUnchargeable(
				firstDraft.amount_due,
				parseCurrency(firstDraft.currency),
			);
		}
		await internalAdapter.lockInvoiceWithOwners(stripPrefix(firstDraft.id));
		for (const stray of await internalAdapter.findPaymentIntentsByInvoice(
			stripPrefix(firstDraft.id),
		)) {
			if (stray.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION) continue;
			const canceled = await internalAdapter.updatePaymentIntentStatusIfCurrent(
				stripPrefix(stray.id),
				STRAY_PAYMENT_INTENT_CANCELABLE_STATUSES,
				{
					status: PaymentIntentStatus.CANCELED,
					canceled_at: now(),
					metadata: {
						...stray.metadata,
						canceled_reason: "collected_by_checkout_session",
						checkout_session_id: session.id,
					},
				},
			);
			if (!canceled) continue;
			events.push(
				await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_CANCELED,
					data: { payment_intent: canceled },
					object_type: "payment_intent",
					object_id: canceled.id,
					api_version: writer.apiVersion,
					request_id: writer.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_CANCELED,
						canceled.id,
					),
				}),
			);
		}
	}

	const finalized = (
		await finalizeSubscriptionDraftsInTransaction(
			internalAdapter,
			created.id,
			null,
			{
				apiVersion: writer.apiVersion,
				requestId: writer.requestId,
				audit: { actor_type: writer.actor, metadata: audit.metadata },
			},
		)
	).map((entry) => ({ ...entry, autoCharge: false }));

	await emitCustomerStateChanged(
		{
			internalAdapter,
			version: writer.apiVersion,
			requestId: writer.requestId,
		},
		session.customer_id,
	);

	return {
		subscription:
			(await internalAdapter.findSubscriptionById(created.id)) ?? created,
		events,
		finalized,
	};
};

export const findCheckoutSubscriptionInvoiceDue = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
): Promise<InvoiceResponse | null> => {
	const open = (
		await internalAdapter.findPendingSubscriptionInvoices(
			stripPrefix(subscriptionId),
		)
	).find(
		(invoice) =>
			invoice.status === InvoiceStatus.OPEN && invoice.amount_due > 0,
	);
	if (!open) return null;
	await internalAdapter.lockInvoiceWithOwners(stripPrefix(open.id));
	const current = await internalAdapter.findInvoiceById(open.id);
	return current?.status === InvoiceStatus.OPEN && current.amount_due > 0
		? current
		: null;
};

export const runCheckoutSubscriptionEffects = async (
	context: PaymentContext & { requestId?: string },
	start: CheckoutSubscriptionStart,
) => {
	for (const event of start.events) {
		await enqueueWebhookDeliveriesForEvent(event, context);
	}
	await runFinalizedInvoiceEffects(context, start.finalized);
};

export const grantCheckoutSubscriptionBenefits = async (
	context: PaymentContext & { requestId?: string },
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return;
	const subscription =
		await context.internalAdapter.findSubscriptionById(subscriptionId);
	if (
		!subscription ||
		(subscription.status !== "ACTIVE" && subscription.status !== "TRIALING")
	) {
		return;
	}
	await grantBenefitsForPurchase(context, {
		customerId: subscription.customer_id,
		productIds: [
			...new Set(subscription.items.map((item) => item.price.product_id)),
		],
		subscriptionId: subscription.id,
	});
};

export const isCheckoutCollectingInvoice = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
): Promise<boolean> => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return (
		subscription?.status === SubscriptionStatus.INCOMPLETE &&
		z.string().safeParse(subscription.metadata?.checkout_session_id).success
	);
};

export interface AbandonedCheckoutSubscription {
	subscription: SubscriptionResponse;
	event: EventResponse;
	voided: VoidedInvoice[];
}

export const abandonCheckoutSubscriptionInTransaction = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	writer: VoidInvoiceWriter,
): Promise<AbandonedCheckoutSubscription | null> => {
	const id = stripPrefix(subscriptionId);
	await internalAdapter.lockSubscription(id);
	const after = await internalAdapter.updateSubscriptionStatus(
		id,
		{
			status: SubscriptionStatus.INCOMPLETE_EXPIRED,
			ended_at: Math.floor(now().getTime() / 1000),
		},
		SUBSCRIPTION_EXPIRE_SOURCES,
	);
	if (!after) return null;
	await emitCustomerStateChanged(
		{
			internalAdapter,
			version: writer.apiVersion,
			requestId: writer.requestId ?? undefined,
		},
		after.customer_id,
	);
	const voided = await voidSubscriptionInvoicesInTransaction(
		internalAdapter,
		id,
		writer,
	);
	const event = await internalAdapter.createEvent({
		type: EventsEnum.SUBSCRIPTION_UPDATED,
		data: {
			subscription: after,
			previous_attributes: { status: SubscriptionStatus.INCOMPLETE },
		},
		object_type: "subscription",
		object_id: id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.SUBSCRIPTION_UPDATED,
			`${id}:incomplete_expired`,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		object_type: "subscription",
		object_id: id,
		changes: {
			before: { status: SubscriptionStatus.INCOMPLETE },
			after: { status: after.status, ended_at: after.ended_at },
		},
		api_version: writer.apiVersion,
		...writer.audit,
	});
	return { subscription: after, event, voided };
};

export const runAbandonedCheckoutSubscriptionEffects = async (
	context: PaymentContext & { requestId?: string },
	abandoned: AbandonedCheckoutSubscription,
) => {
	await enqueueWebhookDeliveriesForEvent(abandoned.event, context);
	for (const voided of abandoned.voided) {
		await runVoidedInvoiceEffects(context, voided);
	}
};
