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
import { Worker } from "bullmq";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { getWebhookCircuitBreaker } from "@/core/circuit-breaker/webhook-circuit-breaker";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { sweepPulledTransactions } from "@/core/payments/pull-sweeper";
import { paymentRegistry } from "@/core/payments/registry";
import {
	reconcileStaleRefund,
	selectStaleRefunds,
	sweepIntent,
} from "@/core/payments/status-sweeper";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import type { DarajaClient } from "@/core/providers/daraja/types";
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
	enqueueInvoiceFinalize,
	enqueueSubscriptionDunning,
	enqueueSubscriptionRenewal,
	enqueueSubscriptionTrialEnd,
	enqueueWebhookDelivery,
} from "../queues/jobs";
import {
	enqueueProviderPaymentResult,
	handleBenefitFulfillmentSweep,
	handleInvoiceAutoCharge,
	handleInvoiceDunningSweep,
	handleInvoiceFinalize,
	handleInvoiceVoid,
	handlePaymentCallback,
	handlePaymentInitiation,
	handlePaymentStatusCheck,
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
	breakers: ProviderCircuitBreakers;
	queues: InternalQueues;
	apiVersion: ApiVersion;
	webhookSecret: string;
	/** Optional email adapter. If not provided, email worker is not started. */
	emailAdapter?: EmailAdapter;
}

export interface WorkerInstances {
	webhook: Worker;
	payment: Worker;
	invoice: Worker;
	subscription: Worker;
	email?: Worker;
}
/** Upper bound of due rows a single scheduled check run will enqueue. */
const SCHEDULED_CHECK_BATCH_LIMIT = 100;

/**
 * How long a non-terminal payment intent may sit untouched before the
 * status_poll sweep queries the provider. The per-intent status_check chain
 * already polls for ~3.5 minutes after initiation; the sweep is the safety net
 * behind it, so it only picks up intents that chain has abandoned.
 */
const PAYMENT_STATUS_POLL_STALE_MS = 5 * 60_000;

/**
 * How long a refund may sit in PROCESSING before the refund-status sweep
 * declares its reversal Result lost and fails it. Generous relative to the
 * payment poll threshold: a reversal Result callback can legitimately take
 * several minutes, so only a refund untouched for 30 minutes is timed out.
 */
const REFUND_STATUS_SWEEP_STALE_MS = 30 * 60_000;

/**
 * How long a webhook delivery may sit in PROCESSING before the reconcile sweep
 * treats it as abandoned by a crashed worker and reclaims it. Comfortably above
 * the 10s per-attempt fetch timeout so a live in-flight delivery is never
 * reclaimed out from under its worker.
 */
const STALE_PROCESSING_WEBHOOK_MS = 10 * 60_000;

/**
 * Maximum dunning attempts, matching scheduleNextDunningAttempt's four-step
 * backoff schedule (1/3/5/7 days). At the final attempt the subscription is
 * moved to UNPAID.
 */
