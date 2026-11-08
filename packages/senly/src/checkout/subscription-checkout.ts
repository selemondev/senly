import {
	AuditAction,
	type AuditActor,
	CollectionMethod,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	type FinalizedInvoice,
	finalizeSubscriptionDraftsInTransaction,
	runFinalizedInvoiceEffects,
} from "@/core/invoices/finalize-invoice";
import {
	applySucceededPaymentToInvoice,
	type InvoicePaymentOutcome,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import type {
	CheckoutSessionResponse,
	EventResponse,
	PaymentIntentResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export interface CheckoutSubscriptionStart {
	subscription: SubscriptionResponse;
	events: EventResponse[];
	finalized: FinalizedInvoice[];
	invoicePayment: InvoicePaymentOutcome;
}

export interface CheckoutSubscriptionWriter {
	apiVersion: string;
	requestId: string;
	actor: AuditActor;
}

export const startCheckoutSubscription = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: InternalAdapter,
	session: CheckoutSessionResponse,
	input: {
		phoneNumber: string;
		paymentIntent: PaymentIntentResponse | null;
		writer: CheckoutSubscriptionWriter;
	},
): Promise<CheckoutSubscriptionStart> => {
	const { writer } = input;
	const audit = {
		actor_type: writer.actor,
		api_version: writer.apiVersion,
		metadata: { request_id: writer.requestId },
	};
	const events: EventResponse[] = [];

	let paymentMethod = await internalAdapter.findPaymentMethodByCustomerPhone(
		stripPrefix(session.customer_id),
		input.phoneNumber,
	);
	if (!paymentMethod) {
		paymentMethod = await internalAdapter.createPaymentMethod({
			customer_id: session.customer_id,
			phone_number: input.phoneNumber,
			provider: PaymentProviders.DARAJA,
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

	const created = await internalAdapter.createSubscription({
		customer_id: session.customer_id,
		items: session.line_items.map((item) => ({
			price_id: item.price_id,
			quantity: item.quantity,
		})),
		payment_method_id: paymentMethod.id,
		discount_id: session.discount_id ?? undefined,
		trial_period_days: session.trial_period_days ?? undefined,
		cancel_at_period_end: false,
		collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
		metadata: { checkout_session_id: session.id },
	});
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
	await internalAdapter.updateCheckoutSession(stripPrefix(session.id), {
		subscription_id: stripPrefix(created.id),
	});

	const [firstInvoice] = (
		await internalAdapter.findPendingSubscriptionInvoices(
			stripPrefix(created.id),
		)
	).filter((invoice) => invoice.status === InvoiceStatus.DRAFT);

	if (firstInvoice && input.paymentIntent) {
		await internalAdapter.lockInvoiceWithOwners(stripPrefix(firstInvoice.id));
		for (const stray of await internalAdapter.findPaymentIntentsByInvoice(
			stripPrefix(firstInvoice.id),
		)) {
			if (stray.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION) continue;
			const canceled = await internalAdapter.updatePaymentIntentStatusIfCurrent(
				stripPrefix(stray.id),
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.CANCELED,
					metadata: {
						...stray.metadata,
						canceled_reason: "paid_by_checkout_session",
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
		await getAdapterOperations(adapter).update(
			"payment_intents",
			[{ field: "id", value: stripPrefix(input.paymentIntent.id) }],
			{
				invoice_id: stripPrefix(firstInvoice.id),
				subscription_id: stripPrefix(created.id),
			},
		);
	}

	const finalized = await finalizeSubscriptionDraftsInTransaction(
		internalAdapter,
		created.id,
		null,
		{
			apiVersion: writer.apiVersion,
			requestId: writer.requestId,
			audit: { actor_type: writer.actor, metadata: audit.metadata },
		},
	);

	let invoicePayment: InvoicePaymentOutcome = null;
	if (firstInvoice && input.paymentIntent) {
		const paymentIntent = await internalAdapter.findPaymentIntentById(
			input.paymentIntent.id,
		);
		if (!paymentIntent) {
			throw new Error(`Payment intent ${input.paymentIntent.id} not found`);
		}
		invoicePayment = await applySucceededPaymentToInvoice(
			internalAdapter,
			paymentIntent,
			{
				apiVersion: writer.apiVersion,
				requestId: writer.requestId,
				refundUnapplied: true,
			},
		);
	}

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
		invoicePayment,
	};
};

export const runCheckoutSubscriptionEffects = async (
	context: PaymentContext & { requestId?: string },
	start: CheckoutSubscriptionStart,
	providerAccountId: string | null,
) => {
	for (const event of start.events) {
		await enqueueWebhookDeliveriesForEvent(event, context);
	}
	await runFinalizedInvoiceEffects(context, start.finalized);
	if (providerAccountId) {
		await runInvoicePaymentEffects(
			context,
			start.invoicePayment,
			providerAccountId,
		);
	}
	const subscription = await context.internalAdapter.findSubscriptionById(
		start.subscription.id,
	);
	if (
		subscription &&
		(subscription.status === "ACTIVE" || subscription.status === "TRIALING")
	) {
		await grantBenefitsForPurchase(context, {
			customerId: subscription.customer_id,
			productIds: [
				...new Set(subscription.items.map((item) => item.price.product_id)),
			],
			subscriptionId: subscription.id,
		});
	}
};
