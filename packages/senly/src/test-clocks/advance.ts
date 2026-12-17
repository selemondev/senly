import { ApiError, TestClockAdvanceFailedError } from "@senly/errors";
import { testClockLifecycle } from "@senly/machines/test_clock/test_clock.transition.machine";
import { AuditActor, EventsEnum, TestClockStatus } from "@senly/shared";
import type { Job, JobType } from "bullmq";
import * as z from "zod";

import { expireMeterCreditWithState } from "@/core/benefits/credit-expiry";
import { expireOpenCheckoutSession } from "@/core/checkout/expire-session";
import { fixedClock, realClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	conflictingRefundId,
	isRefundStatusCheckDue,
	isReversalRecheckDue,
	markReversalResultNotReceived,
	requeueStoredReversalResult,
} from "@/core/payments/refund-reversal-claim";
import { checkRecordedRefundTransfer } from "@/core/payments/refund-transfer-check";
import { reconcileStaleRefund } from "@/core/payments/status-sweeper";
import { isPayoutStatusCheckDue } from "@/core/payouts/send-state";
import { handlePayoutStatusCheck } from "@/core/payouts/status";
import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import {
	handleInvoiceFinalize,
	runInvoiceDunningAction,
} from "@/core/queue/workers/invoices";
import { handlePaymentStatusCheck } from "@/core/queue/workers/payments";
import { handleSubscriptionReminder } from "@/core/queue/workers/subscription-reminders";
import {
	handleSubscriptionDunning,
	handleSubscriptionDunningReminder,
	handleSubscriptionIncompleteExpiry,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
	handleSubscriptionTrialEnd,
} from "@/core/queue/workers/subscriptions";
import type { WorkerDependencies } from "@/core/queue/workers/worker.config";
import { resolveReminderLeadDays } from "@/core/subscriptions/reminders";
import {
	applyDunningOverride,
	maxDunningAttempts,
} from "@/core/subscriptions/retry-policy";
import type {
	PaymentContext,
	TestClockDueEvent,
	TestClockResponse,
} from "@/core/types/context";
import type {
	InvoiceJobData,
	SubscriptionJobData,
	TestClockJobData,
} from "@/core/types/queues.interface";

import { drainTestClock } from "./drain";
import { settleTestClock } from "./events";

export type TestClockAdvanceDeps = Pick<
	WorkerDependencies,
	| "context"
	| "adapter"
	| "internalAdapter"
	| "queues"
	| "apiVersion"
	| "breakers"
	| "darajaAdapter"
	| "darajaAdapterFor"
>;

const STATUS_CHECK_MAX_ATTEMPTS = 3;

export const eventRowId = (event: TestClockDueEvent): string => {
	switch (event.type) {
		case "renewal":
		case "reminder":
		case "trial_end":
		case "resume":
		case "incomplete_expiry":
			return event.subscription_id;
		case "dunning":
		case "dunning_reminder":
		case "invoice_finalize":
		case "invoice_reminder":
			return event.invoice_id;
		case "checkout_expiry":
			return event.checkout_session_id;
		case "payment_status_check":
			return event.payment_intent_id;
		case "meter_credit_expiry":
			return event.credit_id;
		case "refund_recheck":
		case "refund_status_check":
		case "refund_transfer_check":
			return event.refund_id;
		case "payout_status_check":
			return event.payout_id;
	}
};

