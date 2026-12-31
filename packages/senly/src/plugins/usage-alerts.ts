import { EventsEnum } from "@senly/shared";
import type { Job, Queue } from "bullmq";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import {
	queueAfterTransactionHook,
	runWithTransaction,
} from "@/core/context/transaction";
import {
	REJECTED_USAGE_ALERT,
	UNCONFIRMED_USAGE_ALERT,
	USAGE_ALERT_HOOK,
	usageAlertText,
} from "@/core/notifications/usage-alert";
import { delayedError, unrecoverableError } from "@/core/queue/bullmq";
import { eventDataSchemaByType } from "@/core/schemas";
import type {
	InternalAdapter,
	PluginHookDeliveryRecord,
} from "@/core/types/context";
import { effectiveThresholds } from "@/core/usage-alerts/thresholds";

import type { ResolvedSenlyPlugin } from "./link";
import { DEFAULT_PLUGIN_HOOK_TIMEOUT_MS, runsPastDeadline } from "./run";
import type {
	SenlyAnyPlugin,
	SenlyPluginContext,
	SenlyPluginLogger,
	SenlyUsageAlertNotification,
} from "./types";
import { RetryUsageAlert } from "./usage-alert-retry";

export const USAGE_ALERT_JOB = "senly.usage-alert";
const thresholdReached =
	eventDataSchemaByType[EventsEnum.METER_THRESHOLD_REACHED];
const jobData = z.object({ deliveryId: z.uuid() });
type Channels = Map<string, { queue: Queue; logger: SenlyPluginLogger }>;
type ChannelStore = Pick<
	InternalAdapter,
	"createPluginHookDeliveries" | "failPluginHookDelivery"
>;
type Handlers = {
	send: NonNullable<SenlyAnyPlugin["usageAlert"]>;
	cancel: SenlyAnyPlugin["usageAlertCancelled"];
};
type PreparedAlert =
	| { kind: "cancel"; idempotencyKey: string }
	| {
			kind: "send";
			notification: Omit<
				SenlyUsageAlertNotification,
				"signal" | "finalAttempt"
			>;
	  };

const deliveryKey = (deliveryId: string) => `usage-alert-${deliveryId}`;

export function usageAlertChannels(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
) {
	const channels: Channels = new Map();
	for (const { id, plugin, jobQueue, pluginContext } of plugins ?? []) {
		if (plugin.usageAlert && jobQueue)
			channels.set(id, { queue: jobQueue, logger: pluginContext.logger });
	}
	return channels;
}

export async function enqueueUsageAlerts(
	channels: Channels,
	store: Pick<ChannelStore, "failPluginHookDelivery">,
	deliveries: readonly PluginHookDeliveryRecord[],
) {
	await Promise.all(
		deliveries.map(async (delivery) => {
			const channel = channels.get(delivery.plugin_id);
			if (!channel) {
				await store.failPluginHookDelivery(
					delivery.id,
					"The usage alert channel is no longer available.",
				);
				return;
			}
			try {
				await channel.queue.add(
					USAGE_ALERT_JOB,
					{ deliveryId: delivery.id },
					{
						jobId: deliveryKey(delivery.id),
						...(delivery.scheduled_for && {
							delay: Math.max(
								0,
								delivery.scheduled_for.getTime() - realClock.now().getTime(),
							),
						}),
						priority: 1,
						attempts: 4,
						backoff: { type: "exponential", delay: 1000 },
						removeOnComplete: true,
						removeOnFail: true,
					},
				);
			} catch {
				channel.logger.error(
					"The usage alert remains pending. The queue did not confirm delivery.",
					{ deliveryId: delivery.id },
				);
			}
		}),
	);
}

export async function recordUsageAlerts(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	store: ChannelStore,
	event: { id: string; data?: unknown },
) {
	const channels = usageAlertChannels(plugins);
	if (!channels.size) return;
	const { usage_alert } = thresholdReached.parse(event.data);
	const selected = [...new Set(usage_alert.channels)].filter((id) =>
		channels.has(id),
	);
	if (!selected.length) return;
	const deliveries = await store.createPluginHookDeliveries(
		event.id,
		selected.map((plugin_id) => ({ plugin_id, hook: USAGE_ALERT_HOOK })),
	);
	await queueAfterTransactionHook(() =>
		enqueueUsageAlerts(channels, store, deliveries),
	);
}

