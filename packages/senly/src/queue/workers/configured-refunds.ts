import {
	ProviderRequestStatus,
	transitionProviderRequest,
	ProviderEventRecordStatus,
} from "@senly/machines";
import { transitionRefund } from "@senly/machines/refund/refund.transition.machine";
import type { ResolvedProviderError } from "@senly/provider";
import { EventsEnum, RefundStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	announceRefundRevocations,
	revokeBenefitsForRefundedPayment,
} from "@/core/benefits/grant-service";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { queueAfterTransactionHook } from "@/core/context/transaction";
import { creditableOnPayment } from "@/core/credit-notes/credit-notes";
import { violatesConstraint } from "@/core/idempotency";
import {
	resolveConfiguredRefund,
	resolveClockRefund,
	type RefundSendState,
} from "@/core/payments/configured-refund";
import { verifiedAccount } from "@/core/payments/configured-settlement";
import { operationEvidence } from "@/core/payments/inbound/configured";
import {
	configuredFailure,
	providerResultError,
	paymentErrorForOwner,
} from "@/core/payments/provider-errors";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import {
	refundProcessingAttempt,
	readProviderMetadataObject,
} from "@/core/payments/refund-reversal-claim";
import { UNAVAILABLE_CHECK_RETRY_MS } from "@/core/payments/settle-check";
import { checkProviderState } from "@/core/providers/configured";
import type { RefundResponse } from "@/core/schemas";
import { sealSecret } from "@/core/security/secret-box";
import type { InternalAdapter } from "@/core/types/context";

import { refundCheckJobId, scheduleRefundCheckJob } from "../queues/jobs";
import {
	MAX_CHECK_STEPS,
	eventHashOf,
	invokeOnceWithSignal,
	rescheduleActiveOrEnqueue,
	type NeutralJobDependencies,
} from "./neutral-payment-jobs";
import { emitRefundLifecycle } from "./refunds";

type Work = {
	deps: NeutralJobDependencies;
	refund: RefundResponse;
	send: RefundSendState;
	plan:
		| Awaited<ReturnType<typeof resolveConfiguredRefund>>
		| Awaited<ReturnType<typeof resolveClockRefund>>;
};
type Outcome =
	| { type: "succeeded"; receipt: string; providerReference: string }
	| {
			type: "failed";
			error: ResolvedProviderError;
			providerReference: string | null;
	  }
	| { type: "failed"; simulatedCode: string; providerReference: null }
	| { type: "failed"; reason: "refund_exceeds_refundable" }
	| {
			type: "review";
			reason:
				| "payment_mismatch"
				| "invalid_provider_response"
				| "refund_receipt_conflict"
				| "refund_failed_after_success"
				| "refund_checks_exhausted";
	  };

function settledRefund(refund: RefundResponse, status: ProviderRequestStatus) {
	return (
		refund.status === RefundStatus.SUCCEEDED &&
		!refund.test_clock_id &&
		status === ProviderRequestStatus.ANSWERED &&
		!!refund.provider_reference &&
		!!refund.provider_receipt
	);
}

async function current(
	{ deps: { internalAdapter: store }, refund, send, plan }: Work,
	expected: ProviderRequestStatus,
) {
	const locked = await store.lockRefund(refund.id);
	if (
		!locked ||
		locked.status !== refund.status ||
		(locked.status !== RefundStatus.PROCESSING &&
			!settledRefund(refund, expected) &&
			(locked.status !== RefundStatus.FAILED ||
				locked.provider_receipt !== null)) ||
		locked.provider !== refund.provider ||
		locked.provider_receipt !== refund.provider_receipt ||
		locked.provider_reference !== refund.provider_reference ||
		locked.customer_id !== refund.customer_id ||
		locked.payment_intent_id !== refund.payment_intent_id ||
		locked.currency !== refund.currency ||
		locked.amount !== refund.amount ||
		locked.from_balance ||
		locked.test_clock_id !== ("clockId" in plan ? plan.clockId : null) ||
		locked.transfer_status ||
		locked.destination
	)
		return null;
	const state = await store.findRefundSendState(refund.id);
	if (
		!state ||
		state.configured !== send.configured ||
		state.reference !== send.reference ||
		state.send_status !== expected
	)
		return null;
	if (
		expected === ProviderRequestStatus.NOT_SENT &&
		(state.sent_at !== null ||
			locked.provider_reference ||
			locked.provider_receipt ||
			locked.review_required_at)
	)
		return null;
	return locked;
}
async function update(
	work: Work,
	expected: ProviderRequestStatus,
	data: Parameters<InternalAdapter["updateRefund"]>[1],
) {
	const { deps, refund } = work;
	return runWithTransaction(
		deps.adapter,
		async () => {
			const locked = await current(work, expected);
			if (!locked) return false;
			await deps.internalAdapter.updateRefund(
				refund.id,
				data.provider_metadata
					? {
							...data,
							provider_metadata: {
								...readProviderMetadataObject(locked.provider_metadata),
								...readProviderMetadataObject(data.provider_metadata),
							},
						}
					: data,
			);
			return true;
		},
		{ requireTransaction: true },
	);
}