const runDueEvent = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
	event: TestClockDueEvent,
): Promise<void> => {
	const { context, internalAdapter, queues, adapter, apiVersion } = deps;
	const jobId = `clock:${testClockId}:${event.type}:${eventRowId(event)}`;
	// SAFETY: the handlers read only `id` and `data` from the job.
	const subscriptionJob = (data: SubscriptionJobData) =>
		({ id: jobId, data }) as Job<SubscriptionJobData>;

	switch (event.type) {
		case "renewal":
			await handleSubscriptionRenewal(
				context,
				subscriptionJob({
					type: "renewal",
					data: {
						subscription_id: event.subscription_id,
						period_end: event.period_end,
					},
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "trial_end":
			await handleSubscriptionTrialEnd(
				context,
				subscriptionJob({
					type: "trial_end",
					data: { subscription_id: event.subscription_id },
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "reminder":
			await handleSubscriptionReminder(
				context,
				subscriptionJob({
					type: "reminder",
					data: {
						subscription_id: event.subscription_id,
						kind: event.kind,
						period_end: event.period_end,
					},
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "resume":
			await handleSubscriptionResume(
				context,
				subscriptionJob({
					type: "resume",
					data: { subscription_id: event.subscription_id },
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "incomplete_expiry":
			await handleSubscriptionIncompleteExpiry(
				context,
				subscriptionJob({
					type: "incomplete_expiry",
					data: { subscription_id: event.subscription_id },
				}),
				internalAdapter,
				adapter,
				apiVersion,
			);
			return;
		case "dunning": {
			const maxAttempts = maxDunningAttempts(
				applyDunningOverride(
					context.dunning,
					await internalAdapter.findSubscriptionDunning(event.subscription_id),
				),
			);
			await handleSubscriptionDunning(
				context,
				subscriptionJob({
					type: "dunning",
					data: {
						subscription_id: event.subscription_id,
						invoice_id: event.invoice_id,
						attempt: Math.min(event.attempt, maxAttempts + 1),
						max_attempts: maxAttempts,
					},
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		}
		case "dunning_reminder":
			await handleSubscriptionDunningReminder(
				context,
				subscriptionJob({
					type: "dunning_reminder",
					data: {
						subscription_id: event.subscription_id,
						invoice_id: event.invoice_id,
						attempt: event.attempt,
					},
				}),
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "invoice_finalize":
			await handleInvoiceFinalize(
				context,
				// SAFETY: the handler reads only `id` and `data` from the job.
				{
					id: jobId,
					data: { type: "finalize", data: { invoice_id: event.invoice_id } },
				} as Job<InvoiceJobData>,
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		case "invoice_reminder": {
			const invoice = await internalAdapter.findInvoiceById(event.invoice_id);
			if (!invoice) return;
			await runInvoiceDunningAction(
				context,
				invoice,
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			return;
		}
		case "checkout_expiry":
			try {
				await expireOpenCheckoutSession(
					context,
					stripPrefix(event.checkout_session_id),
					AuditActor.SYSTEM,
				);
			} catch (error) {
				if (
					error instanceof ApiError &&
					(error.errorCode === "PAYMENT_IN_PROGRESS" ||
						error.errorCode === "SESSION_NOT_OPEN")
				) {
					return;
				}
				throw error;
			}
			return;
		case "payment_status_check": {
			const intent = await internalAdapter.findPaymentIntentById(
				event.payment_intent_id,
			);
			if (!intent) return;
			const round = await readAttemptRound(internalAdapter, intent.id);
			const providerTransactionId = round.latest?.provider_reference ?? null;
			if (!providerTransactionId) return;
			await handlePaymentStatusCheck(
				{
					payment_intent_id: intent.id,
					provider: round.latest?.provider ?? "DARAJA",
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					provider_transaction_id: providerTransactionId,
					initiation_attempt: currentPromptRound(round),
					attempt: STATUS_CHECK_MAX_ATTEMPTS,
					max_attempts: STATUS_CHECK_MAX_ATTEMPTS,
				},
				context,
				internalAdapter,
				queues,
				deps.breakers,
				deps.darajaAdapterFor ?? (() => deps.darajaAdapter),
			);
			return;
		}
		case "meter_credit_expiry":
			await expireMeterCreditWithState(
				{ ...context, internalAdapter, adapter },
				event.credit_id,
			);
			return;
		case "refund_recheck": {
			const flagged = await internalAdapter.findRefundById(event.refund_id);
			const claimantId = flagged ? conflictingRefundId(flagged) : undefined;
			const claimant = claimantId
				? await internalAdapter.findRefundById(claimantId)
				: null;
			if (!flagged || !claimant || !isReversalRecheckDue(flagged, claimant)) {
				return;
			}
			await requeueStoredReversalResult(queues, flagged, claimant);
			return;
		}
		case "refund_status_check": {
			const refund = await internalAdapter.findRefundById(event.refund_id);
			const reference = refund?.provider_reference;
			if (!refund || !reference || !isRefundStatusCheckDue(refund)) return;
			const darajaAdapterFor =
				deps.darajaAdapterFor ?? (() => deps.darajaAdapter);
			await reconcileStaleRefund(
				{ id: refund.id },
				{
					queryReversalStatus: async () =>
						issueTransactionStatusQuery(
							(await darajaAdapterFor(refund.test_clock_id)).directClient,
							context.options.redis,
							{ original_conversation_id: reference },
							{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
						),
					markReconciliationPending: (statusQueried) =>
						markReversalResultNotReceived(
							adapter,
							internalAdapter,
							refund.id,
							statusQueried,
						),
					logger: context.logger,
				},
			);
			return;
		}
		case "refund_transfer_check":
			await checkRecordedRefundTransfer(context, {
				refundId: event.refund_id,
				apiVersion,
				requestId: `refund-check:${stripPrefix(event.refund_id)}`,
			});
			return;
		case "payout_status_check": {
			const payout = await internalAdapter.findPayoutById(event.payout_id);
			if (!payout || !isPayoutStatusCheckDue(payout)) return;
			await handlePayoutStatusCheck(
				{ payout_id: payout.id },
				context,
				internalAdapter,
				adapter,
				async (testClockId) =>
					(await (deps.darajaAdapterFor?.(testClockId) ?? deps.darajaAdapter))
						.directClient,
			);
			return;
		}
	}
};

const UNEXPECTED_CAUSE = "An unexpected error occurred";

const errorCodeSchema = z.object({ code: z.string() });

interface FailureCause {
	code: string;
	message: string;
}

// STRUCTURAL: normalizes unknown thrown values from catch blocks into a stored failure cause.
const failureCause = (error: unknown): FailureCause => {
	if (error instanceof ApiError) {
		return { code: error.errorCode, message: error.message };
	}
	const parsed =
		error instanceof Error ? errorCodeSchema.safeParse(error) : null;
	return {
		code: parsed?.success ? parsed.data.code : "INTERNAL_ERROR",
		message: UNEXPECTED_CAUSE,
	};
};

type FailedStep = { type: string; id: string };

const advanceStep = (testClockId: string): FailedStep => ({
	type: "test_clock_advance",
	id: testClockId,
});

const internalCause = { code: "INTERNAL_ERROR", message: UNEXPECTED_CAUSE };

const lostCause = {
	code: "TEST_CLOCK_ADVANCE_LOST",
	message:
		"The advance job stopped without finishing and is no longer queued. Advance again to resume.",
};

const TEST_CLOCK_ADVANCE_LOST_AFTER_MS = 60_000;

const LIVE_ADVANCE_JOB_STATES: JobType[] = [
	"active",
	"waiting",
	"delayed",
	"prioritized",
	"waiting-children",
];

const ADVANCE_SUCCEEDED_FROM = testClockLifecycle.sources({
	type: "ADVANCE_SUCCEEDED",
});
const ADVANCE_FAILED_FROM = testClockLifecycle.sources({
	type: "ADVANCE_FAILED",
});
const ADVANCE_LOST_FROM = testClockLifecycle.sources({ type: "ADVANCE_LOST" });

type SettleDeps = Parameters<typeof settleTestClock>[0];

const settleFailed = async (
	deps: SettleDeps,
	testClockId: string,
	from: TestClockStatus[],
	failedAt: Date,
	step: FailedStep,
	cause: { code: string; message: string },
): Promise<TestClockResponse | null> => {
	const failure = new TestClockAdvanceFailedError({
		testClockId,
		failedAt: Math.floor(failedAt.getTime() / 1000),
		event: step,
		cause,
	});
	return settleTestClock(
		deps,
		testClockId,
		EventsEnum.TEST_CLOCK_FAILED,
		from,
		{
			status: TestClockStatus.FAILED,
			advance_target: null,
			failure: {
				code: failure.errorCode,
				message: failure.message,
				context: failure.context ?? {},
			},
		},
	);
};

// STRUCTURAL: accepts an arbitrary caught worker error to log and record advance failure.
export const failDeadTestClockAdvance = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
	error: unknown,
): Promise<void> => {
	const clock = await deps.internalAdapter.findTestClockById(testClockId);
	if (!clock || !ADVANCE_FAILED_FROM.includes(clock.status)) return;
	deps.context.logger.error(
		error instanceof Error ? error : new Error(String(error)),
		{ details: { operation: "test_clock_advance", testClockId } },
	);
	await settleFailed(
		deps,
		testClockId,
		ADVANCE_FAILED_FROM,
		new Date(clock.frozen_time * 1000),
		advanceStep(testClockId),
		internalCause,
	);
};

export const failLostTestClockAdvance = async (
	context: PaymentContext,
	clock: TestClockResponse,
): Promise<TestClockResponse> => {
	if (!ADVANCE_LOST_FROM.includes(clock.status)) return clock;
	const idleMs = realClock.now().getTime() - clock.updated_at * 1000;
	if (idleMs < TEST_CLOCK_ADVANCE_LOST_AFTER_MS) return clock;
	const queue = context.internalQueues?.testClock;
	if (!queue) return clock;
	const jobs: Array<Job<TestClockJobData> | undefined> = await queue.getJobs(
		LIVE_ADVANCE_JOB_STATES,
	);
	const clockId = stripPrefix(clock.id);
	if (
		jobs.some(
			(job) => job && stripPrefix(job.data.data.test_clock_id) === clockId,
		)
	) {
		return clock;
	}
	context.logger.warn(
		"Failing a test clock advance whose job is no longer queued",
		{
			code: lostCause.code,
			details: {
				operation: "test_clock_advance",
				testClockId: clock.id,
				idleMs,
			},
		},
	);
	const failed = await settleFailed(
		{
			context,
			adapter: context.adapter,
			internalAdapter: context.internalAdapter,
			apiVersion: context.version,
		},
		clock.id,
		ADVANCE_LOST_FROM,
		new Date(clock.frozen_time * 1000),
		advanceStep(clock.id),
		lostCause,
	);
	return failed ?? clock;
};

export const runTestClockAdvance = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
): Promise<void> => {
	const { internalAdapter } = deps;
	const clock = await internalAdapter.findTestClockById(testClockId);
	if (
		!clock ||
		!ADVANCE_SUCCEEDED_FROM.includes(clock.status) ||
		clock.advance_target === null
	) {
		return;
	}
	const target = new Date(clock.advance_target * 1000);
	let current = new Date(clock.frozen_time * 1000);
	let skip: Array<{ type: TestClockDueEvent["type"]; id: string; at: Date }> =
		[];
	const handled = new Set<string>();
	const handledKey = (type: TestClockDueEvent["type"], id: string, at: Date) =>
		`${type}:${stripPrefix(id)}:${at.getTime()}`;
	let otherEventRan = false;
	// period end cost one drain instead of a thousand.
	let undrained = true;
	let lastStep = advanceStep(testClockId);

	// STRUCTURAL: accepts an arbitrary caught error to log and record advance failure.
	const fail = async (
		step: FailedStep,
		cause: FailureCause,
		error: unknown,
	) => {
		deps.context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: { operation: "test_clock_advance", testClockId, event: step },
			},
		);
		await settleFailed(
			deps,
			testClockId,
			ADVANCE_FAILED_FROM,
			current,
			step,
			cause,
		);
	};

	try {
		for (;;) {
			const event = await internalAdapter.findNextTestClockEvent(
				testClockId,
				target,
				skip,
				deps.context.dunning,
				resolveReminderLeadDays(deps.context.options),
			);
			const id = event ? eventRowId(event) : null;
			const key = event && id ? handledKey(event.type, id, event.at) : null;
			const repeated = key !== null && handled.has(key);
			if (
				undrained &&
				(!event || repeated || event.at.getTime() > current.getTime())
			) {
				undrained = false;
				try {
					await drainTestClock(deps, testClockId);
				} catch (error) {
					await fail(lastStep, failureCause(error), error);
					return;
				}
				if (otherEventRan) {
					otherEventRan = false;
					skip = skip.filter((entry) => {
						if (entry.type !== "checkout_expiry") return true;
						handled.delete(handledKey(entry.type, entry.id, entry.at));
						return false;
					});
				}
				continue;
			}
			if (!event || !id || !key) break;
			if (repeated) {
				skip.push({ type: event.type, id, at: event.at });
				continue;
			}
			handled.add(key);

			if (event.at.getTime() > current.getTime()) {
				current = event.at;
				await internalAdapter.setTestClockTime(testClockId, current);
			}
			const step = { type: event.type, id };
			try {
				await runWithClock(fixedClock(testClockId, current), () =>
					runDueEvent(deps, testClockId, event),
				);
			} catch (error) {
				await fail(step, failureCause(error), error);
				return;
			}
			lastStep = step;
			if (event.type !== "checkout_expiry") otherEventRan = true;
			undrained = true;
		}

		await settleTestClock(
			deps,
			testClockId,
			EventsEnum.TEST_CLOCK_READY,
			ADVANCE_SUCCEEDED_FROM,
			{
				status: TestClockStatus.READY,
				frozen_time: target,
				advance_target: null,
				failure: null,
			},
		);
	} catch (error) {
		await fail(advanceStep(testClockId), internalCause, error);
	}
};
