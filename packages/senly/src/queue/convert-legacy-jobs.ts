import { ProviderRequestStatus } from "@senly/machines";
import { PaymentIntentStatus, PayoutStatus, RefundStatus } from "@senly/shared";
import type { Job, JobType, Queue } from "bullmq";
import * as z from "zod";

import { now } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	isLivePaymentAttempt,
	currentPromptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	legacyCoreJobSchema,
	receiptVerificationSchema,
	promptCheckSchema,
} from "@/core/schema-registry/versions/2026-11-26/payment-queue";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

import {
	ALL_LEGACY_PROVIDER_JOB_TYPES,
	LEGACY_PROVIDER_QUEUE_SPECS,
	type LegacyProviderQueueSpec,
} from "./legacy-provider-jobs";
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

export const LEGACY_CORE_JOB_TYPES = legacyCoreJobSchema.options.map(
	(schema) => schema.shape.type.value,
);
export const LEGACY_PAYMENT_JOB_TYPES: ReadonlySet<string> = new Set([
	...LEGACY_CORE_JOB_TYPES,
	...ALL_LEGACY_PROVIDER_JOB_TYPES,
]);

export const LEGACY_CONVERSION_MARKER_KEY = "senly:queue:legacy_conversion:v2";

export const legacyConversionMarkerKey = (queuePrefix?: string): string => {
	const cleaned = queuePrefix?.trim().replace(/:+$/, "");
	if (!cleaned || cleaned === "senly") return LEGACY_CONVERSION_MARKER_KEY;
	return `${cleaned}:queue:legacy_conversion:v2`;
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
		ifMissing: "NX",
	): Promise<string | null>;
	set(key: string, value: string, ifMissing: "NX"): Promise<string | null>;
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
	data: z.unknown().optional(),
});
const legacyAttemptNumberSchema = z.object({
	attempt: z.int().nonnegative().optional(),
});
const reviewRequired = () =>
	new Error(
		"Cannot migrate unresolved payment work. Drain the old queue on the previous release or review the original job before restarting. No payment result was applied.",
	);
function readPayload<T>(schema: z.ZodType<T>, value: unknown): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw reviewRequired();
	return parsed.data;
}
const matchesOutcome = (status: string, succeeded: boolean) =>
	succeeded
		? status === "SUCCEEDED"
		: status === "FAILED" || status === "CANCELED";
function registeredProvider(
	context: PaymentContext,
	spec: LegacyProviderQueueSpec,
	account?: string,
) {
	if (!spec.configuredProviderId) return spec.providerId;
	const sources =
		context.paymentRegistry.configured?.sources.filter(
			(source) =>
				source.providerId === spec.configuredProviderId &&
				source.testClock === null &&
				(!account || account === "default" || source.account === account),
		) ?? [];
	if (sources.length !== 1 || !sources[0]) throw reviewRequired();
	return sources[0].registration;
}
type CoreJob = z.infer<typeof legacyCoreJobSchema>;
type ResultJob = Extract<
	CoreJob,
	{ type: "callback" | "refund_result" | "payout_result" }
