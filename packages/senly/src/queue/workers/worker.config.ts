import { lookup } from "node:dns/promises";

import type { EmailAdapter } from "@senly/email";
import { createProviderError, WebhookDeliveryError } from "@senly/errors";
import { createWorkerLog, flushRuntimeLogs } from "@senly/logger";
import type { RefundStatus, WebHookTrigger } from "@senly/shared";
import { EventsEnum, PaymentIntentStatus, WebHookStatus } from "@senly/shared";
import {
	validateWebhookDestinationUrl,
	webhookDeliveryHeaders,
} from "@senly/webhooks";
import type { ConnectionOptions, Job } from "bullmq";
import { UnrecoverableError, Worker } from "bullmq";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { sweepExpiredCheckoutSessions } from "@/core/checkout/expire-session";
import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { getWebhookCircuitBreaker } from "@/core/circuit-breaker/webhook-circuit-breaker";
import { now, realClock } from "@/core/context/clock";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	formatPullWindowDate,
	sweepPulledTransactions,
	verifyC2BConfirmation,
} from "@/core/payments/pull-sweeper";
import {
	reconcileStaleRefund,
	selectStaleRefunds,
} from "@/core/payments/status-sweeper";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { isDarajaPullConfigured } from "@/core/providers/daraja/utils";
import {
	failDeadTestClockAdvance,
	runTestClockAdvance,
} from "@/core/test-clocks/advance";
import type {
	GenericEndpointContext,
	InternalAdapter,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	EmailJobData,
	InternalQueues,
	InvoiceJobData,
	PaymentJobData,
	SubscriptionJobData,
	TestClockJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
	WorkerMechanicOpts,
} from "@/core/types/queues.interface";
import { omit } from "@/core/utils/omit";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";

import {
	DEFAULT_WORKER_OPTIONS,
	getWebhookRetryDelay,
	MAX_WEBHOOK_ATTEMPTS,
	QUEUE_IDS,
} from "../constant";
import {
	enqueueC2BConfirmationVerification,
	enqueueInvoiceFinalize,
	enqueueSubscriptionRenewal,
	enqueueSubscriptionTrialEnd,
	enqueueWebhookDelivery,
} from "../queues/jobs";
import {
	enqueueDueSubscriptionDunning,
	enqueueDueSubscriptionResumes,
	handleBenefitFulfillmentSweep,
	handleInvoiceAutoCharge,
	handleInvoiceDunningSweep,
	handleInvoiceFinalize,
	handleInvoiceVoid,
	handlePaymentCallback,
	handlePaymentInitiation,
	handlePaymentStatusCheck,
	handlePaymentStatusPoll,
	handleRefundInitiation,
	handleRefundResult,
	handleSubscriptionCancel,
	handleSubscriptionDunning,
	handleSubscriptionPause,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
	handleSubscriptionTrialEnd,
	markRefundInitiationFailed,
} from "./worker";

const resolveWebhookHostname = async (hostname: string) =>
	(await lookup(hostname, { all: true, verbatim: true })).map(
		(record) => record.address,
	);

export interface WorkerDependencies {
	context: PaymentContext;
	connection: ConnectionOptions;
	prefix?: string;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	darajaClient: DarajaClient;
	/** Picks the Daraja client for a row's test clock; defaults to `darajaClient` for every row. */
	darajaClientFor?: (testClockId: string | null) => DarajaClient;
	breakers: ProviderCircuitBreakers;
	queues: InternalQueues;
	apiVersion: ApiVersion;
	webhookSecret: string;
	emailAdapter?: EmailAdapter;
}

export interface WorkerInstances {
	webhook: Worker;
	payment: Worker;
	invoice: Worker;
	subscription: Worker;
	email?: Worker;
	testClock?: Worker;
}
const SCHEDULED_CHECK_BATCH_LIMIT = 100;

/** The status_poll sweep only catches intents the status_check chain abandoned. */
const PAYMENT_STATUS_POLL_STALE_MS = 5 * 60_000;

/** A reversal Result callback can legitimately take several minutes. */
const REFUND_STATUS_SWEEP_STALE_MS = 30 * 60_000;

/** Well above the 10s fetch timeout so a live delivery is never reclaimed. */
const STALE_PROCESSING_WEBHOOK_MS = 10 * 60_000;