async function settle(
	work: Work,
	outcome: Outcome,
	expected: ProviderRequestStatus,
	events: Awaited<ReturnType<typeof operationEvidence>> | null,
) {
	const {
		deps: { context, adapter, internalAdapter: store, apiVersion },
		refund,
		plan,
		send,
	} = work;
	const at = "clockId" in plan ? now() : realClock.now();
	const action = outcome.type === "review" ? "review_required" : outcome.type;
	const type =
		outcome.type === "review"
			? EventsEnum.REFUND_REVIEW_REQUIRED
			: outcome.type === "succeeded"
				? EventsEnum.REFUND_SUCCEEDED
				: EventsEnum.REFUND_FAILED;
	const providerStatus =
		"error" in outcome ? outcome.error.statusCode : undefined;
	const error =
		outcome.type === "failed"
			? "reason" in outcome
				? paymentErrorForOwner(
						context.paymentRegistry,
						refund,
						outcome.reason,
						at,
					)
				: "simulatedCode" in outcome
					? providerResultError(
							context,
							refund,
							"refund",
							outcome.simulatedCode,
							at,
						)
					: configuredFailure(
							context.paymentRegistry,
							refund,
							"refund",
							outcome.error,
						)
			: null;
	const late = refund.status === RefundStatus.FAILED;
	const settled = settledRefund(refund, expected);
	if (settled && (outcome.type !== "review" || !events?.hasEvents))
		return false;
	const reviewKey =
		settled && outcome.type === "review"
			? `${type}:${refund.id}:${outcome.reason}`
			: undefined;
	if (
		late &&
		(outcome.type !== "succeeded" ||
			!events?.hasEvents ||
			expected !== ProviderRequestStatus.ANSWERED)
	)
		return false;
	const excessReason = "late_success_exceeds_refundable";
	let refundable = 0;
	const change = await atomicStateChange(adapter, store, {
		requireTransaction: true,
		execute: async () => {
			if (late) {
				const payment = await store.findPaymentIntentById(
					refund.payment_intent_id,
				);
				if (payment?.invoice_id)
					await store.lockInvoiceWithOwners(payment.invoice_id);
			}
			await store.lockCustomer(refund.customer_id);
			await store.lockPaymentIntent(refund.payment_intent_id);
			const locked = await current(work, expected);
			if (!locked) return null;
			if (reviewKey && (await store.findEventByIdempotencyKey(reviewKey))) {
				await events?.processed(refund.payment_intent_id);
				return null;
			}
			if (!settled && outcome.type === "review" && locked.review_required_at)
				return null;
			if (late || outcome.type === "review") {
				const intent = await store.findPaymentIntentById(
					refund.payment_intent_id,
				);
				if (
					!intent ||
					intent.customer_id !== refund.customer_id ||
					intent.currency !== refund.currency
				)
					throw new Error("The payment does not match this refund.");
				refundable = await creditableOnPayment(
					store,
					adapter,
					intent,
					settled ? undefined : refund.id,
				);
			}
			if (settled) return { refund, revoked: [] };
			const excess = late && refund.amount > refundable;
			if (outcome.type !== "review")
				transitionRefund(refund.status, {
					type:
						outcome.type === "succeeded" ? "REFUND_SUCCEEDED" : "REFUND_FAILED",
				});
			if (outcome.type === "succeeded" && "attempt" in plan) {
				const { binding } = plan.attempt;
				const payload = JSON.stringify({
					reference: send.reference,
					originalTransactionId: plan.attempt.originalTransactionId,
					receipt: outcome.receipt,
					providerReference: outcome.providerReference,
					money: plan.attempt.money,
				});
				await store.createProviderEventRecord({
					provider: binding.providerId,
					provider_account_id: verifiedAccount(binding),
					event_id: eventHashOf("refund:" + outcome.receipt),
					event_type: "provider.refund",
					payment_intent_id: refund.payment_intent_id,
					status: ProviderEventRecordStatus.PROCESSED,
					raw_payload: sealSecret(payload, context.secret, "field-encryption"),
					payload_hash: eventHashOf(payload),
					processed_at: at,
				});
			}
			const result = await store.updateRefundStatusIfCurrent(
				refund.id,
				[locked.status],
				outcome.type === "review"
					? {
							status: RefundStatus.PROCESSING,
							review_required_at: at,
							review_reason: outcome.reason,
						}
					: {
							send_status:
								expected === ProviderRequestStatus.NOT_SENT &&
								outcome.type !== "succeeded"
									? ProviderRequestStatus.NOT_SENT
									: ProviderRequestStatus.ANSWERED,
							review_required_at: excess ? at : null,
							review_reason: excess ? excessReason : null,
							last_error: error,
							...(outcome.type === "failed"
								? {
										status: RefundStatus.FAILED,
										failed_at: at,
										...("providerReference" in outcome && {
											provider_reference: outcome.providerReference,
										}),
									}
								: {
										status: RefundStatus.SUCCEEDED,
										succeeded_at: at,
										failed_at: null,
										network:
											"clockId" in plan ? plan.network : plan.state.network,
										...("clockId" in plan && { sent_at: at }),
										provider_reference: outcome.providerReference,
										provider_receipt: outcome.receipt,
									}),
						},
			);
			if (!result)
				throw new Error("Refund changed while applying provider proof.");
			if (outcome.type !== "succeeded") return { refund: result, revoked: [] };
			await postSettledRefund(
				adapter,
				store,
				result,
				0,
				context.paymentRegistry,
			);
			const revoked = await revokeBenefitsForRefundedPayment(context, {
				paymentIntentId: result.payment_intent_id,
			});
			return { refund: result, revoked, excess };
		},
		event: (result) => {
			if (!result) return null;
			const fields = {
				object_type: "refund",
				object_id: refund.id,
				api_version: apiVersion,
				request_id: "refund-check:" + send.reference,
				idempotency_key:
					reviewKey ?? generateEventIdempotencyKey(type, send.reference),
			};
			if (outcome.type === "review")
				return {
					...fields,
					type: EventsEnum.REFUND_REVIEW_REQUIRED,
					data: {
						refund: result.refund,
						review: {
							reason: outcome.reason,
							refund_amount: refund.amount,
							refundable_amount: refundable,
						},
					},
				};
			if (error)
				return {
					...fields,
					type: EventsEnum.REFUND_FAILED,
					data: { refund: result.refund, error },
				};
			return {
				...fields,
				type: EventsEnum.REFUND_SUCCEEDED,
				data: { refund: result.refund },
			};
		},
		afterEvent: async ({ result }) => {
			if (!result || (outcome.type === "review" && !settled)) return;
			await events?.processed(refund.payment_intent_id);
			if (!result.excess) return;
			return store.createEvent({
				type: EventsEnum.REFUND_REVIEW_REQUIRED,
				object_type: "refund",
				object_id: refund.id,
				api_version: apiVersion,
				request_id: "refund-check:" + send.reference,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_REVIEW_REQUIRED,
					send.reference + ":" + excessReason,
				),
				data: {
					refund: result.refund,
					review: {
						reason: excessReason,
						refund_amount: refund.amount,
						refundable_amount: refundable,
					},
				},
			});
		},
	});
	const { result } = change;
	if (!result) return false;
	await queueAfterTransactionHook(async () => {
		await emitRefundLifecycle(
			context,
			store,
			{ result: result.refund, event: change.event },
			{
				scope: type,
				runtimeType: type,
				action,
				objectId: refund.id,
				outcome: outcome.type === "succeeded" ? "succeeded" : "failed",
				before: refund,
				error: error
					? {
							name: "ProviderError",
							message: error.message,
							code: error.code,
							statusCode: providerStatus ?? 402,
						}
					: undefined,
			},
		);
		if ("afterEvent" in change && change.afterEvent) {
			context.logger.error(
				"A late refund exceeded the remaining refundable amount.",
				{
					refundId: refund.id,
					paymentIntentId: refund.payment_intent_id,
					currency: refund.currency,
					amount: refund.amount,
					refundable,
				},
			);
			await emitRefundLifecycle(
				context,
				store,
				{ result: result.refund, event: change.afterEvent },
				{
					scope: EventsEnum.REFUND_REVIEW_REQUIRED,
					runtimeType: EventsEnum.REFUND_REVIEW_REQUIRED,
					action: "review_required",
					objectId: refund.id,
					before: refund,
				},
			);
		}
		await announceRefundRevocations(context, result.revoked);
	});
	return true;
}

