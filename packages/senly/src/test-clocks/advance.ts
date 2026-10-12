import { ApiError, TestClockAdvanceFailedError } from "@senly/errors";
import { AuditActor, EventsEnum } from "@senly/shared";
import type { Job } from "bullmq";

import { expireOpenCheckoutSession } from "@/core/checkout/expire-session";
import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { DUNNING_MAX_ATTEMPTS } from "@/core/queue/queues/jobs";
import {
	handleInvoiceFinalize,
	handlePaymentStatusCheck,
	handleSubscriptionDunning,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
	handleSubscriptionTrialEnd,
	runInvoiceDunningAction,
} from "@/core/queue/workers/worker";
import type { WorkerDependencies } from "@/core/queue/workers/worker.config";
import type { TestClockDueEvent } from "@/core/types/context";
import type {
	InvoiceJobData,
	SubscriptionJobData,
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
	| "darajaClient"
	| "darajaClientFor"
>;

// Mirrors the payment status_check chain: the last attempt records a final issue instead of rescheduling.
const STATUS_CHECK_MAX_ATTEMPTS = 3;

const eventRowId = (event: TestClockDueEvent): string => {
	switch (event.type) {
		case "renewal":
		case "trial_end":
		case "resume":
			return event.subscription_id;
		case "dunning":
		case "invoice_finalize":
		case "invoice_reminder":
			return event.invoice_id;
		case "checkout_expiry":
			return event.checkout_session_id;
		case "payment_status_check":
			return event.payment_intent_id;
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
		case "dunning":
			await handleSubscriptionDunning(
				context,
				subscriptionJob({
					type: "dunning",
					data: {
						subscription_id: event.subscription_id,
						invoice_id: event.invoice_id,
						// Capped as the dunning sweep caps it: one past the max takes the exhaustion path.
						attempt: Math.min(event.attempt, DUNNING_MAX_ATTEMPTS + 1),
						max_attempts: DUNNING_MAX_ATTEMPTS,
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
				// The expiry sweep defers these too; a payment settling or a closed session is not a failure.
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
			if (!intent?.provider_transaction_id) return;
			await handlePaymentStatusCheck(
				{
					payment_intent_id: intent.id,
					provider: intent.provider,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					provider_transaction_id: intent.provider_transaction_id,
					attempt: STATUS_CHECK_MAX_ATTEMPTS,
					max_attempts: STATUS_CHECK_MAX_ATTEMPTS,
				},
				context,
				internalAdapter,
				queues,
				deps.breakers,
				deps.darajaClientFor ?? (() => deps.darajaClient),
			);
			return;
		}
	}
};

const failureCause = (error: unknown): { code: string; message: string } => {
	if (error instanceof ApiError) {
		return { code: error.errorCode, message: error.message };
	}
	if (error instanceof Error) {
		const code = (error as Error & { code?: unknown }).code;
		return {
			code: typeof code === "string" ? code : "INTERNAL_ERROR",
			message: error.message,
		};
	}
	return { code: "INTERNAL_ERROR", message: String(error) };
};

type FailedStep = { type: string; id: string };

// Failures outside any due event (reading the next event, moving the time, settling, a dead job)
// are attributed to the advance itself.
const advanceStep = (testClockId: string): FailedStep => ({
	type: "test_clock_advance",
	id: testClockId,
});

const internalCause = (error: unknown) => ({
	code: "INTERNAL_ERROR",
	message: error instanceof Error ? error.message : String(error),
});

const settleFailed = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
	failedAt: Date,
	step: FailedStep,
	cause: { code: string; message: string },
) => {
	const failure = new TestClockAdvanceFailedError({
		testClockId,
		failedAt: Math.floor(failedAt.getTime() / 1000),
		event: step,
		cause,
	});
	await settleTestClock(deps, testClockId, EventsEnum.TEST_CLOCK_FAILED, {
		status: "FAILED",
		advance_target: null,
		failure: {
			code: failure.errorCode,
			message: failure.message,
			context: failure.context ?? {},
		},
	});
};

/** Settles a clock that an advance job left `ADVANCING` when the job died; a no-op once it settled. */
export const failDeadTestClockAdvance = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
	error: unknown,
): Promise<void> => {
	const clock = await deps.internalAdapter.findTestClockById(testClockId);
	if (clock?.status !== "ADVANCING") return;
	await settleFailed(
		deps,
		testClockId,
		new Date(clock.frozen_time * 1000),
		advanceStep(testClockId),
		internalCause(error),
	);
};

/**
 * Runs every due event on the clock up to its `advance_target`, in time order, then marks it `READY`.
 * Any error marks it `FAILED`; completed steps stay committed and a later advance resumes.
 */
export const runTestClockAdvance = async (
	deps: TestClockAdvanceDeps,
	testClockId: string,
): Promise<void> => {
	const { internalAdapter } = deps;
	const clock = await internalAdapter.findTestClockById(testClockId);
	if (!clock || clock.status !== "ADVANCING" || clock.advance_target === null) {
		return;
	}
	const target = new Date(clock.advance_target * 1000);
	let current = new Date(clock.frozen_time * 1000);
	// An event that comes back unchanged after its handler ran and the clock drained made no progress
	// (a reminder with no payment link, a dunning retry on a subscription no longer past due); skip
	// it so the loop ends.
	const skip: Array<{ type: TestClockDueEvent["type"]; id: string; at: Date }> =
		[];
	const handled = new Set<string>();
	// Events due at the same instant run back to back and drain once, so a thousand renewals on one
	// period end cost one drain instead of a thousand. Starts true: work queued before the advance
	// (a route's payment initiation) settles before time first moves, or before READY if nothing ran.
	let undrained = true;
	let lastStep = advanceStep(testClockId);

	const fail = async (
		step: FailedStep,
		cause: { code: string; message: string },
		error: unknown,
	) => {
		deps.context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: { operation: "test_clock_advance", testClockId, event: step },
			},
		);
		await settleFailed(deps, testClockId, current, step, cause);
	};

	try {
		for (;;) {
			const event = await internalAdapter.findNextTestClockEvent(
				testClockId,
				target,
				skip,
			);
			const id = event ? eventRowId(event) : null;
			const key =
				event && id
					? `${event.type}:${stripPrefix(id)}:${event.at.getTime()}`
					: null;
			const repeated = key !== null && handled.has(key);
			// Drain before time moves on, before finishing, and before judging a repeat: work still in
			// the queues may be what the repeated event is waiting for.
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
				continue;
			}
			if (!event || !id || !key) break;
			if (repeated) {
				skip.push({ type: event.type, id, at: event.at });
				continue;
			}
			handled.add(key);

			// Rows due before the clock's time (skipped by an earlier advance) run now; time never goes back.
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
			undrained = true;
		}

		await settleTestClock(deps, testClockId, EventsEnum.TEST_CLOCK_READY, {
			status: "READY",
			frozen_time: target,
			advance_target: null,
			failure: null,
		});
	} catch (error) {
		await fail(advanceStep(testClockId), internalCause(error), error);
	}
};