export const getQueueName = (id: keyof typeof QUEUE_IDS, prefix?: string) =>
	prefix ? `${prefix}-${QUEUE_IDS[id]}` : QUEUE_IDS[id];

export const workerOpts = (connection: ConnectionOptions, key: string) => {
	const mechanics = DEFAULT_WORKER_OPTIONS[key] as WorkerMechanicOpts;
	return {
		connection,
		concurrency: mechanics.concurrency,
		limiter: mechanics.limiter,
	};
};

export const createWorkers = (deps: WorkerDependencies): WorkerInstances => {
	const {
		connection,
		prefix,
		adapter,
		internalAdapter,
		darajaClient,
		breakers,
		queues,
		apiVersion,
		webhookSecret,
		emailAdapter,
	} = deps;
	const darajaClientFor = deps.darajaClientFor ?? (() => darajaClient);

	const subscriptionWorker = new Worker<SubscriptionJobData>(
		getQueueName("QUEUE_SUBSCRIPTION", prefix),
		async (job: Job<SubscriptionJobData>) => {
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
				case "renewal_check": {
					const due =
						await internalAdapter.findSubscriptionsDueForRenewal(now());
					const batch = due.slice(0, SCHEDULED_CHECK_BATCH_LIMIT);
					for (const subscription of batch) {
						await enqueueSubscriptionRenewal(queues, {
							subscription_id: subscription.id,
							period_end: new Date(
								subscription.current_period_end * 1000,
							).toISOString(),
						});
					}
					return { due: due.length, enqueued: batch.length };
				}
				case "trial_end_check": {
					const expiring =
						await internalAdapter.findSubscriptionsWithExpiringTrials(now());
					const batch = expiring.slice(0, SCHEDULED_CHECK_BATCH_LIMIT);
					for (const subscription of batch) {
						await enqueueSubscriptionTrialEnd(queues, {
							subscription_id: subscription.id,
						});
					}
					return { due: expiring.length, enqueued: batch.length };
				}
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
					);
				case "benefit_fulfillment_sweep":
					return handleBenefitFulfillmentSweep(
						deps.context,
						internalAdapter,
						queues,
						adapter,
						apiVersion,
					);
			}
		},
		workerOpts(connection, "subscription"),
	);

	const invoiceWorker = new Worker<InvoiceJobData>(
		getQueueName("QUEUE_INVOICE", prefix),
		async (job: Job<InvoiceJobData>) => {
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
					);
				case "void":
					return handleInvoiceVoid(
						deps.context,
						job,
						internalAdapter,
						adapter,
						apiVersion,
					);
				case "auto_finalize_check": {
					const due =
						await internalAdapter.findInvoicesDueForAutoFinalize(now());
					const batch = due.slice(0, SCHEDULED_CHECK_BATCH_LIMIT);
					for (const invoice of batch) {
						await enqueueInvoiceFinalize(queues, { invoice_id: invoice.id });
					}
					return { due: due.length, enqueued: batch.length };
				}
				case "invoice_dunning_sweep":
					return handleInvoiceDunningSweep(
						deps.context,
						internalAdapter,
						queues,
						adapter,
						apiVersion,
					);
			}
		},
		workerOpts(connection, "invoice"),
	);

	const webhookWorker = new Worker<WebhookJobData>(
		getQueueName("QUEUE_WEBHOOK_DELIVERY", prefix),
		async (job: Job<WebhookJobData>) => {
			if (job.data.type === "reconcile_pending") {
				const reEnqueue = (
					delivery: Awaited<
						ReturnType<typeof internalAdapter.findPendingWebhookDeliveries>
					>[number],
				) =>
					enqueueWebhookDelivery(queues, {
						delivery_id: delivery.id,
						endpoint_id: stripPrefix(delivery.endpoint_id),
						event_id: stripPrefix(delivery.event_id),
						url: delivery.url,
						payload: delivery.payload,
						event_type: delivery.payload
							.type as WebhookDeliveryJobData["event_type"],
						api_version:
							(delivery.payload.api_version as string | undefined) ??
							apiVersion,
						trigger: delivery.trigger,
					});

				const pending = await internalAdapter.findPendingWebhookDeliveries(
					realClock.now(),
				);

				await Promise.all(pending.map(reEnqueue));

				// Reclaims rows a crashed worker left PROCESSING; updated_at bumps on every write, so live claims are excluded.
				const staleBefore = new Date(
					realClock.now().getTime() - STALE_PROCESSING_WEBHOOK_MS,
				);
				const stale =
					await internalAdapter.findStaleProcessingWebhookDeliveries(
						staleBefore,
						SCHEDULED_CHECK_BATCH_LIMIT,
					);

				await Promise.all(
					stale.map(async (delivery) => {
						const reclaimed =
							await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
								delivery.id,
								[WebHookStatus.PROCESSING],
								{ status: WebHookStatus.PENDING },
							);
						if (reclaimed) await reEnqueue(delivery);
					}),
				);
				return;
			}

			const {
				delivery_id,
				endpoint_id,
				event_id,
				event_type,
				url,
				payload,
				api_version,
				trigger,
			} = job.data.data;

			// Claim before any network work: a lost claim means the row is already
			// delivered or held by another worker, so the endpoint must not fire again.
			const claimed =
				await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
					delivery_id,
					[WebHookStatus.PENDING, WebHookStatus.RETRYING],
					{ status: WebHookStatus.PROCESSING },
				);
			if (!claimed) {
				createWorkerLog({
					queue: {
						queueName: "webhook",
						jobId: job.id ? String(job.id) : null,
						attempt: job.attemptsMade,
						workerName: "webhook-worker",
					},
					outcome: "ignored",
				}).info(
					`Webhook delivery ${delivery_id} not claimable (already delivered or in flight); skipping.`,
				);
				return;
			}

			const webhookPayload = omit(payload, [
				"delivery_count",
				"idempotency_key",
				"last_delivered_at",
				"last_delivery_status",
				"successful_deliveries",
				"failed_deliveries",
			]);
			const body = JSON.stringify(webhookPayload);
			const breaker = getWebhookCircuitBreaker(endpoint_id);

			const headers = await webhookDeliveryHeaders({
				secret: webhookSecret,
				deliveryId: addPrefix("webhook_deliveries", delivery_id),
				body,
				eventType: event_type,
				apiVersion: api_version,
				trigger: trigger as WebHookTrigger,
				attempt: job.attemptsMade + 1,
				endpointId: addPrefix("webhook_endpoints", endpoint_id),
			});

			const start = realClock.now().getTime();

			try {
				await validateWebhookDestinationUrl(url, {
					resolveHostname: resolveWebhookHostname,
				});

				const response = (await breaker.fire(async () => {
					const res = await fetch(url, {
						method: "POST",
						headers,
						body,
						signal: AbortSignal.timeout(10_000),
					});
					return res;
				})) as Response;

				const responseTime = realClock.now().getTime() - start;
				const responseBody = await response.text().catch(() => "");
				const normalizedResponseBody =
					responseBody === "" ? null : responseBody;
				const truncatedResponseBody =
					normalizedResponseBody === null
						? null
						: normalizedResponseBody.slice(0, 4096);
				const responseSummary =
					normalizedResponseBody === null
						? "No body"
						: normalizedResponseBody.slice(0, 512);
				const success = response.status >= 200 && response.status < 300;

				if (success) {
					const deliveredAt = getCurrentUnixTimestamp();

					// Guarded by our PROCESSING claim so a terminal SUCCEEDED row is
					// never overwritten by a racing writer.
					const recorded =
						await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
							delivery_id,
							[WebHookStatus.PROCESSING],
							{
								status: WebHookStatus.SUCCEEDED,
								status_code: response.status,
								response_body: truncatedResponseBody,
								response_time_ms: responseTime,
								headers,
								error: null,
								attempts: job.attemptsMade + 1,
								next_retry_at: null,
								delivered_at: deliveredAt,
							},
						);

					if (recorded) {
						await internalAdapter.incrementEventDeliveryCounters(event_id, {
							succeeded: true,
							status: "SUCCEEDED",
						});
					}

					return;
				}

				const error = `HTTP ${response.status}: ${responseSummary}`;

				await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
					delivery_id,
					[WebHookStatus.PROCESSING],
					{
						status: WebHookStatus.PENDING,
						status_code: response.status,
						response_body: truncatedResponseBody,
						response_time_ms: responseTime,
						headers: headers as Record<string, string>,
						error: error.slice(0, 1024),
						attempts: job.attemptsMade + 1,
					},
				);

				throw new Error(error);
			} catch (err) {
				const responseTime = realClock.now().getTime() - start;
				const errorMessage = err instanceof Error ? err.message : String(err);
				const retryable =
					!(err instanceof WebhookDeliveryError) || err.retryable;

				// HTTP errors were already recorded before the throw.
				if (!errorMessage.startsWith("HTTP ")) {
					await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
						delivery_id,
						[WebHookStatus.PROCESSING],
						{
							status: WebHookStatus.PENDING,
							status_code: null,
							response_body: null,
							response_time_ms: responseTime,
							headers: headers as Record<string, string>,
							error: errorMessage.slice(0, 1024),
							attempts: job.attemptsMade + 1,
						},
					);
				}

				await internalAdapter.incrementEventDeliveryCounters(event_id, {
					succeeded: false,
					status: "FAILED",
				});

				if (!retryable) {
					await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
						delivery_id,
						[WebHookStatus.PENDING, WebHookStatus.PROCESSING],
						{
							status: WebHookStatus.FAILED,
							status_code: null,
							response_body: null,
							response_time_ms: responseTime,
							headers: headers as Record<string, string>,
							error: errorMessage.slice(0, 1024),
							attempts: job.attemptsMade + 1,
							next_retry_at: null,
						},
					);
					return;
				}

				throw err;
			}
		},
		{
			...workerOpts(connection, "webhook"),
			settings: {
				// BullMQ passes the 1-based number of the failed attempt, matching getWebhookRetryDelay's indexing.
				backoffStrategy: (attemptsMade: number) =>
					getWebhookRetryDelay(attemptsMade),
			},
		},
	);

	webhookWorker.on("failed", async (job) => {
		if (!job) return;
		if (job.data.type !== "delivery") return;

		const { delivery_id, event_id } = job.data.data;
		const attempt = job.attemptsMade;

		if (attempt < MAX_WEBHOOK_ATTEMPTS) {
			// BullMQ already rescheduled the retry via backoffStrategy; this only records
			// the approximate next attempt time for observability and the reconcile sweep.
			const delay = getWebhookRetryDelay(attempt);

			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				[
					WebHookStatus.PENDING,
					WebHookStatus.PROCESSING,
					WebHookStatus.RETRYING,
				],
				{
					status: WebHookStatus.PENDING,
					headers: {},
					next_retry_at: Math.floor((realClock.now().getTime() + delay) / 1000),
				},
			);
		} else {
			await internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				delivery_id,
				[
					WebHookStatus.PENDING,
					WebHookStatus.PROCESSING,
					WebHookStatus.RETRYING,
				],
				{
					status: WebHookStatus.FAILED,
					headers: {},
					next_retry_at: null,
				},
			);

			await internalAdapter.updateEventDelivery(event_id, {
				last_delivery_status: "FAILED",
			});
		}
	});

	const paymentWorker = new Worker<PaymentJobData>(
		getQueueName("QUEUE_PAYMENT", prefix),
		async (job: Job<PaymentJobData>) => {
			switch (job.data.type) {
				case "payment_initiation":
					return handlePaymentInitiation(
						job.data.data,
						internalAdapter,
						queues,
						breakers,
						darajaClientFor,
					);
				case "callback":
					return handlePaymentCallback(
						job.data.data,
						deps.context,
						internalAdapter,
						adapter,
						apiVersion,
						{ queues, breakers, darajaClientFor },
					);
				case "refund_initiation":
					return handleRefundInitiation(
						job.data.data,
						deps.context,
						internalAdapter,
						adapter,
						apiVersion,
						breakers,
						darajaClientFor,
					);
				case "refund_result":
					return handleRefundResult(
						job.data.data,
						deps.context,
						internalAdapter,
						adapter,
						apiVersion,
					);
				case "status_check":
					return handlePaymentStatusCheck(
						job.data.data,
						deps.context,
						internalAdapter,
						queues,
						breakers,
						darajaClientFor,
					);
				case "status_poll":
					return handlePaymentStatusPoll(internalAdapter, queues, {
						staleBefore: new Date(
							realClock.now().getTime() - PAYMENT_STATUS_POLL_STALE_MS,
						),
						limit: SCHEDULED_CHECK_BATCH_LIMIT,
						onError: (paymentIntentId, error) => {
							createWorkerLog({
								queue: {
									queueName: "payment",
									jobId: job.id ? String(job.id) : null,
									workerName: "payment-worker",
								},
								outcome: "degraded",
							}).error(error, { payment: { paymentIntentId } });
						},
					});
				case "ledger_conservation_check": {
					// Backs up the write-time guards; violations are alerted, never auto-corrected.
					const violations = await checkLedgerConservation(adapter);
					if (violations.length > 0) {
						createWorkerLog({
							queue: {
								queueName: "payment",
								jobId: job.id ? String(job.id) : null,
								workerName: "payment-worker",
							},
							outcome: "degraded",
						}).error(
							new Error(
								`Ledger conservation violated: ${violations.length} finding(s)`,
							),
							{ ledger: { violations } },
						);
					}
					return { violations: violations.length };
				}
				case "checkout_session_expiry_sweep":
					return sweepExpiredCheckoutSessions(
						deps.context,
						now(),
						SCHEDULED_CHECK_BATCH_LIMIT,
					);
				case "refund_status_sweep": {
					const staleBefore = new Date(
						realClock.now().getTime() - REFUND_STATUS_SWEEP_STALE_MS,
					);
					const candidates = await internalAdapter.findStaleProcessingRefunds(
						staleBefore,
						SCHEDULED_CHECK_BATCH_LIMIT,
					);
					const stale = selectStaleRefunds(
						candidates.map((refund) => ({
							id: refund.id,
							status: refund.status as RefundStatus,
							updatedAtMs: refund.updated_at
								? refund.updated_at * 1000
								: realClock.now().getTime(),
						})),
						{
							now: realClock.now().getTime(),
							thresholdMs: REFUND_STATUS_SWEEP_STALE_MS,
						},
					);
					const staleIds = new Set(stale.map((r) => r.id));

					// Never fail a PROCESSING refund by age: the reversal may have succeeded with only its Result lost.
					let queried = 0;
					let queryFailed = 0;
					let errored = 0;
					for (const refund of candidates) {
						if (!staleIds.has(refund.id)) continue;
						const metadata = refund.provider_metadata;
						if (
							!refund.provider_reference &&
							metadata &&
							typeof metadata === "object" &&
							"awaiting_receipt" in metadata &&
							metadata.awaiting_receipt === true
						) {
							continue;
						}
						try {
							const outcome = await reconcileStaleRefund(
								{ id: refund.id },
								{
									queryReversalStatus: async () => {
										if (!refund.provider_reference) {
											throw new Error(
												"Refund has no reversal reference (OriginatorConversationID) to query",
											);
										}
										await issueTransactionStatusQuery(
											darajaClientFor(refund.test_clock_id),
											deps.context.options.redis,
											{ original_conversation_id: refund.provider_reference },
										);
									},
									markReconciliationPending: async (statusQueried) => {
										await internalAdapter.updateRefund(refund.id, {
											provider_metadata: {
												...(refund.provider_metadata as Record<
													string,
													unknown
												>),
												reconciliation: {
													pending: true,
													reason: "reversal_result_not_received",
													last_reconcile_attempt_at_ms: realClock
														.now()
														.getTime(),
													status_query_initiated: statusQueried,
												},
											},
										});
									},
									logger: deps.context.logger,
								},
							);
							if (outcome.action === "status_query_initiated") queried++;
							else queryFailed++;
						} catch (error) {
							errored++;
							createWorkerLog({
								queue: {
									queueName: "payment",
									jobId: job.id ? String(job.id) : null,
									workerName: "payment-worker",
								},
								outcome: "degraded",
							}).error(
								error instanceof Error ? error : new Error(String(error)),
								{ idempotency: { scope: "refund.sweep", key: refund.id } },
							);
						}
					}

					return {
						candidates: candidates.length,
						queried,
						queryFailed,
						errored,
					};
				}
				case "pull_recovery_sweep": {
					// TransID receipt dedup makes re-sweeping safe.
					if (!isDarajaPullConfigured()) {
						return { skipped: "pull_not_configured" as const };
					}

					const lookbackHours = Math.min(
						48,
						Math.max(1, Number(process.env.DARAJA_PULL_LOOKBACK_HOURS) || 2),
					);
					const endAt = realClock.now().getTime();
					const startAt = endAt - lookbackHours * 60 * 60_000;
					const recoveryCtx = {
						context: deps.context,
					} as GenericEndpointContext;

					return sweepPulledTransactions({
						logger: deps.context.logger,
						pullPage: (offset) =>
							darajaClient
								.pullTransactions({
									start_date: formatPullWindowDate(startAt),
									end_date: formatPullWindowDate(endAt),
									offset,
								})
								.then(darajaClient.parsePullTransactions),
						recover: (tx) => recoverPulledC2BTransaction(recoveryCtx, tx),
					});
				}
				case "c2b_confirmation_verification": {
					const verification = job.data.data;
					const recoveryCtx = {
						context: deps.context,
					} as GenericEndpointContext;
					return verifyC2BConfirmation(verification, {
						nowMs: realClock.now().getTime(),
						logger: deps.context.logger,
						pullPage: (window, offset) =>
							darajaClient
								.pullTransactions({
									short_code: verification.business_short_code,
									...window,
									offset,
								})
								.then(darajaClient.parsePullTransactions),
						recover: (tx) => recoverPulledC2BTransaction(recoveryCtx, tx),
						reschedule: (data, delay) =>
							enqueueC2BConfirmationVerification(queues, data, { delay }),
					});
				}
			}
		},
		workerOpts(connection, "payment"),
	);

	paymentWorker.on("failed", async (job, err) => {
		if (
			!job ||
			(job.data.type !== "payment_initiation" &&
				job.data.type !== "refund_initiation")
		) {
			return;
		}

		const maxAttempts =
			typeof job.opts.attempts === "number" ? job.opts.attempts : 1;
		// BullMQ does not retry an UnrecoverableError, so this attempt is the last one.
		const unrecoverable = err instanceof UnrecoverableError;
		if (!unrecoverable && job.attemptsMade < maxAttempts) {
			return;
		}

		// The guarded PROCESSING->FAILED CAS lets a late reversal Result that already settled it win.
		if (job.data.type === "refund_initiation") {
			const refundId = job.data.data.refund_id;
			const refund = await internalAdapter.findRefundById(refundId);
			if (!refund) return;
			const failureReason =
				err instanceof Error
					? err.message
					: "Refund initiation failed after exhausting retries.";
			await markRefundInitiationFailed(
				deps.context,
				internalAdapter,
				adapter,
				apiVersion,
				refund,
				failureReason,
			);
			return;
		}

		const paymentIntentId = job.data.data.payment_intent_id;
		const errorMessage =
			err instanceof Error ? err.message : "Daraja STK push failed.";
		const providerError = createProviderError(
			job.data.data.provider,
			(err as { code?: string; errorCode?: string })?.code ??
				(err as { code?: string; errorCode?: string })?.errorCode ??
				"unknown_error",
		);
		// A refusal such as TEST_CLOCKS_DISABLED carries Senly's own code, not a provider one.
		const refusalCode =
			unrecoverable && "errorCode" in err && typeof err.errorCode === "string"
				? err.errorCode
				: null;

		// CAS from non-terminal statuses only, so a late success or cancel wins and no failed event fires.
		await atomicStateChange(adapter, internalAdapter, {
			execute: () =>
				internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntentId,
					[
						PaymentIntentStatus.REQUIRES_CONFIRMATION,
						PaymentIntentStatus.REQUIRES_ACTION,
						PaymentIntentStatus.PROCESSING,
					],
					{
						status: PaymentIntentStatus.FAILED,
						last_error: {
							code: refusalCode ?? providerError.error.code,
							message: errorMessage,
							timestamp: realClock.now().toISOString(),
						},
					},
				),
			event: (paymentIntent) =>
				paymentIntent
					? {
							type: EventsEnum.PAYMENT_INTENT_FAILED,
							data: {
								payment_intent: paymentIntent,
								error: providerError.error,
							},
							object_type: "payment_intent",
							object_id: paymentIntentId,
							api_version: apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_FAILED,
								paymentIntentId,
							),
						}
					: null,
		});
	});

	const emailWorker = emailAdapter
		? new Worker<EmailJobData>(
				getQueueName("QUEUE_EMAIL", prefix),
				async (job: Job<EmailJobData>) => {
					const { type, to, data } = job.data;
					const { subject, html, text } = buildEmailContent(type, data);

					return emailAdapter.send({
						to,
						subject,
						html,
						text,
					});
				},
				workerOpts(connection, "email"),
			)
		: undefined;
	// Exists only when createQueues made the test clock queue, i.e. with `testClocks: true`.
	const testClockWorker = queues.testClock
		? new Worker<TestClockJobData>(
				getQueueName("QUEUE_TEST_CLOCK", prefix),
				async (job: Job<TestClockJobData>) =>
					runTestClockAdvance(deps, job.data.data.test_clock_id),
				workerOpts(connection, "testClock"),
			)
		: undefined;
	// The advance settles its own failures; this covers a job that died (a stall, a settle that
	// threw), which would otherwise leave the clock ADVANCING for good. A job past maxStalledCount
	// is not failed by the stall checker: BullMQ marks it (`defa`) and moves it back to wait, and
	// the worker that picks it up fails it with an UnrecoverableError, which emits `failed` here.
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
	for (const [name, worker] of Object.entries({
		webhook: webhookWorker,
		payment: paymentWorker,
		invoice: invoiceWorker,
		subscription: subscriptionWorker,
		...(emailWorker ? { email: emailWorker } : {}),
		...(testClockWorker ? { testClock: testClockWorker } : {}),
	})) {
		worker.on("failed", (job, err) => {
			const log = createWorkerLog({
				queue: {
					queueName: name,
					jobId: job?.id ? String(job.id) : null,
					attempt: job?.attemptsMade ?? null,
					workerName: `${name}-worker`,
				},
				outcome: "failed",
			});
			log.error(err, {
				error: {
					message: err.message,
				},
			});
			if (!job) {
				return;
			}
		});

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

	return {
		webhook: webhookWorker,
		payment: paymentWorker,
		invoice: invoiceWorker,
		subscription: subscriptionWorker,
		...(emailWorker ? { email: emailWorker } : {}),
		...(testClockWorker ? { testClock: testClockWorker } : {}),
	};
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
		...(workers.testClock ? [workers.testClock] : []),
	];

	await Promise.allSettled(all.map((w) => w.close()));
	await flushRuntimeLogs();
};

