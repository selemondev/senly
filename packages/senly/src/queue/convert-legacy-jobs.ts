import { ProviderRequestStatus } from "@senly/machines";
import { PayoutStatus, RefundStatus } from "@senly/shared";
import type { Job, JobType, Queue } from "bullmq";
import * as z from "zod";

import { now } from "@/core/context/clock";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import {
	ALL_LEGACY_PROVIDER_JOB_TYPES,
	LEGACY_PROVIDER_QUEUE_SPECS,
	type LegacyProviderQueueSpec,
} from "@/core/providers/catalog";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

import {
	enqueueAttemptCheckJob,
	enqueueAttemptSendJob,
	enqueuePayoutCheckJob,
	enqueuePayoutSendJob,
	enqueueReceiptVerifyJob,
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
} from "./queues/jobs";
import { RETIRED_PAYMENT_SCHEDULERS } from "./scheduler";

export const LEGACY_CORE_JOB_TYPES = [
	"payment_initiation",
	"status_check",
	"status_poll",
	"pull_recovery_sweep",
	"refund_initiation",
	"refund_reversal_status_check",
	"payout_initiation",
	"payout_status_check",
] as const;

export const LEGACY_PAYMENT_JOB_TYPES: ReadonlySet<string> = new Set([
	...LEGACY_CORE_JOB_TYPES,
	...ALL_LEGACY_PROVIDER_JOB_TYPES,
]);

export const LEGACY_CONVERSION_MARKER_KEY = "senly:queue:legacy_conversion:v1";

export const legacyConversionMarkerKey = (queuePrefix?: string): string => {
	const cleaned = queuePrefix?.trim().replace(/:+$/, "");
	if (!cleaned || cleaned === "senly") return LEGACY_CONVERSION_MARKER_KEY;
	return `${cleaned}:queue:legacy_conversion:v1`;
};

const deriveQueuePrefix = (queueName: string | undefined): string => {
	if (!queueName) return "senly";
	const suffix = "-payment-process";
	if (queueName.endsWith(suffix) && queueName.length > suffix.length) {
		return queueName.slice(0, -suffix.length);
	}
	return "senly";
};

const TERMINAL_REFUND_STATUSES: ReadonlySet<RefundStatus> = new Set([
	RefundStatus.SUCCEEDED,
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
]);

const TERMINAL_PAYOUT_STATUSES: ReadonlySet<PayoutStatus> = new Set([
	PayoutStatus.SUCCEEDED,
	PayoutStatus.FAILED,
	PayoutStatus.CANCELED,
]);

const INSPECTED_JOB_STATES = [
	"waiting",
	"paused",
	"delayed",
	"active",
	"prioritized",
	"waiting-children",
] as const;

const CONVERTIBLE_JOB_STATES = [
	"waiting",
	"paused",
	"delayed",
	"prioritized",
	"waiting-children",
] as const;

export interface LegacyQueueJobSummary {
	id: string | null;
	name: string;
	type: string;
	state: string;
}

export interface LegacyConversionRedisClient {
	get(key: string): Promise<string | null>;
	set(
		key: string,
		value: string,
		millisecondsToken: "PX",
		milliseconds: number,
	): Promise<string | null>;
	set(key: string, value: string): Promise<string | null>;
	pttl(key: string): Promise<number>;
	scan(
		cursor: string,
		matchToken: "MATCH",
		pattern: string,
		countToken: "COUNT",
		count: number,
	): Promise<[string, string[]]>;
}

export interface ConvertLegacyQueueJobsDeps {
	queues: InternalQueues;
	context: PaymentContext;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	apiVersion: ApiVersion;
	redis?: LegacyConversionRedisClient;
	providerSpecs?: readonly LegacyProviderQueueSpec[];
	queuePrefix?: string;
	force?: boolean;
}

export interface ConvertLegacyQueueJobsResult {
	skipped: boolean;
	converted: number;
	removed: number;
	copiedKeys: number;
	remaining: number;
}

const legacyJobEnvelopeSchema = z.object({
	type: z.string(),
	data: z.looseObject({}).optional(),
});

const legacyAttemptNumberSchema = z.object({
	attempt: z.number().optional(),
});