const DUNNING_MAX_ATTEMPTS = 4;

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
						adapter,
						apiVersion,
					);
				case "renewal_check": {
					const due = await internalAdapter.findSubscriptionsDueForRenewal(
						new Date(),
					);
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
						await internalAdapter.findSubscriptionsWithExpiringTrials(
							new Date(),
						);
					const batch = expiring.slice(0, SCHEDULED_CHECK_BATCH_LIMIT);
					for (const subscription of batch) {
						await enqueueSubscriptionTrialEnd(queues, {
							subscription_id: subscription.id,
						});
					}
					return { due: expiring.length, enqueued: batch.length };
				}
				case "dunning_check": {
					// Recover dunning chains lost to a crash between an attempt and
					// scheduleNextDunningAttempt: without this sweep a crashed chain dies
					// and the PAST_DUE subscription is never dunned again.
					//
					// Attempt-number approximation: the live dunning path does not persist
					// a per-attempt marker (invoices.attempt_count is never incremented by
					// it, next_payment_attempt is never written), so we cannot recover the
					// exact attempt a crashed chain reached. We derive the attempt as
					// min(invoice.attempt_count + 1, 4) — with attempt_count effectively 0
					// today this re-drives from attempt 1. handleSubscriptionDunning
					// re-reads current state (PAST_DUE + unpaid invoice) and enqueues an
					// idempotent auto-charge, and the sub-dun-<id>:<attempt> jobId dedupes
					// against a still-live chain, so overlap is safe.
					const candidates =
						await internalAdapter.findSubscriptionsDueForDunning(
							SCHEDULED_CHECK_BATCH_LIMIT,
						);
					for (const candidate of candidates) {
						await enqueueSubscriptionDunning(queues, {
							subscription_id: candidate.subscription_id,
							invoice_id: candidate.invoice_id,
							attempt: Math.min(
								candidate.attempt_count + 1,
								DUNNING_MAX_ATTEMPTS,
							),
							max_attempts: DUNNING_MAX_ATTEMPTS,
						});
					}
					return { due: candidates.length, enqueued: candidates.length };
				}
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
					const due = await internalAdapter.findInvoicesDueForAutoFinalize(
						new Date(),
					);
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
					new Date(),
				);

				await Promise.all(pending.map(reEnqueue));

				// Stuck-PROCESSING recovery: a worker crash mid-delivery leaves the row
				// PROCESSING forever. Reclaim only rows untouched past the stale
				// threshold (updated_at bumps on every write via onUpdateNow, so a
				// still-live worker's recent claim is excluded). CAS PROCESSING->PENDING
				// and re-enqueue only the rows whose CAS won — a live worker holding the
				// row keeps its claim and its delivery is never fired twice.
				const staleBefore = new Date(Date.now() - STALE_PROCESSING_WEBHOOK_MS);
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

			// Claim the delivery before doing any network work: PENDING|RETRYING ->
			// PROCESSING. A lost claim means the row is already delivered (SUCCEEDED)
			// or another worker holds it — either way this job must not fire the
			// endpoint again.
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

			const start = Date.now();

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

				const responseTime = Date.now() - start;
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

				// Non-2xx: record the attempt, then throw to trigger retry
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
				const responseTime = Date.now() - start;
				const errorMessage = err instanceof Error ? err.message : String(err);
				const retryable =
					!(err instanceof WebhookDeliveryError) || err.retryable;

				// Only update delivery for network/timeout errors
				// HTTP errors are already recorded above before the throw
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
				// Resolves the webhook queue's `backoff: { type: "custom" }` — BullMQ
				// calls this with the 1-based number of the attempt that just failed,
				// which matches getWebhookRetryDelay's schedule indexing.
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
			// BullMQ has already rescheduled the retry via the worker's custom
			// backoffStrategy by the time this event fires; the previous
			// moveToDelayed/moveToWait calls here operated on a job that was no
			// longer active and could never apply the delay. This handler only
			// records the approximate next attempt time for observability and the
			// reconcile sweep (the wh-<delivery_id> jobId dedupes re-enqueues).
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
					next_retry_at: Math.floor((Date.now() + delay) / 1000),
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
						darajaClient,
					);
				case "callback":
					return handlePaymentCallback(
						job.data.data,
						deps.context,
						internalAdapter,
						adapter,
						apiVersion,
					);
				case "refund_initiation":
					return handleRefundInitiation(
						job.data.data,
						deps.context,
						internalAdapter,
						adapter,
						apiVersion,
						breakers,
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
						darajaClient,
					);
				case "status_poll": {
					// Lost-callback safety net: converge intents stuck non-terminal past
					// the stale threshold via the provider's authoritative status query.
					// A confirmed payment is never applied here — sweepIntent delegates
					// it to the same idempotent payment-callback path a real callback
					// uses; only a definitive failure is applied inline (CAS to FAILED).
					const staleBefore = new Date(
						Date.now() - PAYMENT_STATUS_POLL_STALE_MS,
					);
					const candidates = await internalAdapter.findStalePaymentIntents(
						staleBefore,
						SCHEDULED_CHECK_BATCH_LIMIT,
					);

					let polled = 0;
					let errored = 0;
					for (const intent of candidates) {
						if (!paymentRegistry.has(intent.provider)) continue;
						try {
							const outcome = await sweepIntent(intent, {
								provider: paymentRegistry.resolve(intent.provider),
								internalAdapter,
								onConfirmed: async ({ state }) => {
									await enqueueProviderPaymentResult(queues, {
										provider: intent.provider,
										// The registry is Daraja-only today; intents do not carry
										// a provider account id, so the sweep uses the Daraja
										// account like the initiation path does.
										provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
										payment_intent_id: intent.id,
										provider_transaction_id:
											state.providerReference ??
											intent.provider_transaction_id ??
											"",
										result_code: 0,
										result_description:
											"Recovered via provider status query (status_poll sweep).",
										raw_callback: state.raw as Record<string, unknown>,
									});
								},
							});
							if (outcome.polled) polled++;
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
								{
									payment: { paymentIntentId: intent.id },
								},
							);
						}
					}

					return { candidates: candidates.length, polled, errored };
				}
				case "ledger_conservation_check": {
					// Read-only aggregate money-conservation sweep: verify the append-only
					// ledger still balances per entry group (I1) and is integer-only (I5).
					// The writer guards each group at write time; this is the defense-in-depth
					// that catches anything that ever slipped through (a bug, a manual edit, a
					// partial write). A violation is ALERTED, never auto-corrected — money-unsafe
					// drift is for humans, not a repair job.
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
				case "refund_status_sweep": {
					// Reversal-timeout safety net: a refund enters PROCESSING when Daraja
					// accepts the reversal and only leaves it when the async reversal
					// Result callback arrives. Daraja has no reversal-status query API
					// here, so a Result that is never delivered strands the refund. After
					// a generous timeout we give up and CAS PROCESSING->FAILED via the
					// same atomic/dedup path the initiation-failure branch uses, emitting
					// refund.failed. Age-based, not query-based — nothing to poll.
					const staleBefore = new Date(
						Date.now() - REFUND_STATUS_SWEEP_STALE_MS,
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
								: Date.now(),
						})),
						{ now: Date.now(), thresholdMs: REFUND_STATUS_SWEEP_STALE_MS },
					);
					const staleIds = new Set(stale.map((r) => r.id));

					// A PROCESSING refund whose reversal Result was never delivered is
					// NEVER failed by age (the reversal may have succeeded and only the
					// result was lost — asserting FAILED would misstate that money moved).
					// Instead ask the provider for the actual status and surface the
					// refund for reconciliation, leaving it PROCESSING (merchant-ledger.md
					// P6 / status-sweeper.reconcileStaleRefund).
					let queried = 0;
					let queryFailed = 0;
					let errored = 0;
					for (const refund of candidates) {
						if (!staleIds.has(refund.id)) continue;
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
										await darajaClient.transactionStatusQuery({
											original_conversation_id: refund.provider_reference,
										});
									},
									markReconciliationPending: async (statusQueried) => {
										await internalAdapter.updateRefund(refund.id, {
											provider_metadata: {
												...((refund.provider_metadata as Record<
													string,
													unknown
												>) ?? {}),
												reconciliation: {
													pending: true,
													reason: "reversal_result_not_received",
													last_reconcile_attempt_at_ms: Date.now(),
													// Only true when the provider status query actually
													// ran — never claim a query that threw or was skipped.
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
					// Inbound-C2B recovery safety net: page the recent Pull Transactions
					// window and feed any confirmation our endpoint discarded through the
					// idempotent capture path. Opt-in — only runs when a Pull nominated
					// number is configured (registration is a one-time operator step via
					// darajaClient.registerPullUrls). Re-sweeping is safe: the TransID
					// receipt dedup turns already-settled rows into duplicates.
					const nominatedNumber =
						process.env.DARAJA_PULL_NOMINATED_NUMBER?.trim();
					if (!nominatedNumber) {
						return { skipped: "pull_not_configured" as const };
					}

					const lookbackHours = Math.min(
						48,
						Math.max(1, Number(process.env.DARAJA_PULL_LOOKBACK_HOURS) || 2),
					);
					const endAt = new Date();
					const startAt = new Date(
						endAt.getTime() - lookbackHours * 60 * 60_000,
					);
					const pad = (n: number) => String(n).padStart(2, "0");
					// Daraja interprets the Pull window (StartDate/EndDate) as East Africa
					// Time (UTC+3). Format in EAT regardless of the host timezone so a UTC
					// host doesn't query a window shifted 3h into the past.
					const fmt = (d: Date) => {
						const eat = new Date(d.getTime() + 3 * 60 * 60_000);
						return (
							`${eat.getUTCFullYear()}-${pad(eat.getUTCMonth() + 1)}-${pad(eat.getUTCDate())} ` +
							`${pad(eat.getUTCHours())}:${pad(eat.getUTCMinutes())}:${pad(eat.getUTCSeconds())}`
						);
					};
					const recoveryCtx = {
						context: deps.context,
					} as GenericEndpointContext;

					return sweepPulledTransactions({
						logger: deps.context.logger,
						pullPage: (offset) =>
							darajaClient
								.pullTransactions({
									start_date: fmt(startAt),
									end_date: fmt(endAt),
									offset,
								})
								.then(darajaClient.parsePullTransactions),
						recover: (tx) => recoverPulledC2BTransaction(recoveryCtx, tx),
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
		if (job.attemptsMade < maxAttempts) {
			return;
		}

		// A refund_initiation job that exhausts its BullMQ retries (thrown
		// provider/network errors) would otherwise leave the refund PROCESSING
		// forever until the stale-refund sweep picks it up. Converge it eagerly via
		// the same guarded CAS PROCESSING→FAILED + refund.failed emission the
		// initiation handler uses. The CAS only fires for a still-PROCESSING refund,
		// so a late reversal Result that already settled it wins.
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

		// Compare-and-set from the non-terminal statuses only: a late success (or
		// cancel) between this job's failure and this handler must win, and no
		// failed event is emitted for an intent that is already terminal.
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
							code: providerError.error.code,
							message: errorMessage,
							timestamp: new Date().toISOString(),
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
	for (const [name, worker] of Object.entries({
		webhook: webhookWorker,
		payment: paymentWorker,
		invoice: invoiceWorker,
		subscription: subscriptionWorker,
		...(emailWorker ? { email: emailWorker } : {}),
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
	];

	await Promise.allSettled(all.map((w) => w.close()));
	await flushRuntimeLogs();
};

// ─── Email Templates ───

// Money crosses the queue in KES MINOR units (cents), the internal convention.
// There is no shared *display* formatter (money-scale.ts is the Daraja
// whole-shilling boundary, not presentation), so amounts are formatted for
// humans here: minor units → shillings with two-decimal, grouped digits.
const KES_MINOR_UNITS_PER_SHILLING = 100;
const formatKesMinorUnits = (minorUnits: number): string =>
	`KES ${new Intl.NumberFormat("en-KE", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(minorUnits / KES_MINOR_UNITS_PER_SHILLING)}`;

// due_date crosses the queue as a unix epoch in SECONDS (matching the invoice
// DTO's toUnix()); render it as a plain calendar date for the email.
const formatDueDate = (dueDateUnixSeconds: number): string =>
	new Intl.DateTimeFormat("en-KE", {
		year: "numeric",
		month: "long",
		day: "numeric",
	}).format(new Date(dueDateUnixSeconds * 1000));

const renderPayButton = (paymentLink: string): string =>
	`<p style="margin:24px 0;"><a href="${paymentLink}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-family:sans-serif;">Pay invoice</a></p>`;

// Shared arrears email body — a clear amount due, a prominent CTA to the hosted
// pay page, and the due date. Reused by the finalized and reminder templates so
// the customer-facing payment experience stays consistent.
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
			// Fall back to the previous plain copy when there is no pay link (e.g.
			// CHARGE_AUTOMATICALLY invoices, which are collected without one).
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