// money-scale.ts is the Daraja boundary, not presentation, so emails format shillings here.
const KES_MINOR_UNITS_PER_SHILLING = 100;
const formatKesMinorUnits = (minorUnits: number): string =>
	`KES ${new Intl.NumberFormat("en-KE", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(minorUnits / KES_MINOR_UNITS_PER_SHILLING)}`;

// due_date is unix seconds, matching the invoice DTO's toUnix().
const formatDueDate = (dueDateUnixSeconds: number): string =>
	new Intl.DateTimeFormat("en-KE", {
		year: "numeric",
		month: "long",
		day: "numeric",
	}).format(new Date(dueDateUnixSeconds * 1000));

const renderPayButton = (paymentLink: string): string =>
	`<p style="margin:24px 0;"><a href="${paymentLink}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-family:sans-serif;">Pay invoice</a></p>`;

const buildArrearsEmailBody = (args: {
	intro: string;
	amountDue: number;
	paymentLink: string;
	dueDate?: number;
}): { html: string; text: string } => {
	const amount = formatKesMinorUnits(args.amountDue);
	const dueLine =
		args.dueDate !== undefined
			? `Due by ${formatDueDate(args.dueDate)}.`
			: undefined;

	const html = `<div style="font-family:sans-serif;color:#111827;line-height:1.6;">
  <p style="margin:0 0 8px;">${args.intro}</p>
  <p style="margin:0 0 4px;font-size:24px;font-weight:700;">${amount}</p>
  ${dueLine ? `<p style="margin:0 0 8px;color:#6b7280;">${dueLine}</p>` : ""}
  ${renderPayButton(args.paymentLink)}
  <p style="margin:0;color:#6b7280;font-size:13px;">If the button does not work, paste this link into your browser:<br />${args.paymentLink}</p>
</div>`;

	const text = [
		args.intro,
		`Amount due: ${amount}`,
		dueLine,
		`Pay here: ${args.paymentLink}`,
	]
		.filter(Boolean)
		.join("\n");

	return { html, text };
};

