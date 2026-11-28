import { SenlyError } from "@senly/errors";
import { createLogContext } from "@senly/logger";

import type { InternalAdapter } from "../types/context";
import { providerCallbacksStep } from "./callback-log-retention";
import { payerAddressesStep } from "./payer-retention";
import { pluginHookFailuresStep } from "./plugin-hook-retention";
import {
	eventDataStep,
	webhookDeliveriesStep,
	webhookDeliveryPayloadsStep,
} from "./webhook-retention";

export type RetentionOptions = {
	/** Days a finished webhook delivery keeps its payload, response body and event data; default 30. */
	webhookPayloadDays?: number;
	/** Days a finished webhook delivery row is kept; default 90. */
	webhookDeliveryDays?: number;
	/** Days M-PESA callback log rows are kept; a whole number of at least 1, default 90. */
	callbackLogDays?: number;
	/** Days a failed plugin hook delivery row is kept; a whole number of at least 1, default 90. */
	pluginHookFailureDays?: number;
	/** Days after a row's final status before wallet address payers are removed; a whole number from 30 to 3650, or false to disable; default 180. */
	payerAddressDays?: number | false;
};

export type ResolvedRetentionOptions = {
	webhookPayloadDays: number;
	webhookDeliveryDays: number;
	callbackLogDays: number;
	pluginHookFailureDays: number;
	payerAddressDays: number | false;
};

export type RetentionPurgeStep = {
	name: string;
	label?: string;
	purgeBatch: (
		ctx: { internalAdapter: InternalAdapter },
		params: {
			now: Date;
			retention: ResolvedRetentionOptions;
			limit: number;
		},
	) => Promise<number>;
};

const DEFAULT_WEBHOOK_PAYLOAD_DAYS = 30;
const DEFAULT_WEBHOOK_DELIVERY_DAYS = 90;
const DEFAULT_CALLBACK_LOG_DAYS = 90;
const DEFAULT_PLUGIN_HOOK_FAILURE_DAYS = 90;
export const DEFAULT_PAYER_ADDRESS_DAYS = 180;
export const MIN_PAYER_ADDRESS_DAYS = 30;
export const MAX_PAYER_ADDRESS_DAYS = 3650;

const positiveIntegerDays = (
	option: keyof RetentionOptions,
	value: number | undefined,
	defaultDays: number,
): number => {
	const days = value ?? defaultDays;
	if (!Number.isInteger(days) || days <= 0)
		throw new SenlyError(
			`retention.${option} is ${days}. Set it to a whole number of days of at least 1, or remove it to use ${defaultDays}.`,
		);
	return days;
};

const payerAddressRetentionDays = (
	value: number | false | undefined,
): number | false => {
	if (value === false) return false;
	const days = value ?? DEFAULT_PAYER_ADDRESS_DAYS;
	if (
		!Number.isInteger(days) ||
		days < MIN_PAYER_ADDRESS_DAYS ||
		days > MAX_PAYER_ADDRESS_DAYS
	) {
		throw new SenlyError(
			`retention.payerAddressDays is ${String(value)}. Set it to a whole number of days from ${MIN_PAYER_ADDRESS_DAYS} to ${MAX_PAYER_ADDRESS_DAYS}, false to disable it, or remove it to use ${DEFAULT_PAYER_ADDRESS_DAYS}.`,
		);
	}
	return days;
};

export const resolveRetentionOptions = (
	options: RetentionOptions | undefined,
): ResolvedRetentionOptions => ({
	webhookPayloadDays: positiveIntegerDays(
		"webhookPayloadDays",
		options?.webhookPayloadDays,
		DEFAULT_WEBHOOK_PAYLOAD_DAYS,
	),
	webhookDeliveryDays: positiveIntegerDays(
		"webhookDeliveryDays",
		options?.webhookDeliveryDays,
		DEFAULT_WEBHOOK_DELIVERY_DAYS,
	),
	callbackLogDays: positiveIntegerDays(
		"callbackLogDays",
		options?.callbackLogDays,
		DEFAULT_CALLBACK_LOG_DAYS,
	),
	pluginHookFailureDays: positiveIntegerDays(
		"pluginHookFailureDays",
		options?.pluginHookFailureDays,
		DEFAULT_PLUGIN_HOOK_FAILURE_DAYS,
	),
	payerAddressDays: payerAddressRetentionDays(options?.payerAddressDays),
});

export const RETENTION_PURGE_STEPS: readonly RetentionPurgeStep[] = [
	webhookDeliveryPayloadsStep,
	eventDataStep,
	webhookDeliveriesStep,
	providerCallbacksStep,
	pluginHookFailuresStep,
	payerAddressesStep,
];

export const runRetentionPurge = async (
	ctx: { internalAdapter: InternalAdapter },
	params: {
		now: Date;
		retention: ResolvedRetentionOptions;
		batchSize: number;
		maxBatches: number;
	},
): Promise<Record<string, number>> => {
	const counts: Record<string, number> = {};
	for (const step of RETENTION_PURGE_STEPS) {
		let purged = 0;
		for (let batch = 0; batch < params.maxBatches; batch++) {
			const removed = await step.purgeBatch(ctx, {
				now: params.now,
				retention: params.retention,
				limit: params.batchSize,
			});
			purged += removed;
			if (removed < params.batchSize) break;
		}
		counts[step.name] = purged;
	}
	const parts = RETENTION_PURGE_STEPS.map(
		(step) => `${counts[step.name]} ${step.label ?? step.name}`,
	);
	const list =
		parts.length > 1
			? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
			: (parts[0] ?? "");
	createLogContext({
		domain: "retention",
		action: "retention.purge",
		outcome: "success",
		details: counts,
	}).info(`Retention purge removed ${list}.`);
	return counts;
};
