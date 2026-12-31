import type { EmailAdapter } from "@senly/email";
import { EmailDeliveryError } from "@senly/email";
import { WebhookDeliveryError } from "@senly/errors";
import { createWorkerLog } from "@senly/logger";
import {
	transitionWebhookDelivery,
	webhookDeliveryLifecycle,
	webhookEndpointHealth,
} from "@senly/machines";
import type { Currency } from "@senly/shared";
import {
	EventsEnum,
	formatMoney,
	money,
	PaymentIntentStatus,
	WebHookStatus,
	WebHookTrigger,
	WebhookEndpointDisabledReason,
} from "@senly/shared";
import { webhookDeliveryHeaders } from "@senly/webhooks";
import type { ConnectionOptions, Job, Worker } from "bullmq";
import * as z from "zod";

import { sweepExpiredAgentOrders } from "@/core/agents/order-expiry";
import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { expireDueBenefitGrants } from "@/core/benefits/grant-service";
import { deliverBenefitWork } from "@/core/benefits/recovery";
import { sweepExpiredCheckoutSessions } from "@/core/checkout/expire-session";
import {
	isBreakerRefusal,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { now, realClock } from "@/core/context/clock";
import { CREDIT_NOTE_REASON_LABEL } from "@/core/credit-notes/labels";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { applyEmailBrand, escapeHtml } from "@/core/emails/brand";
import { recordInvoiceEmail } from "@/core/emails/delivery";
import {
	EmailWriterOutputError,
	writeEmailContent,
} from "@/core/emails/writers";
import { purgeExpiredIdempotencyRecords } from "@/core/idempotency";
import { recognizeDueRevenue } from "@/core/ledger/accrual";
import { recordLedgerFindings } from "@/core/ledger/ledger-findings";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import { emailPaymentLines } from "@/core/payments/payment-line";
import { REFUND_STATUS_STALE_AFTER_MS } from "@/core/payments/refund-reversal-claim";
import { sweepStalePayouts } from "@/core/payouts/status";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import { PUBLISHED_CURRENCY } from "@/core/schemas";
import type { WebhookDeliveryResponse } from "@/core/schemas";
import {
	type SigningSecrets,
	signingSecrets,
	WebhookSecretUnreadableError,
} from "@/core/security/webhook-signing";
import { writeSmsContent } from "@/core/sms/writers";
import {
	dunningPolicyOf,
	recordInvoicePaymentFailure,
	runInvoicePaymentFailureEffects,
} from "@/core/subscriptions/dunning";
import type { RetryClass } from "@/core/subscriptions/retry-policy";
import { resolveBillingTimeZone } from "@/core/subscriptions/zoned-time";
import {
	failDeadTestClockAdvance,
	runTestClockAdvance,
} from "@/core/test-clocks/advance";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	CallbackIntakeJobData,
	EmailJobData,
	NotificationJobData,
	InternalQueues,
	InvoiceJobData,
	PaymentJobData,
	SubscriptionJobData,
	TestClockJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";
import { omit } from "@/core/utils/omit";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";
import {
	queueWebhookAlert,
	webhookAlertEmail,
	type WebhookAlert,
} from "@/core/webhooks/alerts";
import {
	disableWebhookEndpoint,
	isWebhookEndpointDueForDisable,
	resolveWebhookAutoDisable,
} from "@/core/webhooks/endpoint-health";

import { withProviderScope } from "../../providers/scope";
import {
	noopTracing,
	traceJob as traceQueueJob,
	type Tracing,
} from "../../tracing";
import {
	bullmq,
	delayedError,
	isUnrecoverableError,
	unrecoverableError,
} from "../bullmq";
import {
	DEFAULT_WEBHOOK_THROTTLE_MS,
	DEFAULT_WORKER_OPTIONS,
	getWebhookRetryDelay,
	MAX_WEBHOOK_ATTEMPTS,
	QUEUE_IDS,
	WEBHOOK_THROTTLE_JOB_AGE_CAP_MS,
	WEBHOOK_THROTTLE_STATUS_CODES,
} from "../constant";
import {
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
	enqueueInvoiceFinalize,
	enqueueSubscriptionRenewal,
	enqueueSubscriptionTrialEnd,
	requeueWebhookDelivery,
	webhookDeliveryJobData,
} from "../queues/jobs";
import { handleBenefitFulfillmentSweep } from "./benefit-fulfillment";
import { replayCallbackIntake } from "./callback-intake";
import { sendEmailOnce, UnconfirmedEmailDelivery } from "./email-send-guard";
import { emailSubmission, type QueuedEmail } from "./email-submission";
import {
	handleInvoiceAutoCharge,
	handleInvoiceDunningSweep,
	handleInvoiceFinalize,
	handleInvoiceVoid,
	settleExhaustedInvoiceAutoCharge,
} from "./invoices";
import { reportLedgerConservation } from "./ledger-conservation-log";
import { expireDueMeterCredits } from "./meter-credits";
import {
	handleAttemptCheck,
	handleAttemptExpire,
	handleAttemptRemainder,
	handleAttemptSend,
	handleAttemptSweep,
} from "./neutral-payment-jobs";
import { handlePayoutCheck, handlePayoutSend } from "./neutral-payouts";
import {
	handleNetworkCheck,
	handleObserve,
	handleReceiptRecheck,
	handleReceiptVerify,
} from "./neutral-receipts";
import { requeueRecordedRefundChecks } from "./neutral-refunds";
import { handleRefundCheck, handleRefundSend } from "./neutral-refunds";
import { recoverInvoiceCharges } from "./recover-invoice-charges";
import { dispatchRenewalReminder } from "./renewal-reminders";
import {
	ATTEMPT_FAILED_SOURCES as ATTEMPT_FAILED_INTENT_SOURCES,
	runOnRowClock,
	sweepDueRows,
} from "./shared";
import { shutdownWorker } from "./shutdown";
import { deliverSms, type QueuedSms } from "./sms-submission";
import {
	enqueueDueSubscriptionReminders,
	handleSubscriptionReminder,
} from "./subscription-reminders";
import {
	enqueueDueIncompleteExpiries,
	enqueueDueSubscriptionDunning,
	enqueueDueSubscriptionResumes,
	handleSubscriptionCancel,
	handleSubscriptionDunning,
	handleSubscriptionDunningReminder,
	handleSubscriptionIncompleteExpiry,
	handleSubscriptionPause,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
	handleSubscriptionTrialEnd,
} from "./subscriptions";
import { handleSubscriptionThresholdCheck } from "./threshold-check";
import { reconcileTransfers } from "./transfer-reconciliation";
import {
	isWebhookDeliveryFailureLogged,
	logWebhookDeliveryFailure,
	logWebhookPreviousSecretUnreadable,
	logWebhookSecretUnreadable,
} from "./webhook-delivery-log";
import {
	parseRetryAfter,
	postWebhook,
	storedWebhookResponseBody,
	validateWebhookDestination,
	webhookFailureMessage,
	webhookThrottleMessage,
} from "./webhook-request";
import { sweepLapsedX402Payments } from "./x402-lapsed-sweep";

export interface WorkerDependencies {
	context: PaymentContext;
	connection: ConnectionOptions;
	prefix?: string;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;

	breakers: ProviderCircuitBreakers;
	queues: InternalQueues;
	apiVersion: ApiVersion;
	webhookSecret: string;
	emailAdapter?: EmailAdapter;
	tracing?: Tracing;
}

export interface WorkerInstances {
	webhook: Worker;
	payment: Worker;
	invoice: Worker;
	subscription: Worker;
	email?: Worker;
	sms?: Worker;
	testClock?: Worker;
	callbackIntake: Worker;
}
const SCHEDULED_CHECK_BATCH_LIMIT = 100;

const IDEMPOTENCY_PURGE_BATCH_SIZE = 500;

const IDEMPOTENCY_PURGE_MAX_BATCHES = 20;

const RETENTION_PURGE_BATCH_SIZE = 500;

const RETENTION_PURGE_MAX_BATCHES = 20;

const WEBHOOK_SECRET_UNREADABLE_ERROR =
	"Endpoint signing secret does not open with the current instance secret";

const WEBHOOK_ENDPOINT_INACTIVE_ERROR =
	"Webhook endpoint disabled before delivery";

const WEBHOOK_LAST_ATTEMPT_UNFINISHED_ERROR =
	"The worker stopped during the last attempt before its result was saved";

const STALE_PROCESSING_WEBHOOK_MS = 10 * 60_000;

const CLAIM_SOURCES = webhookDeliveryLifecycle.sources({ type: "CLAIM" });

const SUCCEED_SOURCES = webhookDeliveryLifecycle.sources({ type: "SUCCEED" });

const ATTEMPT_FAILED_SOURCES = webhookDeliveryLifecycle.sources({
	type: "ATTEMPT_FAILED",
	retryable: true,
	attemptsExhausted: false,
});

const JOB_FAILED_SOURCES = webhookDeliveryLifecycle.sources({
	type: "JOB_FAILED",
	attemptsExhausted: false,
});

const RECOVER_STALE_SOURCES = webhookDeliveryLifecycle.sources({
	type: "RECOVER_STALE",
});

const ENDPOINT_INACTIVE_SOURCES = webhookDeliveryLifecycle.sources({
	type: "ENDPOINT_INACTIVE",
});

export const getQueueName = (id: keyof typeof QUEUE_IDS, prefix?: string) =>
	prefix ? `${prefix}-${QUEUE_IDS[id]}` : QUEUE_IDS[id];

const webhookRetryDelay = (
	err: Error | undefined,
	attemptsMade: number,
): number =>
	err instanceof WebhookDeliveryError && err.retryDelayMs !== undefined
		? err.retryDelayMs
		: getWebhookRetryDelay(attemptsMade);

// Recreated jobs restart BullMQ's counter. Save the deadline with the actual
// delivery attempt and reserve the failed listener for unexpected worker errors.
const recordedWebhookFailures = new WeakSet<Error>();
const webhookRetryAt = (delayMs: number) =>
	Math.floor((realClock.now().getTime() + delayMs) / 1000);

export const settleFailedWebhookDeliveryJob = async (
	job: Job<WebhookJobData>,
	internalAdapter: InternalAdapter,
	err: Error,
) => {
	if (job.data.type !== "delivery" || recordedWebhookFailures.has(err)) return;

	const { delivery_id } = job.data.data;
	const attempt = job.attemptsMade;
	const status = transitionWebhookDelivery(WebHookStatus.PROCESSING, {
		type: "JOB_FAILED",
		attemptsExhausted: attempt >= MAX_WEBHOOK_ATTEMPTS,
	});

	if (status !== WebHookStatus.FAILED) {
		const delay = webhookRetryDelay(err, attempt);

		await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
			delivery_id,
			JOB_FAILED_SOURCES,
			{
				status,
				next_retry_at: webhookRetryAt(delay),
			},
			attempt,
		);
	} else {
		const failed = await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
			delivery_id,
			JOB_FAILED_SOURCES,
			{
				status,
				next_retry_at: null,
			},
			attempt,
		);
		if (!failed) return;

		await internalAdapter.updateEventDelivery(stripPrefix(failed.event_id), {
			last_delivery_status: "FAILED",
		});
	}
};