const buildEmailContent = (
	type: EmailJobData["type"],
	data: EmailJobData["data"],
): { subject: string; html: string; text: string } => {
	switch (type) {
		case "invoice.finalized": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "invoice.finalized" }
			>["data"];
			if (!payload.payment_link) {
				return {
					subject: `Invoice #${payload.invoice_number} ready`,
					html: `<p>Your invoice for ${formatKesMinorUnits(payload.amount_due)} is ready for payment.</p>`,
					text: `Your invoice for ${formatKesMinorUnits(payload.amount_due)} is ready for payment.`,
				};
			}
			const body = buildArrearsEmailBody({
				intro: `Invoice #${payload.invoice_number} is ready. Amount due:`,
				amountDue: payload.amount_due,
				paymentLink: payload.payment_link,
				dueDate: payload.due_date,
			});
			return {
				subject: `Invoice #${payload.invoice_number} — ${formatKesMinorUnits(payload.amount_due)} due`,
				html: body.html,
				text: body.text,
			};
		}
		case "invoice.reminder": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "invoice.reminder" }
			>["data"];
			const stageCopy = {
				upcoming: {
					subject: `Reminder: Invoice #${payload.invoice_number} is due soon`,
					intro: `A friendly reminder that invoice #${payload.invoice_number} is due soon. Amount due:`,
				},
				due: {
					subject: `Invoice #${payload.invoice_number} is due today`,
					intro: `Invoice #${payload.invoice_number} is due today. Amount due:`,
				},
				overdue: {
					subject: `Overdue: Invoice #${payload.invoice_number} needs payment`,
					intro: `Invoice #${payload.invoice_number} is now overdue. Please settle it to avoid interruption. Amount due:`,
				},
			}[payload.stage];
			const body = buildArrearsEmailBody({
				intro: stageCopy.intro,
				amountDue: payload.amount_due,
				paymentLink: payload.payment_link,
				dueDate: payload.due_date,
			});
			return {
				subject: stageCopy.subject,
				html: body.html,
				text: body.text,
			};
		}
		case "invoice.paid": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "invoice.paid" }
			>["data"];
			return {
				subject: `Payment received — Invoice #${payload.invoice_number}`,
				html: `<p>Thank you! We received your payment of ${payload.amount_paid}.</p>`,
				text: `Thank you! We received your payment of ${payload.amount_paid}.`,
			};
		}
		case "invoice.payment_failed": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "invoice.payment_failed" }
			>["data"];
			return {
				subject: "Payment failed — action required",
				html: `<p>We were unable to process your payment (attempt ${payload.attempt}/${payload.max_attempts}). Please update your payment method.</p>`,
				text: `We were unable to process your payment (attempt ${payload.attempt}/${payload.max_attempts}). Please update your payment method.`,
			};
		}
		case "invoice.upcoming": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "invoice.upcoming" }
			>["data"];
			return {
				subject: "Upcoming invoice",
				html: `<p>Your next invoice is coming up on ${payload.due_date}.</p>`,
				text: `Your next invoice is coming up on ${payload.due_date}.`,
			};
		}
		case "subscription.trial_ending":
			return {
				subject: "Your trial is ending soon",
				html: `<p>Your trial period is ending. You'll be charged on your next billing date.</p>`,
				text: "Your trial period is ending. You'll be charged on your next billing date.",
			};
		case "subscription.canceled": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "subscription.canceled" }
			>["data"];
			return {
				subject: "Subscription canceled",
				html: `<p>Your subscription has been canceled. ${payload.reason ? `Reason: ${payload.reason}` : ""}</p>`,
				text: `Your subscription has been canceled.${payload.reason ? ` Reason: ${payload.reason}` : ""}`,
			};
		}
		case "benefits.ready": {
			const payload = data as Extract<
				EmailJobData,
				{ type: "benefits.ready" }
			>["data"];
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
		default:
			return {
				subject: "Notification",
				html: `<p>You have a new notification.</p>`,
				text: "You have a new notification.",
			};
	}
};
