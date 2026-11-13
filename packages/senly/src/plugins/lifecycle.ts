import { createLogContext } from "@senly/logger";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { queueAfterTransactionHook } from "@/core/context";
import type { EventResponse, InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

import type { ResolvedSenlyPlugin } from "./link";
import { dispatchPluginLifecycleHook } from "./run";
import type { SenlyAnyPlugin } from "./types";

type HookName = keyof NonNullable<SenlyAnyPlugin["hooks"]>;
type HookEvent<Name extends HookName> = Parameters<
	NonNullable<NonNullable<SenlyAnyPlugin["hooks"]>[Name]>
>[0];

export type LifecycleRecordReader = Pick<
	InternalAdapter,
	| "findInvoiceById"
	| "findCustomerById"
	| "findRefundById"
	| "findPaymentIntentById"
>;

type LifecycleNotification = {
	[Name in HookName]: {
		name: Name;
		load: (records: LifecycleRecordReader) => Promise<HookEvent<Name> | null>;
	};
}[HookName];

type InvoiceHookName =
	| "onInvoiceFinalized"
	| "onInvoicePaid"
	| "onInvoiceVoided";

export const queuePluginLifecycleHook = async <Name extends HookName>(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	name: Name,
	event: HookEvent<Name>,
): Promise<void> => {
	await queueAfterTransactionHook(() =>
		dispatchPluginLifecycleHook(plugins, name, event),
	);
};

const fixed = <Name extends HookName>(
	name: Name,
	event: HookEvent<Name>,
): LifecycleNotification =>
	// SAFETY: `event` is typed by `name`, which is the pairing the union describes.
	({ name, load: async () => event }) as LifecycleNotification;

const invoiceNotification = (
	name: InvoiceHookName,
	invoiceId: string,
	snapshot?: InvoiceResponse,
): LifecycleNotification => ({
	name,
	load: async (records) => {
		const invoice = snapshot ?? (await records.findInvoiceById(invoiceId));
		if (!invoice) return null;
		return {
			invoiceId: invoice.id,
			invoice,
			customer: await records.findCustomerById(invoice.customer_id),
		};
	},
});

const refundNotification = (refundId: string): LifecycleNotification => ({
	name: "onRefundSucceeded",
	load: async (records) => {
		const refund = await records.findRefundById(refundId);
		if (!refund) return null;
		const paymentIntent = await records.findPaymentIntentById(
			refund.payment_intent_id,
		);
		return {
			refundId: refund.id,
			refund,
			invoice: paymentIntent?.invoice_id
				? await records.findInvoiceById(paymentIntent.invoice_id)
				: null,
			customer: await records.findCustomerById(refund.customer_id),
		};
	},
});

const lifecycleNotificationForEvent = (
	event: Pick<EventResponse, "type" | "object_id"> &
		Partial<Pick<EventResponse, "data">>,
): LifecycleNotification | null => {
	const objectId = event.object_id;
	if (!objectId) return null;

	switch (event.type) {
		case EventsEnum.CUSTOMER_CREATED:
			return fixed("onCustomerCreated", { customerId: objectId });
		case EventsEnum.SUBSCRIPTION_CREATED:
			return fixed("onSubscriptionCreated", { subscriptionId: objectId });
		case EventsEnum.SUBSCRIPTION_UPDATED:
		case EventsEnum.SUBSCRIPTION_CANCELED:
		case EventsEnum.SUBSCRIPTION_PAUSED:
		case EventsEnum.SUBSCRIPTION_RESUMED:
			return fixed("onSubscriptionUpdated", { subscriptionId: objectId });
		case EventsEnum.INVOICE_FINALIZED:
			return invoiceNotification(
				"onInvoiceFinalized",
				objectId,
				// SAFETY: invoice.finalized events carry `{ invoice }`, the invoice as the transition left it.
				(event.data as { invoice?: InvoiceResponse } | null | undefined)
					?.invoice,
			);
		case EventsEnum.INVOICE_PAID:
			return invoiceNotification("onInvoicePaid", objectId);
		case EventsEnum.INVOICE_VOIDED:
			return invoiceNotification("onInvoiceVoided", objectId);
		case EventsEnum.REFUND_SUCCEEDED:
			return refundNotification(objectId);
		case EventsEnum.PAYMENT_INTENT_SUCCEEDED:
			return fixed("onPaymentSucceeded", { paymentIntentId: objectId });
		case EventsEnum.PAYMENT_INTENT_UPDATED: {
			const paymentIntent = (
				event.data as
					| { payment_intent?: { status?: string } }
					| null
					| undefined
			)?.payment_intent;
			return paymentIntent?.status === PaymentIntentStatus.SUCCEEDED
				? fixed("onPaymentSucceeded", { paymentIntentId: objectId })
				: null;
		}
		default:
			return null;
	}
};

const deliverLifecycleNotification = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	records: LifecycleRecordReader,
	notification: LifecycleNotification,
	objectId: string | null | undefined,
): Promise<void> => {
	let payload: HookEvent<typeof notification.name> | null;
	try {
		payload = await notification.load(records);
	} catch (error) {
		createLogContext({
			domain: "plugin",
			action: "lifecycle.load",
			outcome: "failed",
		}).error(error instanceof Error ? error : String(error), {
			hook: notification.name,
			object_id: objectId,
		});
		return;
	}
	if (!payload) return;
	await dispatchPluginLifecycleHook(
		plugins,
		notification.name,
		// SAFETY: `load` and `name` come from the same notification, so the payload fits this hook.
		payload as never,
	);
};

let deliveryChain: Promise<void> = Promise.resolve();

export const queuePluginLifecycleHookForEvent = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	records: LifecycleRecordReader,
	event: Pick<EventResponse, "type" | "object_id"> &
		Partial<Pick<EventResponse, "data">>,
): Promise<void> => {
	const notification = lifecycleNotificationForEvent(event);
	if (!notification) return;
	if (!plugins?.some((entry) => entry.plugin.hooks?.[notification.name])) {
		return;
	}

	// One chain per process keeps hooks in commit order; a slow hook delays later ones until pluginHookTimeoutMs passes.
	await queueAfterTransactionHook(async () => {
		setImmediate(() => {
			const deliver = () =>
				deliverLifecycleNotification(
					plugins,
					records,
					notification,
					event.object_id,
				);
			deliveryChain = deliveryChain.then(deliver, deliver);
		});
	});
};