export const sweepStaleRefunds = async (
	{
		context,
		internalAdapter,
		queues,
	}: Pick<WorkerDependencies, "context" | "internalAdapter" | "queues">,
	limit = SCHEDULED_CHECK_BATCH_LIMIT,
) => {
	const staleBefore = new Date(
		realClock.now().getTime() - REFUND_STATUS_STALE_AFTER_MS,
	);
	let reenqueued = 0;
	let rechecked = 0;
	const registry = context.paymentRegistry?.configured;
	if (registry) {
		const candidates = await internalAdapter.findStaleProcessingRefunds(
			staleBefore,
			limit,
			registry.refundSources.map((source) => source.registration),
		);
		const queued: string[] = [];
		try {
			for (const { id, action } of candidates) {
				if (action === "send") {
					await enqueueRefundSendJob(queues, { refund_id: id });
					reenqueued++;
				} else {
					await enqueueRefundCheckJob(
						queues,
						{
							refund_id: id,
							attempt: 0,
						},
						{ replaceDelayed: false },
					);
					rechecked++;
				}
				queued.push(id);
			}
		} finally {
			if (queued.length) await internalAdapter.touchProcessingRefunds(queued);
		}
	}
	const recorded = await requeueRecordedRefundChecks(
		{ context, internalAdapter },
		queues,
		limit,
	);
	return { reenqueued, rechecked, recorded };
};

const WEBHOOK_RECONCILE_PAGE = 100;

export const reconcileWebhookDeliveries = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
) => {
	const reEnqueue = (delivery: WebhookDeliveryResponse) =>
		requeueWebhookDelivery(queues, webhookDeliveryJobData(delivery));

	await internalAdapter.forEachPendingWebhookDeliveryPage(
		realClock.now(),
		WEBHOOK_RECONCILE_PAGE,
		async (page) => {
			await Promise.all(page.map(reEnqueue));
		},
	);

	const staleBefore = new Date(
		realClock.now().getTime() - STALE_PROCESSING_WEBHOOK_MS,
	);
	const stale = await internalAdapter.findStaleProcessingWebhookDeliveries(
		staleBefore,
		SCHEDULED_CHECK_BATCH_LIMIT,
	);

	await Promise.all(
		stale.map(async (delivery) => {
			if (delivery.attempts >= MAX_WEBHOOK_ATTEMPTS) {
				const failed =
					await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
						delivery.id,
						RECOVER_STALE_SOURCES,
						{
							status: transitionWebhookDelivery(WebHookStatus.PROCESSING, {
								type: "JOB_FAILED",
								attemptsExhausted: true,
							}),
							error: WEBHOOK_LAST_ATTEMPT_UNFINISHED_ERROR,
							next_retry_at: null,
						},
						delivery.attempts,
					);
				if (failed) {
					await internalAdapter.updateEventDelivery(
						stripPrefix(failed.event_id),
						{ last_delivery_status: "FAILED" },
					);
				}
				return;
			}
			const reclaimed =
				await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
					delivery.id,
					RECOVER_STALE_SOURCES,
					{ status: WebHookStatus.PENDING },
				);
			if (reclaimed) await reEnqueue(delivery);
		}),
	);
};

export const workerOpts = (
	connection: ConnectionOptions,
	key: keyof InternalQueues,
) => {
	const mechanics = DEFAULT_WORKER_OPTIONS[key];
	return {
		connection,
		concurrency: mechanics.concurrency,
		limiter: mechanics.limiter,
	};
};

const loggedUnknownJobs = new WeakSet<Error>();

export const logWorkerJobFailure = (
	name: string,
	job: Pick<Job, "id" | "attemptsMade"> | undefined,
	err: Error,
) => {
	if (isWebhookDeliveryFailureLogged(err) || loggedUnknownJobs.has(err)) return;
	createWorkerLog({
		queue: {
			queueName: name,
			jobId: job?.id ? String(job.id) : null,
			attempt: job?.attemptsMade ?? null,
			workerName: `${name}-worker`,
		},
		outcome: "failed",
	}).error(err, { error: { message: err.message } });
};

export const failUnknownJob = async (
	job: Pick<
		Job,
		"queueName" | "id" | "name" | "attemptsStarted" | "moveToDelayed"
	>,
	_token: string | undefined,
	data: never | { type: never },
): Promise<never> => {
	const { type }: { type: unknown } = data;
	const message = `Unknown ${job.queueName} job type: ${String(type)}`;
	const error = unrecoverableError(message);
	createWorkerLog({
		queue: {
			queueName: job.queueName,
			jobId: job.id ?? null,
			workerName: `${job.queueName}-worker`,
		},
		outcome: "failed",
	}).error(error, {
		details: {
			job_type: String(type),
			job_name: job.name,
			attempts_started: job.attemptsStarted,
		},
	});
	loggedUnknownJobs.add(error);
	throw error;
};

