import type { PaymentError } from "@senly/errors/types";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import {
	dunningPolicyOf,
	recordInvoicePaymentFailure,
	runInvoicePaymentFailureEffects,
} from "@/core/subscriptions/dunning";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { ApiVersion } from "@/core/utils/version";

import { isLivePaymentAttempt } from "./attempt-rounds";
import { closedChargeSchedule } from "./intent-provider-state";
import { movePaymentAttempt } from "./status";

const ATTEMPT_FAILED_SOURCES = paymentIntentLifecycle.sources({
	type: "ATTEMPT_FAILED",
});
export const rawPayloadSchema = z.looseObject({}).catch({});
export const isUnsentPrompt = (attempt: PaymentAttemptRecord) =>
	attempt.flow === "PUSH_PROMPT" &&
	attempt.status === "STARTED" &&
	attempt.sent_at === null &&
	attempt.provider_reference === null;
export const attemptHoldUntil = (attempt: PaymentAttemptRecord): Date | null =>
	attempt.watch_until !== null &&
	attempt.expires_at !== null &&
	attempt.watch_until.getTime() > attempt.expires_at.getTime()
		? attempt.watch_until
		: (attempt.watch_until ?? attempt.expires_at);

export const failAttemptAndIntent = async (
	deps: {
		context: PaymentContext;
		adapter: DBAdapter;
		internalAdapter: InternalAdapter;
		apiVersion: ApiVersion;
	},
	attempt: PaymentAttemptRecord,
	paymentError: Omit<PaymentError, "code"> & { code: string },
	requestId: string,
	options: {
		expiresBy?: Date;
		invoiceFailure?: "record" | "defer";
		checkedDelivery?: string;
		onlyUnsent?: boolean;
	} = {},
): Promise<{
	heldUntil: Date | null;
	attempt: PaymentAttemptRecord | null;
}> => {
	const { expiresBy, invoiceFailure: invoiceFailureMode = "record" } = options;
	const existingIntent = deps.internalAdapter.findPaymentIntentById
		? await deps.internalAdapter.findPaymentIntentById(
				attempt.payment_intent_id,
			)
		: null;
	const failed = await atomicStateChange(deps.adapter, deps.internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			if (
				existingIntent?.invoice_id &&
				deps.internalAdapter.lockInvoiceWithOwners
			) {
				await deps.internalAdapter.lockInvoiceWithOwners(
					existingIntent.invoice_id,
				);
			}
			await deps.internalAdapter.lockPaymentIntent(attempt.payment_intent_id);
			const attempts = await deps.internalAdapter.lockPaymentAttemptsForIntent(
				attempt.payment_intent_id,
			);
			const live = attempts.find((row) => row.id === attempt.id);
			if (
				!live ||
				!isLivePaymentAttempt(live) ||
				(options.onlyUnsent && !isUnsentPrompt(live))
			) {
				return {
					failedAttempt: live ?? null,
					paymentIntent: null,
					invoiceFailure: null,
					heldUntil: null,
				};
			}
			const holdUntil = attemptHoldUntil(live);
			if (
				expiresBy !== undefined &&
				holdUntil !== null &&
				holdUntil.getTime() > expiresBy.getTime()
			) {
				return {
					paymentIntent: null,
					invoiceFailure: null,
					heldUntil: holdUntil,
					failedAttempt: live,
				};
			}
			const failedAttempt = await movePaymentAttempt(
				{ adapter: deps.adapter, internalAdapter: deps.internalAdapter },
				live,
				{ type: "FAIL" },
				{
					last_error: paymentError,
					...closedChargeSchedule(
						live,
						realClock.now(),
						options.checkedDelivery,
					),
				},
			);
			const paymentIntent =
				await deps.internalAdapter.updatePaymentIntentStatusIfCurrent(
					attempt.payment_intent_id,
					ATTEMPT_FAILED_SOURCES,
					{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
				);
			const refreshed =
				paymentIntent && deps.internalAdapter.findPaymentIntentById
					? ((await deps.internalAdapter.findPaymentIntentById(
							attempt.payment_intent_id,
						)) ?? paymentIntent)
					: paymentIntent;
			const deferInvoiceFailure =
				invoiceFailureMode === "defer" && Boolean(refreshed?.invoice_id);
			if (deferInvoiceFailure) {
				await deps.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					failedAttempt.id,
					[failedAttempt.status],
					{
						status: failedAttempt.status,
						raw: {
							...rawPayloadSchema.parse(failedAttempt.raw),
							pending_invoice_failure: paymentError.code,
						},
					},
				);
			}
			const invoiceFailure =
				!deferInvoiceFailure &&
				refreshed?.invoice_id &&
				Boolean(deps.internalAdapter.findInvoiceById) &&
				deps.context?.dunning
					? await recordInvoicePaymentFailure(deps.internalAdapter, refreshed, {
							apiVersion: deps.apiVersion,
							requestId,
							attemptId: live.id,
							error: {
								code: paymentError.code,
								message: paymentError.message,
							},
							dunning: dunningPolicyOf(deps.context),
						})
					: null;
			return {
				failedAttempt,
				paymentIntent: refreshed,
				invoiceFailure,
				heldUntil: null,
			};
		},
		event: ({ paymentIntent }) =>
			paymentIntent
				? {
						type: EventsEnum.PAYMENT_INTENT_FAILED,
						data: { payment_intent: paymentIntent, error: paymentError },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: deps.apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_FAILED,
							`${paymentIntent.id}:${attempt.id}`,
						),
					}
				: null,
	});
	if (failed.result.invoiceFailure) {
		await runInvoicePaymentFailureEffects(
			deps.context,
			failed.result.invoiceFailure,
		);
	}
	return {
		heldUntil: failed.result.heldUntil,
		attempt: failed.result.failedAttempt,
	};
};
