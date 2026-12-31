import { createLogContext, type LogFieldInput } from "@senly/logger";
import {
	BenefitGrantStatus,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

import { queueAfterTransactionHook } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { USAGE_ALERT_HOOK } from "@/core/notifications/usage-alert";
import type { EventResponse, InvoiceResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PluginHookDeliveryRecord,
} from "@/core/types/context";

import { usesEventDelivery } from "./collect";
import type { ResolvedSenlyPlugin } from "./link";
import {
	DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
	dispatchPluginLifecycleHook,
	runPluginLifecycleHook,
} from "./run";
import type { SenlyAnyPlugin } from "./types";
import {
	enqueueUsageAlerts,
	recordUsageAlerts,
	usageAlertChannels,
} from "./usage-alerts";

type HookName = keyof NonNullable<SenlyAnyPlugin["hooks"]>;
type HookEvent<Name extends HookName> = Parameters<
	NonNullable<NonNullable<SenlyAnyPlugin["hooks"]>[Name]>
>[0];

export type LifecycleRecordReader = Pick<
	InternalAdapter,
	| "findBenefitGrantById"
	| "findBenefitById"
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

const benefitNotification = (
	grantId: string,
	granted: boolean,
): LifecycleNotification => ({
	name: granted ? "onBenefitGranted" : "onBenefitRevoked",
	load: async (records) => {
		const grant = await records.findBenefitGrantById(grantId);
		const expected = granted
			? BenefitGrantStatus.GRANTED
			: BenefitGrantStatus.REVOKED;
		if (!grant || grant.status !== expected) return null;
		const benefit = await records.findBenefitById(grant.benefit_id);
		return {
			benefitGrantId: grant.id,
			benefitId: grant.benefit_id,
			customerId: grant.customer_id,
			benefitType: benefit?.type ?? "",
			subscriptionId: grant.subscription_id,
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
		case EventsEnum.BENEFIT_GRANT_GRANTED:
			return benefitNotification(objectId, true);
		case EventsEnum.BENEFIT_GRANT_REVOKED:
			return benefitNotification(objectId, false);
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
			// SAFETY: payment_intent.updated events carry `{ payment_intent: { status } }` in `data`.
			const data = event.data as
				| { payment_intent?: { status?: string } }
				| null
				| undefined;
			return data?.payment_intent?.status === PaymentIntentStatus.SUCCEEDED
				? fixed("onPaymentSucceeded", { paymentIntentId: objectId })
				: null;
		}
		default:
			return null;
	}
};

type LifecycleEvent = Pick<EventResponse, "type" | "object_id"> &
	Partial<Pick<EventResponse, "data">>;

export type PluginHookDeliveryStore = Pick<
	InternalAdapter,
	| "createPluginHookDeliveries"
	| "claimPluginHookDelivery"
	| "completePluginHookDelivery"
	| "failPluginHookDelivery"
	| "listPendingPluginHookDeliveries"
	| "findEventById"
>;

type LifecycleStore = LifecycleRecordReader & PluginHookDeliveryStore;

const REPLAY_PAGE_SIZE = 100;
const LEASE_MARGIN_MS = 30_000;

const hookedPlugins = (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	name: HookName,
): ResolvedSenlyPlugin[] =>
	(plugins ?? []).filter(
		({ plugin }) => plugin.hooks?.[name] && usesEventDelivery(plugin, name),
	);

export const pluginsHandleEvent = (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	event: LifecycleEvent,
): boolean => {
	if (event.type === EventsEnum.METER_THRESHOLD_REACHED)
		return plugins?.some(({ plugin }) => !!plugin.usageAlert) ?? false;
	const notification = lifecycleNotificationForEvent(event);
	return (
		notification !== null &&
		hookedPlugins(plugins, notification.name).length > 0
	);
};

// STRUCTURAL: normalizes arbitrary thrown values from catch blocks for lifecycle failure logging.
const logFailure = (action: string, error: unknown, details: LogFieldInput) => {
	createLogContext({ domain: "plugin", action, outcome: "failed" }).error(
		error instanceof Error ? error : String(error),
		details,
	);
};

const settle = async (
	store: PluginHookDeliveryStore,
	delivery: PluginHookDeliveryRecord,
	error: string | null,
): Promise<void> => {
	try {
		if (error === null) await store.completePluginHookDelivery(delivery.id);
		else await store.failPluginHookDelivery(delivery.id, error);
	} catch (cause) {
		logFailure("lifecycle.settle", cause, {
			hook: delivery.hook,
			plugin_id: delivery.plugin_id,
			event_id: delivery.event_id,
		});
	}
};

const deliverRecorded = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: LifecycleStore,
	notification: LifecycleNotification,
	deliveries: readonly PluginHookDeliveryRecord[],
	objectId: string | null | undefined,
): Promise<void> => {
	let payload: HookEvent<typeof notification.name> | null | undefined;
	for (const delivery of deliveries) {
		const entry = plugins?.find(
			(candidate) => candidate.id === delivery.plugin_id,
		);
		if (!entry?.plugin.hooks?.[notification.name]) {
			await settle(
				store,
				delivery,
				`Plugin '${delivery.plugin_id}' no longer registers '${delivery.hook}'.`,
			);
			continue;
		}
		if (!(await store.claimPluginHookDelivery(delivery))) continue;
		if (payload === undefined) {
			try {
				payload = await notification.load(store);
			} catch (error) {
				logFailure("lifecycle.load", error, {
					hook: notification.name,
					object_id: objectId,
				});
				return;
			}
		}
		if (!payload) {
			await settle(
				store,
				delivery,
				notification.name === "onBenefitGranted" ||
					notification.name === "onBenefitRevoked"
					? null
					: "The record for this hook no longer exists.",
			);
			continue;
		}
		const outcome = await runPluginLifecycleHook(
			entry,
			notification.name,
			// SAFETY: `load` and `name` come from the same notification, so the payload fits this hook.
			payload as never,
		);
		await settle(
			store,
			delivery,
			outcome.status === "completed" ? null : outcome.error,
		);
	}
};

let deliveryChain: Promise<void> = Promise.resolve();

// One chain per process keeps hooks in commit order; a slow hook delays later ones until pluginHookTimeoutMs passes.
const enqueueDelivery = (deliver: () => Promise<void>): Promise<void> => {
	const guarded = async () => {
		try {
			await deliver();
		} catch (error) {
			logFailure("lifecycle.deliver", error, {});
		}
	};
	const run = deliveryChain.then(guarded, guarded);
	deliveryChain = run;
	return run;
};

export const queuePluginLifecycleHookForEvent = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: LifecycleStore,
	event: LifecycleEvent & Pick<EventResponse, "id">,
): Promise<void> => {
	if (event.type === EventsEnum.METER_THRESHOLD_REACHED)
		return recordUsageAlerts(plugins, store, event);
	const notification = lifecycleNotificationForEvent(event);
	if (!notification) return;
	const hooked = hookedPlugins(plugins, notification.name);
	if (hooked.length === 0) return;

	const deliveries = await store.createPluginHookDeliveries(
		event.id,
		hooked.map((entry) => ({ plugin_id: entry.id, hook: notification.name })),
	);

	await queueAfterTransactionHook(async () => {
		setImmediate(() => {
			void enqueueDelivery(() =>
				deliverRecorded(
					plugins,
					store,
					notification,
					deliveries,
					event.object_id,
				),
			);
		});
	});
};