const legacyReceiptVerifyPayloadSchema = z.object({
	attempt: z.number().optional(),
	callback: z
		.object({
			payment_intent_id: z.string(),
			provider_account_id: z.string().optional(),
			provider_receipt_number: z.string().optional(),
			transaction_date: z.string().optional(),
			amount: z.number().optional(),
		})
		.optional(),
});

const legacyPromptChargeCheckPayloadSchema = z.object({
	checkout_request_id: z.string().optional(),
	payment_intent_id: z.string().optional(),
	attempt: z.number().optional(),
});

export const parseLegacyJobType = (raw: string): string | null => {
	try {
		const parsed = legacyJobEnvelopeSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data.type : null;
	} catch {
		return null;
	}
};

const jobTypeOf = (job: Pick<Job, "data">): string | null => {
	const parsed = legacyJobEnvelopeSchema.safeParse(job.data);
	return parsed.success ? parsed.data.type : null;
};

type BullRedisClient = Awaited<Queue["backend"]["connection"]["client"]>;

const pttlResultSchema = z.number().int();

export const wrapBullRedisClient = (
	client: Pick<
		BullRedisClient,
		"defineCommand" | "get" | "set" | "runCommand" | "scan"
	>,
): LegacyConversionRedisClient => {
	client.defineCommand("senlyLegacyPttl", {
		numberOfKeys: 1,
		lua: "return redis.call('PTTL', KEYS[1])",
		readOnly: true,
	});
	return {
		get: (key) => client.get(key),
		set: async (
			key: string,
			value: string,
			millisecondsToken?: "PX",
			milliseconds?: number,
		): Promise<string | null> => {
			if (millisecondsToken === "PX" && milliseconds !== undefined) {
				return client.set(key, value, { PX: milliseconds });
			}
			return client.set(key, value);
		},
		pttl: async (key) => {
			const raw = await client.runCommand("senlyLegacyPttl", [key]);
			const parsed = pttlResultSchema.safeParse(raw);
			if (!parsed.success) {
				throw new Error(`Unexpected PTTL reply for key "${key}"`);
			}
			return parsed.data;
		},
		scan: (cursor, _matchToken, pattern, _countToken, count) =>
			client.scan(cursor, { MATCH: pattern, COUNT: count }),
	};
};

const getJobsForStates = (
	queue: Pick<Queue, "getJobs">,
	states: readonly (typeof INSPECTED_JOB_STATES)[number][],
) => {
	// SAFETY: BullMQ 6.7.6 getJobs-1.lua handles "paused" in isListType though its JobType declaration omits it.
	return queue.getJobs([...states] as JobType[], 0, -1);
};

export const findLegacyQueueJobs = async (
	queue: Pick<Queue, "getJobs">,
	legacyTypes: ReadonlySet<string> = LEGACY_PAYMENT_JOB_TYPES,
): Promise<LegacyQueueJobSummary[]> => {
	const found: LegacyQueueJobSummary[] = [];
	for (const state of INSPECTED_JOB_STATES) {
		const jobs = await getJobsForStates(queue, [state]);
		for (const job of jobs) {
			if (!job) continue;
			const type = jobTypeOf(job);
			if (type !== null && legacyTypes.has(type)) {
				found.push({
					id: job.id ? String(job.id) : null,
					name: job.name,
					type,
					state,
				});
			}
		}
	}
	return found;
};

const scopedScanPatterns = (
	patterns: readonly string[],
	prefix: string,
): readonly string[] => {
	if (prefix === "senly") return patterns;
	return patterns.map((pattern) =>
		pattern.startsWith("*")
			? `${prefix}:${pattern.slice(1)}`
			: `${prefix}:${pattern}`,
	);
};

const copyLegacyRedisState = async (
	redis: LegacyConversionRedisClient,
	specs: readonly LegacyProviderQueueSpec[],
	prefix: string,
): Promise<number> => {
	let copied = 0;
	for (const spec of specs) {
		for (const pattern of scopedScanPatterns(spec.redisScanPatterns, prefix)) {
			let cursor = "0";
			do {
				const [nextCursor, keys] = await redis.scan(
					cursor,
					"MATCH",
					pattern,
					"COUNT",
					200,
				);
				cursor = nextCursor;
				for (const key of keys) {
					if (key.includes(":provider:") || key.startsWith("provider:")) {
						continue;
					}
					const target = spec.mapRedisKey(key);
					if (target === null) continue;
					const value = await redis.get(key);
					if (value === null) continue;
					const ttlMs = await redis.pttl(key);
					if (ttlMs > 0) {
						await redis.set(target, value, "PX", ttlMs);
					} else if (ttlMs === -1) {
						await redis.set(target, value);
					} else {
						continue;
					}
					copied += 1;
				}
			} while (cursor !== "0");
		}
	}
	return copied;
};