export const createWorkers = (deps: WorkerDependencies): WorkerInstances => {
	const { Worker: BullWorker } = bullmq();
	const {
		connection,
		prefix,
		adapter,
		internalAdapter,

		breakers,
		queues,
		apiVersion,
		webhookSecret,
		emailAdapter,
	} = deps;
	const tracing = deps.tracing ?? noopTracing;
	// A Redis event can arrive on an async resource created outside this app.
	const traceJob: typeof traceQueueJob = (tracer, queue, processor) =>
		traceQueueJob(tracer, queue, (job, ...args) =>
			withProviderScope(deps.context.paymentRegistry, () =>
				processor(job, ...args),
			),
		);

	const webhookTimeout = deps.context.options.webhooks?.timeoutMs ?? 10000;
	const webhookAutoDisable = resolveWebhookAutoDisable(
		deps.context.options.webhooks?.autoDisable,
	);
	const retention = resolveRetentionOptions(deps.context.options.retention);

	const deliverWebhook = async (
		job: Job<WebhookJobData>,
		{ delivery_id }: WebhookDeliveryJobData,
		token: string | undefined,
	) => {
		const queueLog = {
			queueName: "webhook",
			jobId: job.id ? String(job.id) : null,
			attempt: job.attemptsMade,
			workerName: "webhook-worker",
		};
		const deliveryId = addPrefix("webhook_deliveries", delivery_id);

		const found = await internalAdapter.findWebhookDeliveryForSend(delivery_id);
		if (!found) {
			createWorkerLog({ queue: queueLog, outcome: "ignored" }).info(
				`Webhook delivery ${deliveryId} not found; skipping.`,
			);
			return;
		}

		const { delivery, endpoint } = found;
		const sendAt = realClock.now();
		const health = endpoint
			? webhookEndpointHealth(
					{
						deleted: endpoint.deleted,
						isActive: endpoint.is_active,
						disabledReason: endpoint.disabled_reason,
						failingSince: endpoint.failing_since,
						throttledUntil: endpoint.throttled_until,
					},
					sendAt,
				)
			: ({ status: "deleted" } as const);
		if (
			!endpoint ||
			health.status === "deleted" ||
			health.status === "disabled"
		) {
			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				ENDPOINT_INACTIVE_SOURCES,
				{
					status: WebHookStatus.FAILED,
					error: WEBHOOK_ENDPOINT_INACTIVE_ERROR,
					next_retry_at: null,
				},
			);
			breakers.webhook.evict(stripPrefix(delivery.endpoint_id));
			return;
		}

		const endpointId = addPrefix("webhook_endpoints", endpoint.id);
		if (
			health.status === "throttled" &&
			webhookDeliveryLifecycle.can(delivery.status, { type: "THROTTLE" }) &&
			sendAt.getTime() - job.timestamp < WEBHOOK_THROTTLE_JOB_AGE_CAP_MS
		) {
			const throttledUntil = health.until;
			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				[delivery.status],
				{
					status: transitionWebhookDelivery(delivery.status, {
						type: "THROTTLE",
					}),
					next_retry_at: Math.floor(throttledUntil.getTime() / 1000),
				},
			);
			createWorkerLog({ queue: queueLog, outcome: "degraded" }).info(
				`Webhook delivery ${deliveryId} to ${endpointId} waits until ${throttledUntil.toISOString()} while the endpoint is throttled.`,
			);
			await job.moveToDelayed(throttledUntil.getTime(), token);
			throw delayedError();
		}

		const attempt = Math.max(job.attemptsMade, delivery.attempts) + 1;
		const claimed = await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
			delivery_id,
			CLAIM_SOURCES,
			{
				status: WebHookStatus.PROCESSING,
				url: endpoint.url,
				attempts: attempt,
			},
			delivery.attempts,
		);
		if (!claimed) {
			createWorkerLog({ queue: queueLog, outcome: "ignored" }).info(
				`Webhook delivery ${deliveryId} not claimable (already delivered or in flight); skipping.`,
			);
			return;
		}

		const attemptsExhausted = attempt >= MAX_WEBHOOK_ATTEMPTS;
		const eventId = stripPrefix(delivery.event_id);
		const payload = delivery.payload;
		const eventType = String(payload.type);

		let signing: SigningSecrets;
		try {
			signing = signingSecrets(endpoint, webhookSecret, sendAt);
		} catch (error) {
			if (!(error instanceof WebhookSecretUnreadableError)) throw error;
			const status = transitionWebhookDelivery(WebHookStatus.PROCESSING, {
				type: "ATTEMPT_FAILED",
				retryable: true,
				attemptsExhausted,
			});
			const retryDelayMs = getWebhookRetryDelay(attempt);
			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				ATTEMPT_FAILED_SOURCES,
				{
					status,
					error: WEBHOOK_SECRET_UNREADABLE_ERROR,
					attempts: attempt,
					next_retry_at:
						status === WebHookStatus.FAILED
							? null
							: webhookRetryAt(retryDelayMs),
				},
				attempt,
			);
			const failure = new WebhookDeliveryError(
				WEBHOOK_SECRET_UNREADABLE_ERROR,
				true,
				{
					retryDelayMs,
					countsAsEndpointFailure: false,
				},
			);
			logWebhookSecretUnreadable({
				endpointId,
				deliveryId,
				attempt,
				error: failure,
			});
			recordedWebhookFailures.add(failure);
			throw failure;
		}
		if (signing.previousUnreadable) {
			logWebhookPreviousSecretUnreadable({ endpointId, deliveryId, attempt });
		}

		const body = JSON.stringify(
			omit(payload, [
				"delivery_count",
				"idempotency_key",
				"last_delivered_at",
				"last_delivery_status",
				"successful_deliveries",
				"failed_deliveries",
			]),
		);
		const payloadApiVersion = z
			.object({ api_version: z.string().min(1) })
			.safeParse(payload);
		const storedApiVersion =
			(payloadApiVersion.success
				? payloadApiVersion.data.api_version
				: undefined) ??
			(await internalAdapter.findEventById(eventId))?.api_version ??
			apiVersion;
		let headers: Record<string, string> = {};
		const breaker = breakers.webhook.get(endpoint.id, webhookTimeout);

		const start = realClock.now().getTime();
		let statusCode: number | null = null;
		let responseBody: string | null = null;

		try {
			try {
				headers = await webhookDeliveryHeaders({
					ed25519: deps.context.options.webhooks?.ed25519,
					secrets: signing.secrets,
					deliveryId,
					body,
					eventType,
					apiVersion: storedApiVersion,
					trigger: delivery.trigger,
					attempt,
					endpointId,
				});
			} catch {
				throw new WebhookDeliveryError("Webhook signing failed", true, {
					countsAsEndpointFailure: false,
				});
			}
			await validateWebhookDestination(endpoint.url);

			// SAFETY: breaker.fire forwards the Response returned by postWebhook.
			const response = (await breaker.fire(() =>
				postWebhook(endpoint.url, { headers, body, timeoutMs: webhookTimeout }),
			)) as Response;
			statusCode = response.status;

			const responseTime = realClock.now().getTime() - start;
			const rawResponseBody = await response.text().catch(() => "");
			responseBody = storedWebhookResponseBody(rawResponseBody);
			const responseSummary =
				rawResponseBody === "" ? "No body" : rawResponseBody.slice(0, 512);

			if (response.status >= 200 && response.status < 300) {
				const recorded =
					await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
						delivery_id,
						SUCCEED_SOURCES,
						{
							status: WebHookStatus.SUCCEEDED,
							status_code: response.status,
							response_body: responseBody,
							response_time_ms: responseTime,
							headers,
							error: null,
							attempts: attempt,
							next_retry_at: null,
							delivered_at: getCurrentUnixTimestamp(),
						},
					);

				if (recorded) {
					await internalAdapter.incrementEventDeliveryCounters(eventId, {
						succeeded: true,
						status: "SUCCEEDED",
					});
				}

				if (endpoint.failing_since !== null) {
					await internalAdapter.resetWebhookEndpointFailures(endpoint.id);
				}

				return;
			}

			if (response.status === 410) {
				throw new WebhookDeliveryError(
					webhookFailureMessage(response, responseSummary),
					false,
					{ disableEndpoint: "gone" },
				);
			}

			const failedAt = realClock.now();
			const throttled = WEBHOOK_THROTTLE_STATUS_CODES.has(response.status);
			const retryAfterMs =
				throttled || response.status >= 500
					? parseRetryAfter(response.headers.get("retry-after"), failedAt)
					: null;
			const retryDelayMs = Math.max(
				getWebhookRetryDelay(attempt),
				retryAfterMs ?? 0,
			);

			if (!throttled) {
				throw new WebhookDeliveryError(
					webhookFailureMessage(response, responseSummary),
					true,
					{ retryAfterMs: retryAfterMs ?? undefined, retryDelayMs },
				);
			}

			const until = new Date(
				failedAt.getTime() + (retryAfterMs ?? DEFAULT_WEBHOOK_THROTTLE_MS),
			);
			await internalAdapter.throttleWebhookEndpoint(endpoint.id, until);
			throw new WebhookDeliveryError(
				webhookThrottleMessage(response.status, until, retryAfterMs),
				true,
				{
					retryAfterMs: retryAfterMs ?? undefined,
					retryDelayMs,
					countsAsEndpointFailure: false,
				},
			);
		} catch (err) {
			const failure =
				err instanceof WebhookDeliveryError
					? err
					: new WebhookDeliveryError(
							err instanceof Error ? err.message : String(err),
							true,
							{ countsAsEndpointFailure: !isBreakerRefusal(err) },
						);
			if (failure.retryable && failure.retryDelayMs === undefined) {
				failure.retryDelayMs = getWebhookRetryDelay(attempt);
			}

			logWebhookDeliveryFailure({
				endpointId,
				deliveryId,
				eventType,
				attempt,
				maxAttempts: MAX_WEBHOOK_ATTEMPTS,
				statusCode,
				error: failure,
				final: !failure.retryable || attemptsExhausted,
			});

			const status = transitionWebhookDelivery(WebHookStatus.PROCESSING, {
				type: "ATTEMPT_FAILED",
				retryable: failure.retryable,
				attemptsExhausted,
			});
			const attemptFailurePatch: Parameters<
				InternalAdapter["updateWebhookDeliveryStatusIfCurrent"]
			>[2] = {
				status,
				status_code: statusCode,
				response_body: responseBody,
				response_time_ms: realClock.now().getTime() - start,
				headers,
				error: failure.message.slice(0, 1024),
				attempts: attempt,
			};
			attemptFailurePatch.next_retry_at =
				status === WebHookStatus.FAILED
					? null
					: webhookRetryAt(webhookRetryDelay(failure, attempt));
			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				ATTEMPT_FAILED_SOURCES,
				attemptFailurePatch,
				attempt,
			);

			await internalAdapter.incrementEventDeliveryCounters(eventId, {
				succeeded: false,
				status: "FAILED",
			});

			const requestId = `job:${job.id}`;
			if (failure.disableEndpoint === "gone") {
				const disabled = await disableWebhookEndpoint(
					deps.context,
					endpoint.id,
					WebhookEndpointDisabledReason.GONE,
					{
						failingSince: endpoint.failing_since,
						lastStatusCode: statusCode,
						requestId,
					},
				);
				if (disabled)
					await queueWebhookAlert(
						deps.context,
						queues,
						{ endpointId, state: "disabled", status: statusCode },
						deliveryId,
					);
				breakers.webhook.evict(endpoint.id);
			} else if (
				failure.countsAsEndpointFailure &&
				delivery.trigger !== WebHookTrigger.MANUAL
			) {
				const failedAt = realClock.now();
				const failing = await internalAdapter.recordWebhookEndpointFailure(
					endpoint.id,
					failedAt,
				);
				if (failing?.became_failing) {
					await queueWebhookAlert(
						deps.context,
						queues,
						{ endpointId, state: "failing", status: statusCode },
						deliveryId,
					);
					const failingEvent = await internalAdapter.createEvent({
						type: EventsEnum.WEBHOOK_ENDPOINT_DELIVERY_FAILING,
						data: {
							webhook_endpoint: failing.endpoint,
							failing_since: Math.floor(failing.failing_since.getTime() / 1000),
							last_status_code: statusCode,
						},
						object_type: "webhook_endpoint",
						object_id: failing.endpoint.id,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.WEBHOOK_ENDPOINT_DELIVERY_FAILING,
							`${stripPrefix(endpoint.id)}:${failing.failing_since.getTime()}`,
						),
					});
					await enqueueWebhookDeliveriesForEvent(failingEvent, {
						internalAdapter,
						internalQueues: queues,
					});
				}
				if (
					failing &&
					isWebhookEndpointDueForDisable(webhookAutoDisable, failing, failedAt)
				) {
					const disabled = await disableWebhookEndpoint(
						deps.context,
						endpoint.id,
						WebhookEndpointDisabledReason.FAILING,
						{
							failingSince: failing.failing_since,
							lastStatusCode: statusCode,
							requestId,
						},
					);
					if (disabled)
						await queueWebhookAlert(
							deps.context,
							queues,
							{ endpointId, state: "disabled", status: statusCode },
							deliveryId,
						);
					breakers.webhook.evict(endpoint.id);
				}
			}

			if (!failure.retryable) return;

			recordedWebhookFailures.add(failure);
			throw failure;
		}
	};

	const subscriptionWorker = new BullWorker<SubscriptionJobData>(
		getQueueName("QUEUE_SUBSCRIPTION", prefix),
		traceJob(
			tracing,
			"subscription",
			async (job: Job<SubscriptionJobData>, token?: string) => {
				switch (job.data.type) {
					case "renewal":
						return handleSubscriptionRenewal(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "trial_end":
						return handleSubscriptionTrialEnd(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "dunning":
						return handleSubscriptionDunning(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
							token,
						);
					case "dunning_reminder":
						return handleSubscriptionDunningReminder(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
							token,
						);
					case "cancel":
						return handleSubscriptionCancel(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "pause":
						return handleSubscriptionPause(
							deps.context,
							job,
							internalAdapter,
							adapter,
							apiVersion,
						);
					case "resume":
						return handleSubscriptionResume(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "incomplete_expiry":
						return handleSubscriptionIncompleteExpiry(
							deps.context,
							job,
							internalAdapter,
							adapter,
							apiVersion,
						);
					case "reminder":
						return handleSubscriptionReminder(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "threshold_check":
						return handleSubscriptionThresholdCheck(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "renewal_check": {
						const enqueueRenewal = (subscription: {
							id: string;
							current_period_end: number;
						}) =>
							enqueueSubscriptionRenewal(queues, {
								subscription_id: subscription.id,
								period_end: new Date(
									subscription.current_period_end * 1000,
								).toISOString(),
							});
						const renewals = await sweepDueRows(
							deps.context,
							"renewal",
							SCHEDULED_CHECK_BATCH_LIMIT,
							(page) =>
								internalAdapter.findSubscriptionsDueForRenewal(now(), page),
							enqueueRenewal,
						);
						const finalInvoices = await sweepDueRows(
							deps.context,
							"final_invoice",
							SCHEDULED_CHECK_BATCH_LIMIT,
							(page) =>
								internalAdapter.findSubscriptionsDueForFinalInvoice(
									now(),
									page,
								),
							enqueueRenewal,
						);
						const usageInvoices = await sweepDueRows(
							deps.context,
							"usage_invoice",
							SCHEDULED_CHECK_BATCH_LIMIT,
							(page) =>
								internalAdapter.findSubscriptionsDueForUsageInvoice(
									now(),
									page,
								),
							enqueueRenewal,
						);
						return {
							due: renewals.due + finalInvoices.due + usageInvoices.due,
							enqueued:
								renewals.enqueued +
								finalInvoices.enqueued +
								usageInvoices.enqueued,
						};
					}
					case "trial_end_check":
						return sweepDueRows(
							deps.context,
							"trial_end",
							SCHEDULED_CHECK_BATCH_LIMIT,
							(page) =>
								internalAdapter.findSubscriptionsWithExpiringTrials(
									now(),
									page,
								),
							(subscription) =>
								enqueueSubscriptionTrialEnd(queues, {
									subscription_id: subscription.id,
								}),
						);
					case "resume_check":
						return enqueueDueSubscriptionResumes(
							internalAdapter,
							queues,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "dunning_check":
						return enqueueDueSubscriptionDunning(
							internalAdapter,
							queues,
							SCHEDULED_CHECK_BATCH_LIMIT,
							deps.context.dunning,
						);
					case "incomplete_expiry_check":
						return enqueueDueIncompleteExpiries(
							internalAdapter,
							queues,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "reminder_check":
						return enqueueDueSubscriptionReminders(
							deps.context,
							adapter,
							queues,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "meter_credit_expiry_check":
						return expireDueMeterCredits(
							deps.context,
							internalAdapter,
							adapter,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "benefit_grant_expiry_check":
						return expireDueBenefitGrants(
							deps.context,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "meter_usage_rebuild":
						return internalAdapter.rebuildMeterUsageRollups(
							job.data.data.meter_id,
							job.data.data.customer_id,
							job.data.data.mark_ready,
						);
					case "benefit_fulfillment_sweep":
						await sweepDueRows(
							deps.context,
							"subscription_benefits",
							100,
							(page) =>
								internalAdapter.listPendingPluginHookDeliveries({
									...page,
									benefitsBefore: realClock.now(),
								}),
							(work) => deliverBenefitWork(deps.context, work),
						);
						return handleBenefitFulfillmentSweep(
							deps.context,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					default:
						return failUnknownJob(job, token, job.data);
				}
			},
		),
		workerOpts(connection, "subscription"),
	);

	const invoiceWorker = new BullWorker<InvoiceJobData>(
		getQueueName("QUEUE_INVOICE", prefix),
		traceJob(
			tracing,
			"invoice",
			async (job: Job<InvoiceJobData>, token?: string) => {
				switch (job.data.type) {
					case "finalize":
						return handleInvoiceFinalize(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					case "auto_charge":
						return handleInvoiceAutoCharge(
							deps.context,
							job,
							internalAdapter,
							queues,
							adapter,
							token,
						);
					case "void":
						return handleInvoiceVoid(
							deps.context,
							job,
							internalAdapter,
							adapter,
							apiVersion,
						);
					case "auto_finalize_check":
						await recoverInvoiceCharges(deps.context, internalAdapter, queues);
						return sweepDueRows(
							deps.context,
							"auto_finalize",
							SCHEDULED_CHECK_BATCH_LIMIT,
							(page) =>
								internalAdapter.findInvoicesDueForAutoFinalize(now(), page),
							(invoice) =>
								enqueueInvoiceFinalize(queues, { invoice_id: invoice.id }),
						);
					case "invoice_dunning_sweep":
						return handleInvoiceDunningSweep(
							deps.context,
							internalAdapter,
							queues,
							adapter,
							apiVersion,
						);
					default:
						return failUnknownJob(job, token, job.data);
				}
			},
		),
		workerOpts(connection, "invoice"),
	);

	const webhookWorker = new BullWorker<WebhookJobData>(
		getQueueName("QUEUE_WEBHOOK_DELIVERY", prefix),
		traceJob(
			tracing,
			"webhook",
			async (job: Job<WebhookJobData>, token?: string) => {
				switch (job.data.type) {
					case "reconcile_pending":
						await reconcileWebhookDeliveries(internalAdapter, queues);
						return;
					case "delivery":
						return deliverWebhook(job, job.data.data, token);
					default:
						return failUnknownJob(job, token, job.data);
				}
			},
		),
		{
			...workerOpts(connection, "webhook"),
			settings: {
				backoffStrategy: (attemptsMade: number, _type?: string, err?: Error) =>
					webhookRetryDelay(err, attemptsMade),
			},
		},
	);

	const onFinalFailure = <T>(
		worker: Worker<T>,
		operation: string,
		// STRUCTURAL: awaited only for completion; settle callbacks return handler-specific values that Promise<void> would reject.
		settle: (job: Job<T>, err: Error) => Promise<unknown>,
	) => {
		worker.on("failed", async (job, err) => {
			if (!job) return;
			try {
				await settle(job, err);
			} catch (settleError) {
				deps.context.logger.error(
					settleError instanceof Error
						? settleError
						: new Error(String(settleError)),
					{
						details: {
							operation,
							queue: job.queueName,
							jobId: job.id ?? null,
							jobName: job.name,
						},
					},
				);
			}
		});
	};

	onFinalFailure(webhookWorker, "webhook_delivery_failed", (job, err) =>
		settleFailedWebhookDeliveryJob(job, internalAdapter, err),
	);

	const paymentWorkerShutdown = new AbortController();
	const paymentWorker = new BullWorker<PaymentJobData>(
		getQueueName("QUEUE_PAYMENT", prefix),
		traceJob(
			tracing,
			"payment",
			async (job: Job<PaymentJobData>, token?: string) => {
				const neutralDeps = {
					context: deps.context,
					adapter,
					internalAdapter,
					queues,
					apiVersion,
					job,
					token,
					signal: paymentWorkerShutdown.signal,
				};
				switch (job.data.type) {
					case "attempt_send":
						return handleAttemptSend(job.data.data, neutralDeps);
					case "attempt_check":
						return handleAttemptCheck(job.data.data, neutralDeps);
					case "attempt_expire":
						return handleAttemptExpire(job.data.data, neutralDeps);
					case "attempt_remainder":
						return handleAttemptRemainder(job.data.data, neutralDeps);
					case "reconcile_transfers":
						return reconcileTransfers(
							deps.context,
							job.data.source,
							paymentWorkerShutdown.signal,
						);
					case "attempt_sweep":
						return handleAttemptSweep(
							internalAdapter,
							queues,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "x402_lapsed_sweep":
						return sweepLapsedX402Payments(
							neutralDeps,
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "receipt_verify":
						return handleReceiptVerify(job.data.data, neutralDeps);
					case "receipt_recheck":
						return handleReceiptRecheck(job.data.data, neutralDeps);
					case "network_check":
						return handleNetworkCheck(job.data.data, neutralDeps);
					case "observe":
						return handleObserve(job.data.data, neutralDeps);
					case "refund_send":
						return handleRefundSend(job.data.data, neutralDeps);
					case "refund_check":
						return handleRefundCheck(job.data.data, neutralDeps);
					case "payout_send":
						return handlePayoutSend(job.data.data, neutralDeps);
					case "payout_check":
						return handlePayoutCheck(job.data.data, neutralDeps);

					case "payout_status_sweep":
						return sweepStalePayouts(deps.context, internalAdapter, queues, {
							limit: SCHEDULED_CHECK_BATCH_LIMIT,
							onError: (payoutId, error) => {
								createWorkerLog({
									queue: {
										queueName: "payment",
										jobId: job.id ? String(job.id) : null,
										workerName: "payment-worker",
									},
									outcome: "degraded",
								}).error(error, {
									idempotency: { scope: "payout.sweep", key: payoutId },
								});
							},
						});

					case "ledger_conservation_check": {
						const jobId = job.id ? String(job.id) : null;
						const findings = await checkLedgerConservation(adapter);
						const violations = reportLedgerConservation(findings, jobId);
						await recordLedgerFindings(deps.context, findings, jobId);
						return { violations };
					}
					case "revenue_recognition_sweep":
						return {
							recognized: await recognizeDueRevenue(
								adapter,
								realClock.now(),
								SCHEDULED_CHECK_BATCH_LIMIT,
							),
						};
					case "checkout_session_expiry_sweep":
						return sweepExpiredCheckoutSessions(
							deps.context,
							now(),
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "agent_order_approval_expiry_sweep":
						return sweepExpiredAgentOrders(
							deps.context,
							now(),
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					case "idempotency_record_purge":
						return {
							purged: await purgeExpiredIdempotencyRecords(
								{ internalAdapter },
								{
									now: realClock.now(),
									batchSize: IDEMPOTENCY_PURGE_BATCH_SIZE,
									maxBatches: IDEMPOTENCY_PURGE_MAX_BATCHES,
								},
							),
						};
					case "retention_purge":
						return runRetentionPurge(
							{ internalAdapter },
							{
								now: realClock.now(),
								retention,
								batchSize: RETENTION_PURGE_BATCH_SIZE,
								maxBatches: RETENTION_PURGE_MAX_BATCHES,
							},
						);
					case "refund_status_sweep":
						return sweepStaleRefunds(deps);
					default:
						return failUnknownJob(job, token, job.data);
				}
			},
		),
		workerOpts(connection, "payment"),
	);
	paymentWorker.on("closing", () => {
		if (!paymentWorkerShutdown.signal.aborted) {
			paymentWorkerShutdown.abort(new Error("Payment worker shutting down"));
		}
	});

	onFinalFailure(paymentWorker, "payment_job_failed", async (job, err) => {
		if (job.data.type !== "attempt_send") {
			return;
		}

		const maxAttempts = job.opts.attempts ?? 1;
		const unrecoverable = isUnrecoverableError(err);
		if (!unrecoverable && job.attemptsMade < maxAttempts) {
			return;
		}

		if (job.data.type === "attempt_send") {
			const attempt = await internalAdapter.findPaymentAttempt(
				job.data.data.attempt_id,
			);
			if (attempt && attempt.status === "STARTED" && attempt.sent_at === null) {
				const existingIntent = await internalAdapter.findPaymentIntentById(
					attempt.payment_intent_id,
				);
				await runOnRowClock(
					internalAdapter,
					existingIntent?.test_clock_id ?? null,
					async () => {
						const paymentError = paymentErrorFromCause(
							deps.context,
							{ provider: attempt.provider },
							err,
							now(),
							"payment_initiation_failed",
						);
						const failed = await atomicStateChange(adapter, internalAdapter, {
							requireTransaction: true,
							execute: async () => {
								if (existingIntent?.invoice_id) {
									await internalAdapter.lockInvoiceWithOwners(
										existingIntent.invoice_id,
									);
								}
								await internalAdapter.lockPaymentIntent(
									attempt.payment_intent_id,
								);
								const attempts =
									await internalAdapter.lockPaymentAttemptsForIntent(
										attempt.payment_intent_id,
									);
								const current = attempts.find((row) => row.id === attempt.id);
								if (
									!current ||
									current.status !== "STARTED" ||
									current.sent_at !== null
								) {
									return { paymentIntent: null, invoiceFailure: null };
								}
								const moved =
									await internalAdapter.updatePaymentAttemptStatusIfCurrent(
										attempt.id,
										["STARTED"],
										{ status: "FAILED", last_error: paymentError },
									);
								if (!moved) {
									return { paymentIntent: null, invoiceFailure: null };
								}
								const paymentIntent =
									await internalAdapter.updatePaymentIntentStatusIfCurrent(
										attempt.payment_intent_id,
										ATTEMPT_FAILED_INTENT_SOURCES,
										{
											status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
										},
									);
								const invoiceFailure = paymentIntent
									? await recordInvoicePaymentFailure(
											internalAdapter,
											paymentIntent,
											{
												apiVersion,
												requestId: `job:${job.id}`,
												attemptId: attempt.id,
												error: {
													code: paymentError.code,
													message: paymentError.message,
												},
												dunning: dunningPolicyOf(deps.context),
											},
										)
									: null;
								return { paymentIntent, invoiceFailure };
							},
							event: ({ paymentIntent }) =>
								paymentIntent
									? {
											type: EventsEnum.PAYMENT_INTENT_FAILED,
											data: {
												payment_intent: paymentIntent,
												error: paymentError,
											},
											object_type: "payment_intent",
											object_id: paymentIntent.id,
											api_version: apiVersion,
											request_id: `job:${job.id}`,
											idempotency_key: generateEventIdempotencyKey(
												EventsEnum.PAYMENT_INTENT_FAILED,
												`${paymentIntent.id}:${attempt.id}`,
											),
										}
									: null,
						});
						await runInvoicePaymentFailureEffects(
							deps.context,
							failed.result.invoiceFailure,
						);
					},
				);
			}
			return;
		}
	});

	onFinalFailure(invoiceWorker, "invoice_job_failed", async (job, err) => {
		if (job.data.type !== "auto_charge") return;
		const maxAttempts = job.opts.attempts ?? 1;
		if (!isUnrecoverableError(err) && job.attemptsMade < maxAttempts) {
			return;
		}
		await settleExhaustedInvoiceAutoCharge(
			deps.context,
			internalAdapter,
			adapter,
			job,
			err,
		);
	});

	const dueDateTimeZone = async (
		email: NotificationJobData,
	): Promise<string> => {
		const invoiceId =
			email.type === "invoice.reminder" ||
			(email.type === "invoice.finalized" && email.data.due_date !== undefined)
				? email.data.invoice_id
				: null;
		const invoiceZone = invoiceId
			? await internalAdapter.findInvoiceBillingTimeZone(invoiceId)
			: null;
		return (
			invoiceZone ??
			resolveBillingTimeZone({
				defaultTimeZone: deps.context.options.billingTimeZone,
			})
		);
	};

	const renderEmail = async (data: EmailJobData | WebhookAlert) => {
		if (data.type === "webhook.alert") return webhookAlertEmail(data);
		const timeZone = await dueDateTimeZone(data);
		const resolved = await resolveEmailJobPaymentLines(deps, data);
		return applyEmailBrand(
			await writeEmailContent(
				deps.context.options.emailWriters,
				resolved,
				timeZone,
				buildEmailContent(resolved.type, resolved.data, timeZone),
				emailAdapter?.brand,
			),
			emailAdapter?.brand,
		);
	};

	const sms = deps.context.smsSender;
	const smsWorker = sms
		? new BullWorker<QueuedSms>(
				getQueueName("QUEUE_SMS", prefix),
				traceJob(tracing, "sms", async (job: Job<QueuedSms>, token?: string) =>
					deliverSms(deps.context, sms, job, token, async (data) => {
						const timeZone = await dueDateTimeZone(data);
						const resolved =
							data.type === "invoice.paid"
								? await resolveEmailJobPaymentLines(deps, data)
								: data;
						return writeSmsContent(
							deps.context.options.smsWriters,
							resolved,
							timeZone,
						);
					}),
				),
				workerOpts(connection, "sms"),
			)
		: undefined;
	const emailWorker = emailAdapter
		? new BullWorker<QueuedEmail>(
				getQueueName("QUEUE_EMAIL", prefix),
				traceJob(
					tracing,
					"email",
					async (job: Job<QueuedEmail>, token?: string) => {
						const { data } = job;
						switch (data.type) {
							case "webhook.alert":
							case "invoice.finalized":
							case "invoice.reminder":
							case "invoice.paid":
							case "credit_note.issued":
							case "invoice.payment_failed":
							case "invoice.payment_retry_upcoming":
							case "subscription.unpaid":
							case "invoice.upcoming":
							case "subscription.trial_ending":
							case "subscription.cancel_scheduled":
							case "subscription.canceled":
							case "benefits.ready":
							case "usage_alert.threshold_reached":
								break;
							default:
								return failUnknownJob(job, token, data);
						}
						const reminder =
							data.type === "invoice.payment_retry_upcoming" &&
							currencySupportsPushPrompt(
								data.data.currency ?? PUBLISHED_CURRENCY,
							)
								? data
								: null;
						const receiptId = reminder?.delivery_id;
						const { prepare, keyed, canReplay } = emailSubmission(
							deps.context,
							emailAdapter,
							job,
							reminder,
							() => renderEmail(data),
						);
						try {
							const prepared = keyed && !receiptId ? await prepare() : null;
							const result = await sendEmailOnce(
								{
									redis: deps.context.options.redis,
									logger: deps.context.logger,
									jobId: receiptId ? undefined : job.id,
									canReplay,
								},
								async () => {
									if (!reminder) {
										const send = prepared ?? (await prepare());
										return send();
									}
									return dispatchRenewalReminder(
										deps.context,
										internalAdapter,
										reminder,
										prepared ? async () => prepared : prepare,
										async (due) => {
											await job.moveToDelayed(due.getTime(), token);
											throw delayedError();
										},
										keyed,
									);
								},
							);
							if (
								result &&
								emailAdapter.getDelivery &&
								data.type !== "webhook.alert" &&
								"invoice_id" in data.data
							)
								await recordInvoiceEmail(deps.context, data, result);
							return result;
						} catch (error) {
							const message =
								error instanceof Error ? error.message : String(error);
							const permanent =
								error instanceof UnconfirmedEmailDelivery ||
								error instanceof EmailWriterOutputError ||
								isUnrecoverableError(error) ||
								(error instanceof EmailDeliveryError && !error.retryable);
							if (permanent) {
								if (receiptId)
									await internalAdapter.failPluginHookDelivery(
										receiptId,
										message,
									);
								throw unrecoverableError(message);
							}
							throw error;
						}
					},
				),
				workerOpts(connection, "email"),
			)
		: undefined;
	const testClockWorker = queues.testClock
		? new BullWorker<TestClockJobData>(
				getQueueName("QUEUE_TEST_CLOCK", prefix),
				traceJob(
					tracing,
					"test_clock",
					async (job: Job<TestClockJobData>, token?: string) => {
						switch (job.data.type) {
							case "test_clock_advance":
								return runTestClockAdvance(deps, job.data.data.test_clock_id);
							default:
								return failUnknownJob(job, token, { type: job.data.type });
						}
					},
				),
				workerOpts(connection, "testClock"),
			)
		: undefined;
	testClockWorker?.on("failed", async (job, error) => {
		if (!job) return;
		try {
			await failDeadTestClockAdvance(deps, job.data.data.test_clock_id, error);
		} catch (settleError) {
			deps.context.logger.error(
				settleError instanceof Error
					? settleError
					: new Error(String(settleError)),
				{
					details: {
						operation: "test_clock_advance",
						testClockId: job.data.data.test_clock_id,
					},
				},
			);
		}
	});
	const callbackIntakeWorker = new BullWorker<CallbackIntakeJobData>(
		getQueueName("QUEUE_CALLBACK_INTAKE", prefix),
		traceJob(tracing, "callback_intake", replayCallbackIntake(deps.context)),
		workerOpts(connection, "callbackIntake"),
	);
	const workers: WorkerInstances = {
		webhook: webhookWorker,
		payment: paymentWorker,
		invoice: invoiceWorker,
		subscription: subscriptionWorker,
		callbackIntake: callbackIntakeWorker,
	};
	if (smsWorker) workers.sms = smsWorker;
	if (emailWorker) {
		workers.email = emailWorker;
	}
	if (testClockWorker) {
		workers.testClock = testClockWorker;
	}
	const workerEntries: [keyof WorkerInstances, Worker | undefined][] = [
		["webhook", workers.webhook],
		["payment", workers.payment],
		["invoice", workers.invoice],
		["subscription", workers.subscription],
		["callbackIntake", workers.callbackIntake],
		["email", workers.email],
		["sms", workers.sms],
		["testClock", workers.testClock],
	];
	for (const [name, worker] of workerEntries) {
		if (!worker) continue;
		worker.on("failed", (job, err) => logWorkerJobFailure(name, job, err));

		worker.on("error", (err) => {
			const log = createWorkerLog({
				queue: {
					queueName: name,
					workerName: `${name}-worker`,
				},
				outcome: "failed",
			});
			log.error(err, {
				error: {
					message: err.message,
				},
			});
		});
	}

	return workers;
};

export const shutdownWorkers = async (
	workers: WorkerInstances,
): Promise<void> => {
	const all = [
		workers.webhook,
		workers.payment,
		workers.invoice,
		workers.subscription,
		...(workers.email ? [workers.email] : []),
		...(workers.sms ? [workers.sms] : []),
		...(workers.testClock ? [workers.testClock] : []),
		workers.callbackIntake,
	];

	await Promise.allSettled(all.map(shutdownWorker));
};

export const resolveEmailJobPaymentLines = async (
	deps: {
		context: Pick<PaymentContext, "networkDirectory">;
		internalAdapter: Pick<
			InternalAdapter,
			"findPaymentIntentsByInvoice" | "findLatestPaymentAttempts"
		>;
	},
	jobData: EmailJobData,
): Promise<EmailJobData> => {
	if (
		jobData.type !== "invoice.paid" ||
		jobData.data.payment_lines !== undefined ||
		deps.context.networkDirectory === undefined
	) {
		return jobData;
	}
	const lines = await emailPaymentLines(
		{
			internalAdapter: deps.internalAdapter,
			networkDirectory: deps.context.networkDirectory,
		},
		{ id: jobData.data.invoice_id },
	);
	return {
		...jobData,
		data: {
			...jobData.data,
			payment_lines: lines,
		},
	};
};

const formatMinorUnits = (
	minorUnits: number,
	currency: Currency = PUBLISHED_CURRENCY,
): string => formatMoney(money(minorUnits, currency));

const formatDueDate = (dueDateUnixSeconds: number, timeZone: string): string =>
	new Intl.DateTimeFormat("en-KE", {
		timeZone,
		year: "numeric",
		month: "long",
		day: "numeric",
	}).format(new Date(dueDateUnixSeconds * 1000));

const renderPayButton = (paymentLink: string): string =>
	`<p style="margin:24px 0;"><a href="${paymentLink}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-family:sans-serif;">Pay invoice</a></p>`;

const formatZonedDateTime = (unixSeconds: number, timeZone: string): string =>
	new Intl.DateTimeFormat("en-KE", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	}).format(new Date(unixSeconds * 1000));

const formatZonedDate = (unixSeconds: number, timeZone: string): string =>
	new Intl.DateTimeFormat("en-KE", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(new Date(unixSeconds * 1000));

const RETRY_CLASS_REASONS: Record<RetryClass, string> = {
	funds: "The payment account had insufficient funds.",
	unreachable: "The payment request received no response.",
	declined: "The payment was cancelled or declined.",
	provider: "The payment network was unavailable.",
	stop: "The saved payment method cannot receive automatic charges.",
};

interface EmailBody {
	html: string;
	text: string;
}

const buildArrearsEmailBody = (args: {
	intro: string;
	amountDue: number;
	amountPaid?: number;
	currency?: Currency;
	paymentLink: string;
	due?: { date: number | undefined; timeZone: string };
	details?: string[];
	linkFallback?: string;
}): EmailBody => {
	const amount = formatMinorUnits(args.amountDue, args.currency);
	const partlyPaid = (args.amountPaid ?? 0) > 0;
	const amountLabel = partlyPaid ? "Amount remaining" : "Amount due";
	const paidLine = partlyPaid
		? `Paid so far: ${formatMinorUnits(args.amountPaid ?? 0, args.currency)}.`
		: undefined;
	const dueLine =
		args.due?.date !== undefined
			? `Due by ${formatDueDate(args.due.date, args.due.timeZone)}.`
			: undefined;
	const details = args.details ?? [];
	const linkFallback =
		args.linkFallback ??
		"If the button does not work, paste this link into your browser:";

	const html = `<div style="font-family:sans-serif;color:#111827;line-height:1.6;">
  <p style="margin:0 0 8px;">${args.intro} ${amountLabel}:</p>
  <p style="margin:0 0 4px;font-size:24px;font-weight:700;">${amount}</p>
  ${paidLine ? `<p style="margin:0 0 8px;color:#6b7280;">${paidLine}</p>` : ""}
  ${dueLine ? `<p style="margin:0 0 8px;color:#6b7280;">${dueLine}</p>` : ""}
  ${details.map((line) => `<p style="margin:0 0 8px;">${line}</p>`).join("")}
  ${renderPayButton(args.paymentLink)}
  <p style="margin:0;color:#6b7280;font-size:13px;">${linkFallback}<br />${args.paymentLink}</p>
</div>`;

	const text = [
		args.intro,
		`${amountLabel}: ${amount}`,
		paidLine,
		dueLine,
		...details,
		`Pay here: ${args.paymentLink}`,
	]
		.filter(Boolean)
		.join("\n");

	return { html, text };
};

const buildDunningEmailBody = (args: {
	intro: string;
	amountDue: number;
	currency?: Currency;
	paymentLink: string | null;
	details: string[];
}): EmailBody => {
	if (args.paymentLink) {
		return buildArrearsEmailBody({
			intro: args.intro,
			amountDue: args.amountDue,
			currency: args.currency,
			paymentLink: args.paymentLink,
			details: args.details,
			linkFallback: "Payment link:",
		});
	}
	const lines = [
		args.intro,
		`Amount due: ${formatMinorUnits(args.amountDue, args.currency)}`,
		...args.details,
	];
	return {
		html: `<div style="font-family:sans-serif;color:#111827;line-height:1.6;">
  ${lines.map((line) => `<p style="margin:0 0 8px;">${line}</p>`).join("")}
</div>`,
		text: lines.join("\n"),
	};
};

export type EmailContent = {
	subject: string;
	html: string;
	text: string;
};

type EmailJobPayload = {
	[K in EmailJobData["type"]]: {
		type: K;
		data: Extract<EmailJobData, { type: K }>["data"];
	};
}[EmailJobData["type"]];

export const buildEmailContent = (
	type: EmailJobData["type"],
	data: EmailJobData["data"],
	timeZone: string,
): EmailContent => {
	// SAFETY: callers always pass the paired type and data from a single EmailJobData union member.
	const email = { type, data } as EmailJobPayload;
	switch (email.type) {
		case "invoice.finalized": {
			const payload = email.data;
			if (!payload.payment_link) {
				return {
					subject: `Invoice #${payload.invoice_number} ready`,
					html: `<p>Your invoice for ${formatMinorUnits(payload.amount_due, payload.currency)} is ready for payment.</p>`,
					text: `Your invoice for ${formatMinorUnits(payload.amount_due, payload.currency)} is ready for payment.`,
				};
			}
			const body = buildArrearsEmailBody({
				intro: `Invoice #${payload.invoice_number} is ready.`,
				amountDue: payload.amount_due,
				currency: payload.currency,
				paymentLink: payload.payment_link,
				due: { date: payload.due_date, timeZone },
			});
			return {
				subject: `Invoice #${payload.invoice_number} — ${formatMinorUnits(payload.amount_due, payload.currency)} due`,
				html: body.html,
				text: body.text,
			};
		}
		case "invoice.reminder": {
			const payload = email.data;
			const stageCopy = {
				upcoming: {
					subject: `Reminder: Invoice #${payload.invoice_number} is due soon`,
					intro: `A friendly reminder that invoice #${payload.invoice_number} is due soon.`,
				},
				due: {
					subject: `Invoice #${payload.invoice_number} is due today`,
					intro: `Invoice #${payload.invoice_number} is due today.`,
				},
				overdue: {
					subject: `Overdue: Invoice #${payload.invoice_number} needs payment`,
					intro: `Invoice #${payload.invoice_number} is now overdue. Please settle it to avoid interruption.`,
				},
			}[payload.stage];
			const body = buildArrearsEmailBody({
				intro: stageCopy.intro,
				amountDue: payload.amount_due,
				amountPaid: payload.amount_paid,
				currency: payload.currency,
				paymentLink: payload.payment_link,
				due: { date: payload.due_date, timeZone },
			});
			return {
				subject: stageCopy.subject,
				html: body.html,
				text: body.text,
			};
		}
		case "invoice.paid": {
			const payload = email.data;
			const paidLines = [
				`Payment of ${formatMinorUnits(payload.amount_paid, payload.currency)} received for invoice #${payload.invoice_number}.`,
				...(payload.payment_lines ?? []).map((line) => `Paid with ${line}.`),
			];
			const paidHtml = paidLines
				.map((line) => `<p>${escapeHtml(line)}</p>`)
				.join("");
			const paidText = paidLines.join("\n");
			if (!payload.receipt_link) {
				return {
					subject: `Payment received — Invoice #${payload.invoice_number}`,
					html: paidHtml,
					text: paidText,
				};
			}
			return {
				subject: `Payment received — Invoice #${payload.invoice_number}`,
				html: `${paidHtml}<p><a href="${payload.receipt_link}">Download the receipt</a></p>`,
				text: `${paidText}\nReceipt: ${payload.receipt_link}`,
			};
		}
		case "credit_note.issued": {
			const payload = email.data;
			const amount = formatMinorUnits(payload.amount, payload.currency);
			const reason = CREDIT_NOTE_REASON_LABEL[payload.reason];
			const line = `Credit note ${payload.credit_note_number} credits ${amount} against invoice #${payload.invoice_number}.`;
			const reasonLine = `Reason: ${reason}.`;
			const subject = `Credit note ${payload.credit_note_number} for ${amount}`;
			if (!payload.pdf_link) {
				return {
					subject,
					html: `<p>${line}</p><p>${reasonLine}</p>`,
					text: `${line}\n${reasonLine}`,
				};
			}
			return {
				subject,
				html: `<p>${line}</p><p>${reasonLine}</p><p><a href="${payload.pdf_link}">Download the credit note</a></p>`,
				text: `${line}\n${reasonLine}\nCredit note: ${payload.pdf_link}`,
			};
		}
		case "invoice.payment_failed": {
			const payload = email.data;
			const mobile = currencySupportsPushPrompt(
				payload.currency ?? PUBLISHED_CURRENCY,
			);
			if (payload.error_code === "invalid_amount") {
				const body = buildDunningEmailBody({
					intro: mobile
						? "This payment method does not accept the invoice amount. Contact the merchant to arrange payment."
						: "This invoice amount is not valid for automatic payment, so it cannot be charged automatically. Contact the merchant to arrange payment.",
					amountDue: payload.amount_due,
					currency: payload.currency,
					paymentLink: payload.payment_link,
					details: [],
				});
				return {
					subject: mobile
						? "Check your invoice amount"
						: "Invoice not payable automatically",
					...body,
				};
			}
			if (payload.error_code === "PAYMENT_AMOUNT_EXCEEDS_LIMIT") {
				const body = buildDunningEmailBody({
					intro: mobile
						? "This invoice exceeds the single-payment limit. Contact the merchant to arrange payment."
						: "This invoice is above the single-payment limit and cannot be charged automatically. Contact the merchant to arrange payment.",
					amountDue: payload.amount_due,
					currency: payload.currency,
					paymentLink: payload.payment_link,
					details: [],
				});
				return { subject: "Invoice above the payment limit", ...body };
			}
			const endsOn = formatZonedDate(payload.episode_end, payload.time_zone);
			const nextLine =
				!mobile && payload.next_attempt_at !== null
					? `Next payment attempt: ${formatZonedDateTime(payload.next_attempt_at, payload.time_zone)}.`
					: payload.payment_link
						? `The invoice stays open until ${endsOn}; pay with the link below.`
						: `The invoice stays open until ${endsOn}.`;
			const body = buildDunningEmailBody({
				intro: `The payment for invoice #${payload.invoice_number} failed.`,
				amountDue: payload.amount_due,
				currency: payload.currency,
				paymentLink: payload.payment_link,
				details: [
					...(mobile || payload.attempt === null
						? []
						: [`Attempt ${payload.attempt} of ${payload.max_attempts}.`]),
					mobile && payload.retry_class === "stop"
						? "Check your payment method before trying again."
						: RETRY_CLASS_REASONS[payload.retry_class],
					nextLine,
				],
			});
			return {
				subject: `Payment failed — invoice #${payload.invoice_number}`,
				...body,
			};
		}
		case "invoice.payment_retry_upcoming": {
			const payload = email.data;
			const date = formatZonedDate(payload.next_attempt_at, payload.time_zone);
			const dateTime = formatZonedDateTime(
				payload.next_attempt_at,
				payload.time_zone,
			);
			const amount = formatMinorUnits(payload.amount_due, payload.currency);
			if (
				!payload.auto_charge ||
				currencySupportsPushPrompt(payload.currency ?? PUBLISHED_CURRENCY)
			) {
				const body = buildDunningEmailBody({
					intro: `Invoice #${payload.invoice_number} for ${amount} is unpaid.`,
					amountDue: payload.amount_due,
					currency: payload.currency,
					paymentLink: payload.payment_link,
					details: payload.payment_link
						? ["Open the invoice to review and pay."]
						: [],
				});
				return {
					subject: `Payment reminder for invoice #${payload.invoice_number}`,
					...body,
				};
			}
			const body = buildDunningEmailBody({
				intro: `A payment request for ${amount} arrives on ${dateTime}.`,
				amountDue: payload.amount_due,
				currency: payload.currency,
				paymentLink: payload.payment_link,
				details: payload.final_attempt
					? ["After this attempt the subscription ends as unpaid."]
					: [],
			});
			return {
				subject: `${payload.final_attempt ? "Final payment attempt" : "Payment attempt"} on ${date} — invoice #${payload.invoice_number}`,
				...body,
			};
		}
		case "subscription.unpaid": {
			const payload = email.data;
			const amount = formatMinorUnits(payload.amount_due, payload.currency);
			const body = buildDunningEmailBody({
				intro: "The subscription is unpaid.",
				amountDue: payload.amount_due,
				currency: payload.currency,
				paymentLink: payload.payment_link,
				details: [
					payload.payment_link
						? `Invoice #${payload.invoice_number} for ${amount} stays payable with the link below.`
						: `Invoice #${payload.invoice_number} for ${amount} stays payable.`,
				],
			});
			return {
				subject: `Subscription unpaid — invoice #${payload.invoice_number}`,
				...body,
			};
		}
		case "invoice.upcoming": {
			const payload = email.data;
			const renewsOn = formatDueDate(payload.renews_at, payload.time_zone);
			const line = `The subscription renews on ${renewsOn}. That day, you will receive an invoice by email with a link to pay ${formatMinorUnits(payload.amount_due, payload.currency)}.`;
			return {
				subject: `Subscription renews on ${renewsOn}`,
				html: `<p>${line}</p>`,
				text: line,
			};
		}
		case "subscription.trial_ending": {
			const payload = email.data;
			const endsOn = formatDueDate(payload.trial_end, payload.time_zone);
			const amountDue = payload.amount_due;
			const firstPayment = (() => {
				if (amountDue === undefined)
					return "The first payment is due that day.";
				if (amountDue <= 0) return "No payment is due that day.";
				const amount = formatMinorUnits(amountDue, payload.currency);
				return `The first payment of ${amount} is due that day.`;
			})();
			const line = payload.cancels_at_end
				? `The trial ends on ${endsOn}. The subscription ends that day.`
				: `The trial ends on ${endsOn}. ${firstPayment}`;
			return {
				subject: `Trial ends on ${endsOn}`,
				html: `<p>${line}</p>`,
				text: line,
			};
		}
		case "subscription.cancel_scheduled": {
			const payload = email.data;
			const endsOn = formatDueDate(payload.cancel_at, payload.time_zone);
			const line = `The subscription ends on ${endsOn}.${payload.reason ? ` Reason: ${payload.reason}` : ""}`;
			return {
				subject: `Subscription ends on ${endsOn}`,
				html: `<p>${line}</p>`,
				text: line,
			};
		}
		case "subscription.canceled": {
			const payload = email.data;
			return {
				subject: "Subscription canceled",
				html: `<p>Your subscription has been canceled. ${payload.reason ? `Reason: ${payload.reason}` : ""}</p>`,
				text: `Your subscription has been canceled.${payload.reason ? ` Reason: ${payload.reason}` : ""}`,
			};
		}
		case "benefits.ready": {
			const payload = email.data;
			const button = `<p style="margin:24px 0;"><a href="${payload.portal_link}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-family:sans-serif;">View your benefits</a></p>`;
			return {
				subject: "Your benefits are ready",
				html: `<div style="font-family:sans-serif;color:#111827;line-height:1.6;">
  <p style="margin:0 0 8px;">Thanks for your purchase! Your benefits are ready to collect — download your files, copy your license keys, and connect your accounts from your personal portal.</p>
  ${button}
  <p style="margin:0;color:#6b7280;font-size:13px;">If the button does not work, paste this link into your browser:<br />${payload.portal_link}</p>
</div>`,
				text: `Your benefits are ready to collect. Open your portal: ${payload.portal_link}`,
			};
		}
		case "usage_alert.threshold_reached": {
			const payload = email.data;
			const meter = payload.meter_name ?? "Metered usage";
			const level =
				payload.threshold.type === "PERCENT"
					? `${payload.threshold.value}% of the ${payload.limit ?? 0} unit limit`
					: `${payload.threshold.value} units`;
			const line = `${meter} reached ${level} this period, with ${payload.usage} units used.`;
			const stop = payload.blocked
				? " Further usage is refused until the limit resets."
				: "";
			const safe = `${line}${stop}`
				.replaceAll("&", "&amp;")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;");
			return {
				subject: `Usage alert: ${meter}`,
				html: `<p style="font-family:sans-serif;color:#111827;line-height:1.6;">${safe}</p>`,
				text: `${line}${stop}`,
			};
		}
		default: {
			const unknown: never = email;
			throw new Error(`Unknown email type: ${String(unknown)}`);
		}
	}
};
