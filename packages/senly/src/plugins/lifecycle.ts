import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { queueAfterTransactionHook } from "@/core/context";
import type { EventResponse } from "@/core/schemas";

import type { ResolvedSenlyPlugin } from "./link";
import { dispatchPluginLifecycleHook } from "./run";
import type { SenlyAnyPlugin } from "./types";

type HookName = keyof NonNullable<SenlyAnyPlugin["hooks"]>;
type HookEvent<Name extends HookName> = Parameters<
	NonNullable<NonNullable<SenlyAnyPlugin["hooks"]>[Name]>
>[0];

type LifecycleNotification = {
	[Name in HookName]: { name: Name; event: HookEvent<Name> };
}[HookName];

export const queuePluginLifecycleHook = async <Name extends HookName>(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	name: Name,
	event: HookEvent<Name>,
): Promise<void> => {
	await queueAfterTransactionHook(() =>
		dispatchPluginLifecycleHook(plugins, name, event),
	);
};

const lifecycleNotificationForEvent = (
	event: Pick<EventResponse, "type" | "object_id"> &
		Partial<Pick<EventResponse, "data">>,
): LifecycleNotification | null => {
	const objectId = event.object_id;
	if (!objectId) return null;

	switch (event.type) {
		case EventsEnum.CUSTOMER_CREATED:
			return {
				name: "onCustomerCreated",
				event: { customerId: objectId },
			};
		case EventsEnum.SUBSCRIPTION_CREATED:
			return {
				name: "onSubscriptionCreated",
				event: { subscriptionId: objectId },
			};
		case EventsEnum.SUBSCRIPTION_UPDATED:
		case EventsEnum.SUBSCRIPTION_CANCELED:
		case EventsEnum.SUBSCRIPTION_PAUSED:
		case EventsEnum.SUBSCRIPTION_RESUMED:
			return {
				name: "onSubscriptionUpdated",
				event: { subscriptionId: objectId },
			};
		case EventsEnum.INVOICE_PAID:
			return {
				name: "onInvoicePaid",
				event: { invoiceId: objectId },
			};
		case EventsEnum.PAYMENT_INTENT_SUCCEEDED:
			return {
				name: "onPaymentSucceeded",
				event: { paymentIntentId: objectId },
			};
		case EventsEnum.PAYMENT_INTENT_UPDATED: {
			const paymentIntent = (
				event.data as
					| { payment_intent?: { status?: string } }
					| null
					| undefined
			)?.payment_intent;
			return paymentIntent?.status === PaymentIntentStatus.SUCCEEDED
				? {
						name: "onPaymentSucceeded",
						event: { paymentIntentId: objectId },
					}
				: null;
		}
		default:
			return null;
	}
};

export const queuePluginLifecycleHookForEvent = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	event: Pick<EventResponse, "type" | "object_id"> &
		Partial<Pick<EventResponse, "data">>,
): Promise<void> => {
	const notification = lifecycleNotificationForEvent(event);
	if (!notification) return;

	await queueAfterTransactionHook(() =>
		dispatchPluginLifecycleHook(
			plugins,
			notification.name,
			notification.event as never,
		),
	);
};