const remainingDelayOf = (
	job: Pick<Job, "delay" | "timestamp">,
	nowMs: number,
): number => {
	const delay = job.delay ?? 0;
	const targetMs = job.timestamp + delay;
	return Math.max(0, targetMs - nowMs);
};

const providerRoleLookup = (specs: readonly LegacyProviderQueueSpec[]) => {
	const map = new Map<
		string,
		{
			spec: LegacyProviderQueueSpec;
			role: LegacyProviderQueueSpec["jobRoles"][string];
		}
	>();
	for (const spec of specs) {
		for (const [type, role] of Object.entries(spec.jobRoles)) {
			map.set(type, { spec, role });
		}
	}
	return map;
};

const formatCompactTime = (date: Date): string =>
	date
		.toISOString()
		.replace(/[-:T.Z]/g, "")
		.slice(0, 14);

const toTransactionTime = (raw: string, fallback: Date): string =>
	raw.length > 0 && raw.length <= 14 ? raw : formatCompactTime(fallback);

const isSchedulerMissingMessage = (message: string): boolean =>
	/not found|does not exist|missing/i.test(message);

const ensureDetectedReceipt = async (
	internalAdapter: InternalAdapter,
	spec: LegacyProviderQueueSpec,
	input: {
		transactionId: string;
		transactionTime: string;
		recordedAtSeconds: number;
		amount: number;
		receiverAccountId: string;
		paymentReference: string;
		payerPhoneNumber: string | null;
		payerFirstName: string | null;
		payerMiddleName: string | null;
		payerLastName: string | null;
		sourceType: string;
	},
) => {
	const existing =
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			spec.providerId,
			input.transactionId,
		);
	if (existing) return existing;
	return internalAdapter.createPaymentReceipt({
		provider: spec.providerId,
		network: spec.networkId,
		asset_id: spec.assetId,
		asset_amount: String(input.amount),
		provider_transaction_id: input.transactionId,
		payment_reference: input.paymentReference,
		amount: input.amount,
		currency: spec.currency,
		provider_transaction_time: toTransactionTime(input.transactionTime, now()),
		provider_recorded_at: input.recordedAtSeconds,
		receiver_account_id: input.receiverAccountId || "default",
		payer_phone_number: input.payerPhoneNumber ?? "",
		normalized_payer_phone_number: input.payerPhoneNumber ?? undefined,
		payer_is_masked: false,
		payer_first_name: input.payerFirstName ?? undefined,
		payer_middle_name: input.payerMiddleName ?? undefined,
		payer_last_name: input.payerLastName ?? undefined,
		raw_payload: {
			verification: {
				status: "pending",
				source: "legacy_conversion",
				legacy_job_type: input.sourceType,
			},
		},
	});
};