async function claimSend(
	input: Pick<Work, "deps" | "refund" | "send">,
	provider?: {
		plan: Awaited<ReturnType<typeof resolveConfiguredRefund>>;
		configured: string;
		sent: ProviderRequestStatus;
	},
) {
	const {
		deps: { adapter, internalAdapter: store },
		refund,
	} = input;
	return runWithTransaction(
		adapter,
		async () => {
			const intent = await store.findPaymentIntentById(
				refund.payment_intent_id,
			);
			if (
				!intent ||
				intent.customer_id !== refund.customer_id ||
				intent.currency !== refund.currency
			)
				throw new Error("The payment does not match this refund.");
			if (intent.invoice_id)
				await store.lockInvoiceWithOwners(intent.invoice_id);
			await store.lockCustomer(refund.customer_id);
			await store.lockPaymentIntent(intent.id);
			const work: Work = {
				...input,
				plan:
					provider?.plan ??
					(await resolveClockRefund(input.deps.context, refund, input.send)),
			};
			const refundable = await creditableOnPayment(
				store,
				adapter,
				intent,
				refund.id,
			);
			if (refund.amount > refundable) {
				const failed = await settle(
					work,
					{ type: "failed", reason: "refund_exceeds_refundable" },
					ProviderRequestStatus.NOT_SENT,
					null,
				);
				return failed ? ("failed" as const) : ("skipped" as const);
			}
			if ("clockId" in work.plan) {
				if (!(await current(work, ProviderRequestStatus.NOT_SENT)))
					return "skipped" as const;
				const { clockId, network, failures } = work.plan;
				const result =
					(await store.takeTestClockOutcome(clockId, "refund", network)) ??
					"success";
				const reference = "sim_refund_" + work.send.reference;
				let outcome: Outcome;
				if (result === "success") {
					outcome = {
						type: "succeeded",
						receipt: reference,
						providerReference: reference,
					};
				} else if (result === "no_response") {
					outcome = { type: "review", reason: "refund_checks_exhausted" };
				} else {
					const simulatedCode = failures?.[result];
					if (!simulatedCode)
						throw new Error(
							"The provider cannot simulate this refund failure.",
						);
					outcome = { type: "failed", simulatedCode, providerReference: null };
				}
				const settled = await settle(
					work,
					outcome,
					ProviderRequestStatus.NOT_SENT,
					null,
				);
				if (!settled)
					throw new Error("The simulated refund changed during settlement.");
				return outcome.type;
			}
			if (!provider) throw new Error("Missing refund plan.");
			const claimed = await update(work, ProviderRequestStatus.NOT_SENT, {
				provider_metadata: { configured_refund: provider.configured },
				send_status: provider.sent,
				sent_at: realClock.now(),
			});
			return claimed ? ("claimed" as const) : ("skipped" as const);
		},
		{ requireTransaction: true },
	);
}

