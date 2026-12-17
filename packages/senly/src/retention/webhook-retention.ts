import type { RetentionPurgeStep } from "./index";

const DAY_MS = 24 * 60 * 60 * 1000;

const daysBefore = (now: Date, days: number): Date =>
	new Date(now.getTime() - days * DAY_MS);

export const webhookDeliveryPayloadsStep: RetentionPurgeStep = {
	name: "webhook_delivery_payloads",
	label: "webhook payloads",
	purgeBatch: (ctx, params) =>
		ctx.internalAdapter.redactWebhookDeliveryPayloads(
			daysBefore(params.now, params.retention.webhookPayloadDays),
			params.limit,
			params.now,
		),
};

export const eventDataStep: RetentionPurgeStep = {
	name: "event_data",
	label: "event payloads",
	purgeBatch: (ctx, params) =>
		ctx.internalAdapter.redactEventData(
			daysBefore(params.now, params.retention.webhookPayloadDays),
			params.limit,
			params.now,
		),
};

export const webhookDeliveriesStep: RetentionPurgeStep = {
	name: "webhook_deliveries",
	label: "delivery rows",
	purgeBatch: (ctx, params) =>
		ctx.internalAdapter.deleteExpiredWebhookDeliveries(
			daysBefore(params.now, params.retention.webhookDeliveryDays),
			params.limit,
		),
};