export const convertLegacyQueueJobs = async (
	deps: ConvertLegacyQueueJobsDeps,
): Promise<ConvertLegacyQueueJobsResult> => {
	const { queues, context, adapter, internalAdapter, apiVersion } = deps;
	const specs = deps.providerSpecs ?? LEGACY_PROVIDER_QUEUE_SPECS;
	const roles = providerRoleLookup(specs);
	const legacyTypes = new Set<string>([
		...LEGACY_CORE_JOB_TYPES,
		...roles.keys(),
	]);
	const prefix = deps.queuePrefix ?? deriveQueuePrefix(queues.payment.name);
	const markerKey = legacyConversionMarkerKey(prefix);
	const redis =
		deps.redis ??
		wrapBullRedisClient(await queues.payment.backend.connection.client);

	if (!deps.force) {
		const marker = await redis.get(markerKey);
		if (marker !== null) {
			return {
				skipped: true,
				converted: 0,
				removed: 0,
				copiedKeys: 0,
				remaining: 0,
			};
		}
	}

	for (const retiredId of RETIRED_PAYMENT_SCHEDULERS) {
		try {
			await queues.payment.removeJobScheduler(retiredId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (!isSchedulerMissingMessage(message)) {
				context.logger.warn("Could not remove retired payment job scheduler", {
					details: {
						schedulerId: retiredId,
						error: message,
					},
				});
			}
		}
	}

	const copiedKeys = await copyLegacyRedisState(redis, specs, prefix);
	const jobs = await getJobsForStates(queues.payment, CONVERTIBLE_JOB_STATES);
	const nowMs = now().getTime();
	let converted = 0;
	let removed = 0;

	for (const job of jobs) {
		if (!job) continue;
		const parsedEnvelope = legacyJobEnvelopeSchema.safeParse(job.data);
		if (!parsedEnvelope.success) continue;
		const type = parsedEnvelope.data.type;
		if (!legacyTypes.has(type)) continue;
		const rawPayload = parsedEnvelope.data.data ?? {};
		const delay = remainingDelayOf(job, nowMs);
		const delayOpts = delay > 0 ? { delay } : undefined;
		const jobData = job.data;

		if (jobData.type === "payment_initiation") {
			const paymentIntentId = jobData.data.payment_intent_id;
			if (paymentIntentId) {
				const attempts =
					await internalAdapter.listPaymentAttemptsForIntent(paymentIntentId);
				const latest = attempts[attempts.length - 1];
				if (latest && latest.status === "STARTED" && latest.sent_at === null) {
					await enqueueAttemptSendJob(
						queues,
						{
							attempt_id: latest.id,
							payment_intent_id: paymentIntentId,
							network: latest.network,
						},
						delayOpts,
					);
					converted += 1;
				}
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (jobData.type === "status_check") {
			const paymentIntentId = jobData.data.payment_intent_id;
			const providerTxId = jobData.data.provider_transaction_id;
			let targetAttempt = providerTxId
				? await internalAdapter.findPaymentAttemptByProviderReference(
						jobData.data.provider,
						providerTxId,
					)
				: null;
			if (!targetAttempt && paymentIntentId) {
				const attempts =
					await internalAdapter.listPaymentAttemptsForIntent(paymentIntentId);
				targetAttempt = attempts[attempts.length - 1] ?? null;
			}
			if (targetAttempt && isLivePaymentAttempt(targetAttempt)) {
				await enqueueAttemptCheckJob(
					queues,
					{
						attempt_id: targetAttempt.id,
						attempt: jobData.data.attempt ?? 0,
						network: targetAttempt.network,
					},
					delayOpts,
				);
				converted += 1;
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (jobData.type === "refund_initiation") {
			const refundId = jobData.data.refund_id;
			if (refundId) {
				const refund = await internalAdapter.findRefundById(refundId);
				const sendState = await internalAdapter.findRefundSendState(refundId);
				if (
					refund?.status === RefundStatus.PROCESSING &&
					sendState?.send_status === ProviderRequestStatus.NOT_SENT
				) {
					await enqueueRefundSendJob(
						queues,
						{ refund_id: refund.id },
						delayOpts,
					);
					converted += 1;
				}
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (jobData.type === "refund_reversal_status_check") {
			const refundId = jobData.data.refund_id;
			if (refundId) {
				const refund = await internalAdapter.findRefundById(refundId);
				if (refund && !TERMINAL_REFUND_STATUSES.has(refund.status)) {
					await enqueueRefundCheckJob(
						queues,
						{ refund_id: refund.id, attempt: 0 },
						delayOpts,
					);
					converted += 1;
				}
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (jobData.type === "payout_initiation") {
			const payoutId = jobData.data.payout_id;
			if (payoutId) {
				const payout = await internalAdapter.findPayoutById(payoutId);
				const sendState = await internalAdapter.findPayoutSendState(payoutId);
				if (
					payout?.status === PayoutStatus.PROCESSING &&
					sendState?.send_status === ProviderRequestStatus.NOT_SENT
				) {
					await enqueuePayoutSendJob(
						queues,
						{ payout_id: payout.id },
						delayOpts,
					);
					converted += 1;
				}
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (jobData.type === "payout_status_check") {
			const payoutId = jobData.data.payout_id;
			if (payoutId) {
				const payout = await internalAdapter.findPayoutById(payoutId);
				if (payout && !TERMINAL_PAYOUT_STATUSES.has(payout.status)) {
					await enqueuePayoutCheckJob(
						queues,
						{ payout_id: payout.id, attempt: 0 },
						delayOpts,
					);
					converted += 1;
				}
			}
			await job.remove();
			removed += 1;
			continue;
		}

		const providerRole = roles.get(type);
		if (providerRole?.role === "confirmation_verify") {
			const unsealed = providerRole.spec.unsealConfirmation(
				JSON.stringify(rawPayload),
				context.secret,
				nowMs,
				context.logger,
			);
			if (unsealed) {
				const receipt = await ensureDetectedReceipt(
					internalAdapter,
					providerRole.spec,
					{ ...unsealed, sourceType: type },
				);
				const attemptParsed = legacyAttemptNumberSchema.safeParse(rawPayload);
				const attempt = attemptParsed.success
					? (attemptParsed.data.attempt ?? 0)
					: 0;
				await enqueueReceiptVerifyJob(
					queues,
					{
						receipt_id: receipt.id,
						attempt,
						flow: "UNSOLICITED",
						network: providerRole.spec.networkId,
					},
					delayOpts,
				);
				converted += 1;
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (providerRole?.role === "receipt_verify") {
			const parsedReceipt =
				legacyReceiptVerifyPayloadSchema.safeParse(rawPayload);
			const callback = parsedReceipt.success
				? parsedReceipt.data.callback
				: undefined;
			const receiptNumber = callback?.provider_receipt_number;
			if (callback && receiptNumber) {
				const receipt = await ensureDetectedReceipt(
					internalAdapter,
					providerRole.spec,
					{
						transactionId: receiptNumber,
						transactionTime:
							callback.transaction_date ?? new Date(nowMs).toISOString(),
						recordedAtSeconds: Math.floor(nowMs / 1000),
						amount: callback.amount ?? 0,
						receiverAccountId: callback.provider_account_id || "default",
						paymentReference: callback.payment_intent_id,
						payerPhoneNumber: null,
						payerFirstName: null,
						payerMiddleName: null,
						payerLastName: null,
						sourceType: type,
					},
				);
				const attempt = parsedReceipt.success
					? (parsedReceipt.data.attempt ?? 0)
					: 0;
				await enqueueReceiptVerifyJob(
					queues,
					{
						receipt_id: receipt.id,
						attempt,
						flow: "PUSH_PROMPT",
						network: providerRole.spec.networkId,
					},
					delayOpts,
				);
				converted += 1;
			}
			await job.remove();
			removed += 1;
			continue;
		}

		if (providerRole?.role === "prompt_charge_check") {
			const parsedPrompt =
				legacyPromptChargeCheckPayloadSchema.safeParse(rawPayload);
			const checkoutId = parsedPrompt.success
				? (parsedPrompt.data.checkout_request_id ?? "")
				: "";
			const paymentIntentId = parsedPrompt.success
				? (parsedPrompt.data.payment_intent_id ?? "")
				: "";
			const attempt = parsedPrompt.success
				? (parsedPrompt.data.attempt ?? 0)
				: 0;
			let targetAttempt = checkoutId
				? await internalAdapter.findPaymentAttemptByProviderReference(
						providerRole.spec.providerId,
						checkoutId,
					)
				: null;
			if (!targetAttempt && paymentIntentId) {
				const attempts =
					await internalAdapter.listPaymentAttemptsForIntent(paymentIntentId);
				targetAttempt = attempts[attempts.length - 1] ?? null;
			}
			if (
				targetAttempt &&
				(isLivePaymentAttempt(targetAttempt) ||
					targetAttempt.status === "SUPERSEDED" ||
					targetAttempt.status === "FAILED")
			) {
				await enqueueAttemptCheckJob(
					queues,
					{
						attempt_id: targetAttempt.id,
						attempt,
						network: targetAttempt.network,
					},
					delayOpts,
				);
				converted += 1;
			}
			await job.remove();
			removed += 1;
			continue;
		}

		await job.remove();
		removed += 1;
	}

	const remaining = await findLegacyQueueJobs(queues.payment, legacyTypes);
	if (remaining.length === 0) {
		await redis.set(markerKey, "1");
	}
	return {
		skipped: false,
		converted,
		removed,
		copiedKeys,
		remaining: remaining.length,
	};
};