const conflict = (error: Parameters<typeof violatesConstraint>[0]) =>
	[
		"provider_event_records_provider_event_idx",
		"refunds_provider_reference_key",
		"refunds_provider_receipt_idx",
	].some((index) => violatesConstraint(error, index));
export async function sendConfiguredRefund(
	deps: NeutralJobDependencies,
	refund: RefundResponse,
	send: RefundSendState,
) {
	if (
		refund.status !== RefundStatus.PROCESSING ||
		send.send_status !== ProviderRequestStatus.NOT_SENT ||
		refund.review_required_at
	)
		return { status: "skipped" as const };
	const { context, signal, queues } = deps;
	if (refund.test_clock_id) {
		return { status: await claimSend({ deps, refund, send }) };
	}
	const plan = await resolveConfiguredRefund(context, refund, send);
	if (plan.state.claimed || plan.state.evidence || !send.configured)
		return { status: "skipped" as const };
	const claim = { ...plan.state, claimed: true } as const;
	const claimedBinding = sealSecret(
		JSON.stringify(claim),
		context.secret,
		"field-encryption",
	);
	const sent = transitionProviderRequest(ProviderRequestStatus.NOT_SENT, {
		type: "SEND",
	});
	const status = await claimSend(
		{ deps, refund, send },
		{ plan, configured: claimedBinding, sent },
	);
	if (status !== "claimed") return { status };
	const work = {
		deps,
		refund,
		plan,
		send: { ...send, configured: claimedBinding },
	};
	const call = await invokeOnceWithSignal(
		deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["refund.start"],
		(s) => plan.port.send(plan.attempt, s),
		signal,
	);
	const result = call.ok ? call.value : { type: "outcome_unknown" as const };
	if (result.type === "not_sent") {
		await update(work, sent, {
			send_status: transitionProviderRequest(sent, { type: "RELEASE" }),
			sent_at: null,
			provider_metadata: { configured_refund: send.configured },
		});
		return { status: result.type };
	}
	if (result.type === "refused") {
		await settle(
			work,
			{ type: "failed", error: result.error, providerReference: null },
			sent,
			null,
		);
		return { status: result.type };
	}
	if (result.type === "started" && result.providerReference.length > 255) {
		await settle(
			work,
			{ type: "review", reason: "invalid_provider_response" },
			sent,
			null,
		);
		return { status: "review" as const };
	}
	try {
		const changes: Parameters<InternalAdapter["updateRefund"]>[1] = {
			send_status: transitionProviderRequest(sent, {
				type: result.type === "started" ? "ANSWER" : "OUTCOME_UNKNOWN",
			}),
		};
		if (result.type === "started") {
			changes.provider_reference = result.providerReference;
			if (result.evidence)
				changes.provider_metadata = {
					processing_attempt: refundProcessingAttempt(refund),
					configured_refund: sealSecret(
						JSON.stringify({ ...claim, evidence: result.evidence }),
						context.secret,
						"field-encryption",
					),
				};
		}
		const stored = await update(work, sent, changes);
		if (stored && queues)
			await scheduleRefundCheckJob(
				queues,
				{ refund_id: refund.id, attempt: 0 },
				UNAVAILABLE_CHECK_RETRY_MS,
			);
		return { status: result.type, refundId: refund.id };
	} catch (error) {
		if (!conflict(error)) throw error;
		await settle(
			work,
			{ type: "review", reason: "refund_receipt_conflict" },
			sent,
			null,
		);
		return { status: "review" as const };
	}
}
export async function checkConfiguredRefund(
	deps: NeutralJobDependencies,
	refund: RefundResponse,
	send: RefundSendState,
	step: number,
) {
	const result = await checkRefundEvidence(deps, refund, send, step);
	if (result) return result;
	const fresh = await deps.internalAdapter.findRefundById(refund.id);
	const state = await deps.internalAdapter.findRefundSendState(refund.id);
	const skipped = { status: "skipped" } as const;
	if (!fresh || !state?.configured || state.reference !== send.reference)
		return skipped;
	return (await checkRefundEvidence(deps, fresh, state, step)) ?? skipped;
}