const hookLeaseMs = (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
): number =>
	Math.max(
		DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
		...(plugins ?? []).map(
			(entry) => entry.hookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
		),
	) + LEASE_MARGIN_MS;

const replayEvent = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: LifecycleStore,
	eventId: string,
	deliveries: readonly PluginHookDeliveryRecord[],
): Promise<void> => {
	const event = await store.findEventById(eventId);
	const notification = event ? lifecycleNotificationForEvent(event) : null;
	if (!event || !notification) {
		for (const delivery of deliveries) {
			await settle(
				store,
				delivery,
				"The event no longer maps to a plugin hook.",
			);
		}
		return;
	}
	await enqueueDelivery(() =>
		deliverRecorded(plugins, store, notification, deliveries, event.object_id),
	);
};

export const replayPluginHookDeliveries = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: LifecycleStore,
	usageAlertsBefore?: Date,
): Promise<number> => {
	const channels = usageAlertChannels(plugins);
	const staleBefore = new Date(
		realClock.now().getTime() - hookLeaseMs(plugins),
	);
	let replayed = 0;
	let after: string | undefined;
	for (;;) {
		const page = await store.listPendingPluginHookDeliveries({
			after,
			limit: REPLAY_PAGE_SIZE,
			usageAlertsBefore,
		});
		const alerts: PluginHookDeliveryRecord[] = [];
		const byEvent = new Map<string, PluginHookDeliveryRecord[]>();
		for (const delivery of page) {
			if (delivery.claimed_at && delivery.claimed_at >= staleBefore) continue;
			if (delivery.hook === USAGE_ALERT_HOOK) {
				alerts.push(delivery);
				continue;
			}
			const group = byEvent.get(delivery.event_id);
			if (group) group.push(delivery);
			else byEvent.set(delivery.event_id, [delivery]);
		}
		if (alerts.length) {
			await enqueueUsageAlerts(channels, store, alerts);
			replayed += alerts.length;
		}
		for (const [eventId, deliveries] of byEvent) {
			await replayEvent(plugins, store, eventId, deliveries);
			replayed += deliveries.length;
		}
		const last = page.at(-1);
		if (page.length < REPLAY_PAGE_SIZE || !last) return replayed;
		after = last.id;
	}
};

export const startPluginHookReplay = (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: LifecycleStore,
): (() => void) => {
	if (
		!plugins?.some(
			(entry) =>
				entry.plugin.usageAlert ||
				Object.keys(entry.plugin.hooks ?? {}).length > 0,
		)
	) {
		return () => {};
	}
	const recoverAlerts = usageAlertChannels(plugins).size > 0;
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const pass = async (phase: "startup" | "expired" | "alerts") => {
		try {
			const cutoff =
				phase === "alerts"
					? new Date(realClock.now().getTime() - LEASE_MARGIN_MS)
					: undefined;
			await replayPluginHookDeliveries(plugins, store, cutoff);
		} catch (error) {
			logFailure("lifecycle.replay", error, {});
		}
		if (stopped || (phase !== "startup" && !recoverAlerts)) return;
		timer = setTimeout(
			() => void pass(phase === "startup" ? "expired" : "alerts"),
			phase === "startup" ? hookLeaseMs(plugins) : LEASE_MARGIN_MS,
		);
		timer.unref();
	};
	void pass("startup");
	return () => {
		stopped = true;
		clearTimeout(timer);
	};
};