>;
async function assertResultApplied(data: ResultJob, store: InternalAdapter) {
	if (data.type === "callback") {
		const result = data.data;
		const intent = await store.findPaymentIntentById(result.payment_intent_id);
		const attempt = await store.findPaymentAttemptByProviderReference(
			result.provider,
			result.provider_transaction_id,
		);
		if (
			!intent ||
			!attempt ||
			stripPrefix(attempt.payment_intent_id) !== stripPrefix(intent.id) ||
			!matchesOutcome(intent.status, result.succeeded) ||
			(result.amount !== undefined && result.amount !== intent.amount)
		)
			throw reviewRequired();
	} else if (data.type === "refund_result") {
		const result = data.data;
		const refund = await store.findRefundById(result.refund_id);
		if (
			!refund ||
			refund.provider !== result.provider ||
			!matchesOutcome(refund.status, result.succeeded) ||
			(result.succeeded &&
				result.provider_transaction_id !== undefined &&
				refund.provider_receipt !== result.provider_transaction_id) ||
			(result.reversed_amount !== undefined &&
				result.reversed_amount !== refund.amount)
		)
			throw reviewRequired();
	} else {
		const result = data.data;
		const payout = await store.findPayoutById(result.payout_id);
		if (
			!payout ||
			payout.provider !== result.provider ||
			!matchesOutcome(payout.status, result.succeeded) ||
			(result.succeeded &&
				result.provider_transaction_id !== undefined &&
				payout.provider_reference !== result.provider_transaction_id) ||
			(result.paid_amount !== undefined && result.paid_amount !== payout.amount)
		)
			throw reviewRequired();
	}
}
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
	client.defineCommand("senlyCopyLegacyValue", {
		numberOfKeys: 1,
		lua: "return redis.call('SET', KEYS[1], unpack(ARGV))",
	});
	return {
		get: (key) => client.get(key),
		set: async (
			key: string,
			value: string,
			millisecondsToken?: "PX" | "NX",
			milliseconds?: number,
		): Promise<string | null> => {
			if (!millisecondsToken) return client.set(key, value);
			const argumentsForSet =
				milliseconds === undefined
					? [value, "NX"]
					: [value, "PX", String(milliseconds), "NX"];
			const result = await client.runCommand("senlyCopyLegacyValue", [
				key,
				...argumentsForSet,
			]);
			return result === "OK" ? "OK" : null;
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
					if (ttlMs <= 0 && ttlMs !== -1) continue;
					const written =
						ttlMs === -1
							? await redis.set(target, value, "NX")
							: await redis.set(target, value, "PX", ttlMs, "NX");
					if (written === "OK") copied++;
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
	context: PaymentContext,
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
	const provider = registeredProvider(context, spec, input.receiverAccountId);
	const owner = context.paymentRegistry.router().byNetwork(spec.networkId);
	if (
		!owner?.adapter.collect?.lookup ||
		owner.adapter.id !== provider ||
		(spec.jobRoles[input.sourceType] === "confirmation_verify" &&
			!owner.network.acceptsUnsolicited)
	)
		throw reviewRequired();
	const existing =
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			provider,
			spec.networkId,
			input.transactionId,
		);
	const original =
		provider === spec.providerId
			? null
			: await internalAdapter.findPaymentReceiptByProviderTransactionId(
					spec.providerId,
					spec.networkId,
					input.transactionId,
				);
	if (original && existing) throw reviewRequired();
	const receipt = existing ?? original;
	if (receipt) {
		if (
			receipt.currency !== spec.currency ||
			receipt.amount !== input.amount ||
			receipt.account !== (input.receiverAccountId || "default") ||
			receipt.payment_reference !== input.paymentReference
		)
			throw reviewRequired();
		return receipt;
	}
	return internalAdapter.createPaymentReceipt({
		provider,
		network: spec.networkId,
		asset_id: spec.assetId,
		asset_amount: String(input.amount),
		provider_transaction_id: input.transactionId,
		payment_reference: input.paymentReference,
		amount: input.amount,
		currency: spec.currency,
		provider_transaction_time: toTransactionTime(input.transactionTime, now()),
		occurred_at: input.recordedAtSeconds,
		account: input.receiverAccountId || "default",
		payer_phone_number: input.payerPhoneNumber ?? "",
		normalized_payer_phone_number: input.payerPhoneNumber ?? undefined,
		payer_is_masked: false,
		payer_first_name: input.payerFirstName ?? undefined,
		payer_middle_name: input.payerMiddleName ?? undefined,
		payer_last_name: input.payerLastName ?? undefined,
		raw: {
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
	const { queues, context, internalAdapter } = deps;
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
		if (
			marker === "1" &&
			!(await getJobsForStates(queues.payment, INSPECTED_JOB_STATES)).some(
				(job) => job && legacyTypes.has(jobTypeOf(job) ?? ""),
			)
		) {
			return {
				skipped: true,
				converted: 0,
				removed: 0,
				copiedKeys: 0,
				remaining: 0,
			};
		}
	}

	const active = await getJobsForStates(queues.payment, ["active"]);
	if (active.some((job) => job && legacyTypes.has(jobTypeOf(job) ?? "")))
		throw reviewRequired();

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

	const jobs = await getJobsForStates(queues.payment, CONVERTIBLE_JOB_STATES);
	const nowMs = now().getTime();
	let converted = 0;
	let removed = 0;
	const pending = [];
	for (const job of jobs) {
		if (!job) continue;
		const type = jobTypeOf(job);
		if (type === null || !legacyTypes.has(type)) continue;
		const envelope = legacyJobEnvelopeSchema.parse(job.data);
		const core = roles.has(type)
			? null
			: readPayload(legacyCoreJobSchema, envelope);
		if (
			core?.type === "callback" ||
			core?.type === "refund_result" ||
			core?.type === "payout_result"
		)
			await assertResultApplied(core, internalAdapter);
		pending.push({ job, type, rawPayload: envelope.data, core });
	}
	for (const { job, type, rawPayload, core } of pending) {
		const delay = remainingDelayOf(job, nowMs);
		const delayOpts = delay > 0 ? { delay } : undefined;
		if (core) {
			switch (core.type) {
				case "payment_initiation": {
					const data = core.data;
					const intent = await internalAdapter.findPaymentIntentById(
						data.payment_intent_id,
					);
					if (!intent) throw reviewRequired();
					if (
						intent.status === PaymentIntentStatus.SUCCEEDED ||
						intent.status === PaymentIntentStatus.CANCELED ||
						intent.status === PaymentIntentStatus.FAILED
					)
						break;
					const attempts = await internalAdapter.listPaymentAttemptsForIntent(
						intent.id,
					);
					const latest = attempts.at(-1);
					if (
						!latest ||
						latest.provider !== data.provider ||
						latest.currency !== data.currency ||
						latest.amount !== data.amount ||
						latest.flow !== "PUSH_PROMPT"
					)
						throw reviewRequired();
					if (latest.status === "STARTED" && latest.sent_at === null) {
						const owner = context.paymentRegistry
							.router()
							.byNetwork(latest.network);
						const sameRound =
							data.initiation_attempt === undefined
								? attempts.length === 1
								: data.initiation_attempt ===
									currentPromptRound({ attempts, latest });
						if (
							!sameRound ||
							owner?.adapter.id !== latest.provider ||
							!owner.network.accounts.includes(latest.account) ||
							(data.provider_account_id !== "default" &&
								latest.account !== data.provider_account_id) ||
							intent.status !== PaymentIntentStatus.PROCESSING ||
							latest.provider_reference !== null
						)
							throw reviewRequired();
						await enqueueAttemptSendJob(
							queues,
							{
								attempt_id: latest.id,
								payment_intent_id: intent.id,
								network: latest.network,
								explicit_confirmation: data.explicit_confirmation,
							},
							delayOpts,
						);
						converted++;
					}
					break;
				}
				case "status_check": {
					const data = core.data;
					const target =
						await internalAdapter.findPaymentAttemptByProviderReference(
							data.provider,
							data.provider_transaction_id,
						);
					if (
						!target ||
						stripPrefix(target.payment_intent_id) !==
							stripPrefix(data.payment_intent_id)
					)
						throw reviewRequired();
					if (
						isLivePaymentAttempt(target) ||
						target.status === "SUPERSEDED" ||
						target.status === "FAILED"
					) {
						await enqueueAttemptCheckJob(
							queues,
							{
								attempt_id: target.id,
								attempt: data.attempt ?? 0,
								network: target.network,
							},
							delayOpts,
						);
						converted++;
					}
					break;
				}
				case "refund_initiation":
				case "refund_reversal_status_check": {
					const refund = await internalAdapter.findRefundById(
						core.data.refund_id,
					);
					if (!refund) throw reviewRequired();
					if (TERMINAL_REFUND_STATUSES.has(refund.status)) break;
					const state = await internalAdapter.findRefundSendState(refund.id);
					if (!state?.configured || refund.status !== RefundStatus.PROCESSING)
						throw reviewRequired();
					if (
						core.type === "refund_initiation" &&
						state.send_status === ProviderRequestStatus.NOT_SENT
					) {
						if (refund.provider !== core.data.provider) throw reviewRequired();
						await enqueueRefundSendJob(
							queues,
							{ refund_id: refund.id },
							delayOpts,
						);
					} else
						await enqueueRefundCheckJob(
							queues,
							{ refund_id: refund.id, attempt: 0 },
							delayOpts,
						);
					converted++;
					break;
				}
				case "payout_initiation":
				case "payout_status_check": {
					const payout = await internalAdapter.findPayoutById(
						core.data.payout_id,
					);
					if (!payout) throw reviewRequired();
					if (TERMINAL_PAYOUT_STATUSES.has(payout.status)) break;
					const state = await internalAdapter.findPayoutSendState(payout.id);
					if (!state?.configured || payout.status !== PayoutStatus.PROCESSING)
						throw reviewRequired();
					if (
						core.type === "payout_initiation" &&
						state.send_status === ProviderRequestStatus.NOT_SENT
					) {
						if (payout.provider !== core.data.provider) throw reviewRequired();
						await enqueuePayoutSendJob(
							queues,
							{ payout_id: payout.id },
							delayOpts,
						);
					} else
						await enqueuePayoutCheckJob(
							queues,
							{ payout_id: payout.id, attempt: 0 },
							delayOpts,
						);
					converted++;
					break;
				}
				case "callback":
				case "refund_result":
				case "payout_result":
				case "status_poll":
				case "pull_recovery_sweep":
					break;
				default:
					core satisfies never;
			}
			await job.remove();
			removed++;
			continue;
		}
		const providerRole = roles.get(type);
		if (providerRole?.role === "confirmation_verify") {
			const attempt =
				readPayload(legacyAttemptNumberSchema, rawPayload).attempt ?? 0;
			const unsealed = providerRole.spec.unsealConfirmation(
				JSON.stringify(rawPayload ?? {}),
				context.secret,
				nowMs,
				context.logger,
			);
			if (!unsealed)
				throw new Error(
					"Cannot migrate an invalid confirmation. The original job remains queued for review.",
				);
			const receipt = await ensureDetectedReceipt(
				internalAdapter,
				context,
				providerRole.spec,
				{ ...unsealed, sourceType: type },
			);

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
			await job.remove();
			removed += 1;
			continue;
		}

		if (providerRole?.role === "receipt_verify") {
			const { callback, attempt } = readPayload(
				receiptVerificationSchema,
				rawPayload,
			);
			const receipt = await ensureDetectedReceipt(
				internalAdapter,
				context,
				providerRole.spec,
				{
					transactionId: callback.provider_receipt_number,
					transactionTime:
						callback.transaction_date ?? new Date(nowMs).toISOString(),
					recordedAtSeconds: Math.floor(nowMs / 1000),
					amount: callback.amount,
					receiverAccountId: callback.provider_account_id,
					paymentReference: callback.payment_intent_id,
					payerPhoneNumber: null,
					payerFirstName: null,
					payerMiddleName: null,
					payerLastName: null,
					sourceType: type,
				},
			);
			await enqueueReceiptVerifyJob(
				queues,
				{
					receipt_id: receipt.id,
					attempt: attempt ?? 0,
					flow: "PUSH_PROMPT",
					network: providerRole.spec.networkId,
				},
				delayOpts,
			);
			converted++;
		} else if (providerRole?.role === "prompt_charge_check") {
			const data = readPayload(promptCheckSchema, rawPayload);
			const matches = (
				await internalAdapter.listPaymentAttemptsForIntent(
					data.payment_intent_id,
				)
			).filter(
				(record) =>
					record.provider_reference === data.checkout_request_id &&
					record.network === providerRole.spec.networkId &&
					record.flow === "PUSH_PROMPT",
			);
			const target = matches[0];
			if (matches.length !== 1 || !target) throw reviewRequired();
			if (
				isLivePaymentAttempt(target) ||
				target.status === "SUPERSEDED" ||
				target.status === "FAILED"
			) {
				await enqueueAttemptCheckJob(
					queues,
					{
						attempt_id: target.id,
						attempt: data.attempt ?? 0,
						network: target.network,
					},
					delayOpts,
				);
				converted++;
			}
		} else throw reviewRequired();
		await job.remove();
		removed++;
	}
	const remaining = await findLegacyQueueJobs(queues.payment, legacyTypes);
	if (remaining.length !== 0) throw reviewRequired();
	const copiedKeys = await copyLegacyRedisState(redis, specs, prefix);
	await redis.set(markerKey, "1");
	return {
		skipped: false,
		converted,
		removed,
		copiedKeys,
		remaining: remaining.length,
	};
};