const pendingRefundCheckMinutes = [1, 5, 15, 60, 360, 720];

async function checkRefundEvidence(
	deps: NeutralJobDependencies,
	refund: RefundResponse,
	send: RefundSendState,
	step: number,
) {
	const late =
		refund.status === RefundStatus.FAILED &&
		send.send_status === ProviderRequestStatus.ANSWERED &&
		!!refund.provider_reference &&
		!refund.provider_receipt;
	const settled = settledRefund(refund, send.send_status);
	if (
		(!late && !settled && refund.status !== RefundStatus.PROCESSING) ||
		send.send_status === ProviderRequestStatus.NOT_SENT ||
		send.send_status === ProviderRequestStatus.EXHAUSTED
	)
		return { status: "skipped" as const };
	const { context, signal } = deps;
	const plan = await resolveConfiguredRefund(context, refund, send);
	const work = { deps, refund, send, plan };
	const events = await operationEvidence(
		context,
		plan.attempt,
		refund.provider_reference,
	);
	if ((late || settled) && (!plan.state.claimed || !events.hasEvents))
		return { status: "skipped" as const };
	const review = async (
		reason: Extract<Outcome, { type: "review" }>["reason"],
	) => {
		if (late) return { status: "skipped" as const };
		const applied = await settle(
			work,
			{ type: "review", reason },
			send.send_status,
			events,
		);
		if (!applied && events.hasEvents && !settled && !refund.review_required_at)
			return null;
		return { status: "review" as const, refundId: refund.id };
	};
	const call = await invokeOnceWithSignal(
		PROVIDER_CALL_SETTINGS.timeoutMs["refund.query"],
		(s) =>
			plan.port.query(
				{
					...plan.attempt,
					providerReference: refund.provider_reference,
					evidence: [
						...(plan.state.evidence ? [plan.state.evidence] : []),
						...events.evidence,
					],
				},
				s,
			),
		signal,
	);
	await checkProviderState(context);
	const proof = call.ok ? call.value : null;
	if (settled) {
		if (proof?.status === "failed")
			return review("refund_failed_after_success");
		if (proof?.status === "succeeded") {
			if (proof.transactionId !== refund.provider_receipt)
				return review("refund_receipt_conflict");
			await events.processed(refund.payment_intent_id);
			return { status: "skipped" as const };
		}
	}
	if (late && proof?.status === "failed") return { status: "skipped" as const };
	if (proof?.status === "review")
		return review(
			proof.reason === "payment_mismatch"
				? "payment_mismatch"
				: "invalid_provider_response",
		);
	if (proof?.status === "succeeded" || proof?.status === "failed") {
		if (
			(proof.status === "succeeded" && proof.transactionId.length > 255) ||
			proof.providerReference.length > 255
		)
			return review("invalid_provider_response");
		try {
			const applied = await settle(
				work,
				proof.status === "succeeded"
					? {
							type: "succeeded",
							receipt: proof.transactionId,
							providerReference: proof.providerReference,
						}
					: {
							type: "failed",
							error: proof.error,
							providerReference: proof.providerReference,
						},
				send.send_status,
				events,
			);
			if (!applied && events.hasEvents) return null;
			if (!applied) return { status: "skipped" as const };
		} catch (error) {
			if (!conflict(error)) throw error;
			return review("refund_receipt_conflict");
		}
		return { status: proof.status, refundId: refund.id };
	}
	if (step + 1 >= MAX_CHECK_STEPS) return review("refund_checks_exhausted");
	const data = { refund_id: refund.id, attempt: step + 1 };
	const delayMs =
		proof?.status === "pending" &&
		send.send_status === ProviderRequestStatus.ANSWERED &&
		refund.provider_reference
			? (pendingRefundCheckMinutes[step] ?? 24 * 60) * 60_000
			: UNAVAILABLE_CHECK_RETRY_MS;
	await rescheduleActiveOrEnqueue(
		deps,
		deps.job?.id ?? refundCheckJobId(refund.id),
		{ type: "refund_check", data },
		delayMs,
		async (queues, delay) => {
			await scheduleRefundCheckJob(queues, data, delay);
		},
	);
	return { status: proof?.status ?? "unavailable", refundId: refund.id };
}
