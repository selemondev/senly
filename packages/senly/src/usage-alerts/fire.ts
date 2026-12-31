import { createLogContext } from "@senly/logger";
import { EventsEnum } from "@senly/shared";

import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context/transaction";
import {
	legacyThresholdEventKey,
	thresholdEventKey,
} from "@/core/db/adapters/internal/usage-alerts";
import { stripPrefix } from "@/core/db/utils";
import { enqueueEmail, enqueueSms } from "@/core/queue/queues/jobs";
import type {
	PaymentContext,
	UsageAlertEvaluation,
	UsageAlertTarget,
} from "@/core/types/context";
import { effectiveThresholds } from "@/core/usage-alerts/thresholds";

type UsageAlertContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const logFailure = (
	ctx: UsageAlertContext,
	action: string,
	error: Error | string,
): void => {
	createLogContext({
		domain: "usage_alerts",
		action,
		request: { requestId: ctx.context.requestId ?? null },
		outcome: "failed",
	}).error(error, {
		scope: "meter.threshold_reached",
		error: { message: error instanceof Error ? error.message : error },
	});
};

const fire = async (
	ctx: UsageAlertContext,
	target: UsageAlertTarget,
	measured?: UsageAlertEvaluation[],
): Promise<void> => {
	const { internalAdapter } = ctx.context;
	const events = await runWithTransaction(ctx.context.adapter, async () => {
		const fired = [];
		const blockedCustomers = new Set<string>();
		for (const evaluation of await internalAdapter.evaluateUsageAlerts(
			target,
			measured,
		)) {
			if (evaluation.reached.length === 0) continue;
			const alert = evaluation.usage_alert;
			const candidates = evaluation.reached.map((threshold) => ({
				threshold,
				idempotencyKey: thresholdEventKey(
					alert,
					evaluation.period_start,
					threshold,
				),
				legacyKey: legacyThresholdEventKey(
					alert,
					evaluation.legacy_period_start,
					threshold,
				),
			}));
			const recorded =
				await internalAdapter.findEventObjectIdsByIdempotencyKeys(
					candidates.flatMap(({ idempotencyKey, legacyKey }) => [
						idempotencyKey,
						legacyKey,
					]),
				);
			for (const { threshold, idempotencyKey, legacyKey } of candidates) {
				if (recorded.has(idempotencyKey)) continue;
				const legacyId = recorded.get(legacyKey);
				if (legacyId && stripPrefix(legacyId) === stripPrefix(alert.id)) {
					continue;
				}
				const event = await internalAdapter.createEvent({
					type: EventsEnum.METER_THRESHOLD_REACHED,
					data: {
						usage_alert: alert,
						threshold,
						usage: evaluation.usage,
						limit: alert.limit,
						period_start: evaluation.period_start,
						blocked: evaluation.blocked,
					},
					object_type: "usage_alert",
					object_id: alert.id,
					api_version: ctx.context.version,
					request_id: ctx.context.requestId,
					idempotency_key: idempotencyKey,
				});
				recorded.set(idempotencyKey, alert.id);
				fired.push({ event, evaluation, threshold, idempotencyKey });
				if (evaluation.blocked) {
					blockedCustomers.add(stripPrefix(alert.customer_id));
				}
			}
		}
		for (const customerId of blockedCustomers) {
			await emitCustomerStateChanged(
				{
					internalAdapter,
					version: ctx.context.version,
					requestId: ctx.context.requestId,
				},
				customerId,
			);
		}
		return fired;
	});
	for (const { event, evaluation, threshold, idempotencyKey } of events) {
		const alert = evaluation.usage_alert;
		const queues = ctx.context.internalQueues;
		await runPostCommitEffects(ctx, {
			event,
			scope: "meter.threshold_reached",
			task: async () => {
				if (!queues) return;
				const email = queues.email && alert.channels.includes("email");
				const sms = queues.sms && alert.channels.includes("sms");
				if (!email && !sms) return;
				const customer = await internalAdapter.findCustomerContactById(
					stripPrefix(alert.customer_id),
				);
				const address = email && customer?.email;
				const phone = sms && customer?.phone_number;
				if (!address && !phone) return;
				const meter = alert.meter_id
					? await internalAdapter.findMeterById(stripPrefix(alert.meter_id))
					: null;
				const job = {
					type: "usage_alert.threshold_reached" as const,
					customer_id: alert.customer_id,
					data: {
						meter_name: meter?.name ?? null,
						usage: evaluation.usage,
						limit: alert.limit,
						threshold,
						...(effectiveThresholds(alert).length > 1 && {
							multiple_thresholds: true,
						}),
						blocked: evaluation.blocked,
					},
				};
				const key = idempotencyKey.replaceAll(":", "-");
				const deliveries = await Promise.allSettled([
					address &&
						enqueueEmail(
							queues,
							{ ...job, to: address },
							{ jobId: `email-${key}` },
						),
					phone &&
						enqueueSms(
							queues,
							{
								...job,
								to: phone,
								source: "usage_alert",
								usageAlertId: alert.id,
							},
							`sms-${key}`,
						),
				]);
				for (const delivery of deliveries) {
					if (delivery.status === "rejected") throw delivery.reason;
				}
			},
		});
	}
};

/**
 * Fires `meter.threshold_reached` once per usage alert, period and threshold the target's
 * usage alerts reached, and reports a newly blocked meter as a customer state change.
 * A failure is logged, never thrown: the usage it follows is already stored.
 */
export const fireUsageAlerts = async (
	ctx: UsageAlertContext,
	target: UsageAlertTarget,
	measured?: UsageAlertEvaluation[],
): Promise<void> => {
	try {
		await fire(ctx, target, measured);
	} catch (error) {
		logFailure(ctx, "fire", error instanceof Error ? error : String(error));
	}
};

/**
 * Reports a customer state change when canceled usage may lift a hard cap on the target.
 * A failure is logged, never thrown: the cancel it follows is already stored.
 */
export const reportUsageCapRelease = async (
	ctx: UsageAlertContext,
	target: UsageAlertTarget & { customer_id: string },
): Promise<void> => {
	const { internalAdapter } = ctx.context;
	try {
		if (!(await internalAdapter.hasUsageCap(target))) return;
		await runWithTransaction(ctx.context.adapter, () =>
			emitCustomerStateChanged(
				{
					internalAdapter,
					version: ctx.context.version,
					requestId: ctx.context.requestId,
				},
				stripPrefix(target.customer_id),
			),
		);
	} catch (error) {
		logFailure(ctx, "release", error instanceof Error ? error : String(error));
	}
};