async function prepareUsageAlert(
	ctx: SenlyPluginContext,
	deliveryId: string,
): Promise<PreparedAlert | null> {
	const store = ctx.internalAdapter;
	const eventId = await store.reserveUsageAlertDelivery(
		deliveryId,
		ctx.pluginId,
	);
	if (!eventId) return null;
	const idempotencyKey = deliveryKey(deliveryId);
	const event = await store.findEventById(eventId);
	if (
		!event ||
		event.redacted_at !== null ||
		event.type !== EventsEnum.METER_THRESHOLD_REACHED
	) {
		return { kind: "cancel", idempotencyKey };
	}
	const parsed = thresholdReached.safeParse(event.data);
	if (!parsed.success) {
		ctx.logger.error("Invalid usage alert event.", { deliveryId });
		return null;
	}
	const data = parsed.data;
	const original = data.usage_alert;
	const current = await store.findUsageAlertById(original.id);
	if (
		!original.channels.includes(ctx.pluginId) ||
		current?.customer_id !== original.customer_id ||
		!current.channels.includes(ctx.pluginId) ||
		(await store.findCustomerStateVersion(original.customer_id)) === null
	) {
		return { kind: "cancel", idempotencyKey };
	}
	const meter = original.meter_id
		? await store.findMeterById(original.meter_id)
		: null;
	const notification = {
		customerId: original.customer_id,
		usageAlertId: original.id,
		meter: { id: original.meter_id, name: meter?.name ?? null },
		usage: data.usage,
		limit: data.limit,
		threshold: data.threshold,
		blocked: data.blocked,
		idempotencyKey,
	};
	const text = usageAlertText({
		...notification,
		multipleThresholds: effectiveThresholds(original).length > 1,
	});
	return { kind: "send", notification: { ...notification, text } };
}

export async function deliverUsageAlert(
	ctx: SenlyPluginContext,
	handlers: Handlers,
	job: Job<unknown>,
	token: string | undefined,
) {
	const payload = jobData.safeParse(job.data);
	if (!payload.success)
		throw unrecoverableError("Invalid usage alert delivery ID.");
	const { deliveryId } = payload.data;
	const prepared = await runWithTransaction(ctx.adapter, () =>
		prepareUsageAlert(ctx, deliveryId),
	);
	if (!prepared) return;
	const controller = new AbortController();
	const finalAttempt = job.attemptsStarted >= (job.opts.attempts ?? 1);
	try {
		const timedOut = await runsPastDeadline(
			() =>
				prepared.kind === "cancel"
					? handlers.cancel?.(prepared.idempotencyKey, ctx)
					: handlers.send(
							{
								...prepared.notification,
								signal: controller.signal,
								finalAttempt,
							},
							ctx,
						),
			ctx.options.pluginHookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
		);
		if (timedOut) {
			controller.abort();
			throw unrecoverableError(UNCONFIRMED_USAGE_ALERT);
		}
	} catch (error) {
		if (!(error instanceof RetryUsageAlert))
			throw unrecoverableError(UNCONFIRMED_USAGE_ALERT);
		if (finalAttempt) {
			await ctx.internalAdapter.settleUsageAlertDelivery(
				deliveryId,
				"rejected",
			);
			throw unrecoverableError(REJECTED_USAGE_ALERT);
		}
		const retryAt = error.retryAfterMs
			? new Date(realClock.now().getTime() + error.retryAfterMs)
			: null;
		await ctx.internalAdapter.settleUsageAlertDelivery(deliveryId, { retryAt });
		if (retryAt) {
			await job.moveToDelayed(retryAt.getTime(), token);
			throw delayedError();
		}
		throw new RetryUsageAlert();
	}
	await ctx.internalAdapter.settleUsageAlertDelivery(deliveryId, "complete");
}
