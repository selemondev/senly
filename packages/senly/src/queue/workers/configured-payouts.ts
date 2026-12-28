import {
	ProviderRequestStatus,
	transitionProviderRequest,
} from "@senly/machines";
import { PayoutStatus } from "@senly/shared";

import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { operationEvidence } from "@/core/payments/inbound/configured";
import { UNAVAILABLE_CHECK_RETRY_MS } from "@/core/payments/settle-check";
import {
	isPayoutUnsent,
	resolveConfiguredPayout,
	samePayout,
} from "@/core/payouts/provider";
import {
	settleConfiguredPayout,
	PayoutReceiptConflict,
	type ConfiguredReviewReason,
} from "@/core/payouts/result";
import { readPayoutMetadataObject } from "@/core/payouts/send-state";
import { checkProviderState } from "@/core/providers/configured";
import { sealSecret } from "@/core/security/secret-box";
import type { PayoutRecord, InternalAdapter } from "@/core/types/context";

import { payoutCheckJobId, schedulePayoutCheckJob } from "../queues/jobs";
import {
	MAX_CHECK_STEPS,
	eventHashOf,
	invokeOnceWithSignal,
	rescheduleActiveOrEnqueue,
	type NeutralJobDependencies,
} from "./neutral-payment-jobs";

async function updateSend(
	deps: NeutralJobDependencies,
	payout: PayoutRecord,
	sealed: string,
	expected: ProviderRequestStatus,
	changes: Parameters<InternalAdapter["updatePayout"]>[1],
) {
	const { internalAdapter } = deps;
	return runWithTransaction(
		deps.adapter,
		async () => {
			if (expected === ProviderRequestStatus.NOT_SENT) {
				await internalAdapter.lockCustomer(payout.customer_id);
				const customer = await internalAdapter.findCustomerById(
					payout.customer_id,
				);
				if (customer?.test_clock_id !== null)
					throw new Error("A configured payout requires a real-time customer.");
			}
			const current = await internalAdapter.lockPayout(payout.id);
			if (
				!current ||
				current.status !== PayoutStatus.PROCESSING ||
				!samePayout(current, payout) ||
				current.test_clock_id !== null
			)
				return false;
			const state = await internalAdapter.findPayoutSendState(payout.id);
			if (
				!state ||
				state.configured !== sealed ||
				state.send_status !== expected ||
				(expected === ProviderRequestStatus.NOT_SENT &&
					!isPayoutUnsent(deps.context, current, state))
			)
				return false;
			await internalAdapter.updatePayout(
				payout.id,
				changes.provider_metadata
					? {
							...changes,
							provider_metadata: {
								...readPayoutMetadataObject(current.provider_metadata),
								...readPayoutMetadataObject(changes.provider_metadata),
							},
						}
					: changes,
			);
			return true;
		},
		{ requireTransaction: true },
	);
}

export async function sendConfiguredPayout(
	deps: NeutralJobDependencies,
	payout: PayoutRecord,
	sealed: string,
	sendStatus: ProviderRequestStatus,
) {
	const { context, queues, signal } = deps;
	if (
		payout.status !== PayoutStatus.PROCESSING ||
		sendStatus !== ProviderRequestStatus.NOT_SENT
	)
		return { status: "skipped" as const };
	const { attempt, port, state } = await resolveConfiguredPayout(
		context,
		payout,
		sealed,
	);
	const claim = { ...state, claimed: true } as const;
	const claimedBinding = sealSecret(
		JSON.stringify(claim),
		context.secret,
		"field-encryption",
	);
	const claimed = await updateSend(
		deps,
		payout,
		sealed,
		ProviderRequestStatus.NOT_SENT,
		{
			send_status: transitionProviderRequest(ProviderRequestStatus.NOT_SENT, {
				type: "SEND",
			}),
			sent_at: realClock.now(),
			provider_metadata: { configured_payout: claimedBinding },
		},
	);
	if (!claimed) return { status: "skipped" as const };
	const call = await invokeOnceWithSignal(
		deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["payout.start"],
		(s) => port.send(attempt, s),
		signal,
	);
	const result = call.ok ? call.value : { kind: "outcome_unknown" as const };
	const sent = ProviderRequestStatus.SENT;
	if (result.kind === "not_sent") {
		await updateSend(deps, payout, claimedBinding, sent, {
			provider_metadata: { configured_payout: sealed },
			send_status: transitionProviderRequest(sent, { type: "RELEASE" }),
			sent_at: null,
		});
		return { status: result.kind };
	}
	if (result.kind === "refused") {
		const hash = eventHashOf(
			JSON.stringify([attempt.binding.fingerprint, result.error.code]),
		);
		await settleConfiguredPayout(
			context,
			payout,
			claimedBinding,
			attempt.binding.account,
			{ kind: "failed", error: result.error },
			{ eventId: "refusal-" + hash, payloadHash: hash, evidence: null },
		);
		return { status: result.kind };
	}
	const started =
		result.kind === "started" && result.providerReference.length <= 100;
	const changes: Parameters<InternalAdapter["updatePayout"]>[1] = {
		send_status: transitionProviderRequest(sent, {
			type: started ? "ANSWER" : "OUTCOME_UNKNOWN",
		}),
	};
	if (started) {
		changes.conversation_id = result.providerReference;
		if (result.evidence)
			changes.provider_metadata = {
				configured_payout: sealSecret(
					JSON.stringify({ ...claim, evidence: result.evidence }),
					context.secret,
					"field-encryption",
				),
			};
	}
	const saved = await updateSend(deps, payout, claimedBinding, sent, changes);
	if (saved && queues)
		await schedulePayoutCheckJob(
			queues,
			{ payout_id: payout.id, attempt: 0 },
			UNAVAILABLE_CHECK_RETRY_MS,
		);
	return {
		status: started ? ("started" as const) : ("outcome_unknown" as const),
		payoutId: payout.id,
		reference: attempt.reference,
	};
}

export async function checkConfiguredPayout(
	deps: NeutralJobDependencies,
	payout: PayoutRecord,
	sealed: string,
	sendStatus: ProviderRequestStatus,
	step: number,
) {
	const { context, signal } = deps;
	if (
		payout.status !== PayoutStatus.PROCESSING ||
		sendStatus === ProviderRequestStatus.NOT_SENT ||
		sendStatus === ProviderRequestStatus.EXHAUSTED
	)
		return { status: "skipped" as const };
	const { attempt, port, state } = await resolveConfiguredPayout(
		context,
		payout,
		sealed,
		"query",
	);
	const review = async (reason: ConfiguredReviewReason) => {
		const hash = eventHashOf(
			JSON.stringify([attempt.binding.fingerprint, reason]),
		);
		await settleConfiguredPayout(
			context,
			payout,
			sealed,
			attempt.binding.account,
			{ kind: "review", reason },
			{ eventId: "review-" + hash, payloadHash: hash, evidence: null },
		);
		return { status: "review" as const, payoutId: payout.id };
	};
	const events = await operationEvidence(
		context,
		attempt,
		payout.conversation_id,
	);
	const call = await invokeOnceWithSignal(
		PROVIDER_CALL_SETTINGS.timeoutMs["payout.query"],
		(s) =>
			port.query(
				{
					...attempt,
					providerReference: payout.conversation_id,
					evidence: [
						...(state.evidence ? [state.evidence] : []),
						...events.evidence,
					],
				},
				s,
			),
		signal,
	);
	await checkProviderState(context);
	const proof = call.ok ? call.value : null;
	if (proof?.status === "review")
		return review(
			proof.reason === "payment_mismatch"
				? "payment_mismatch"
				: "invalid_provider_response",
		);
	if (proof?.status === "failed" || proof?.status === "succeeded") {
		if (
			proof.status === "succeeded" &&
			(proof.transactionId.length > 255 || proof.providerReference.length > 100)
		)
			return review("invalid_provider_response");
		const outcome =
			proof.status === "failed"
				? { kind: "failed" as const, error: proof.error }
				: {
						kind: "succeeded" as const,
						receipt: proof.transactionId,
						providerReference: proof.providerReference,
						money: proof.money,
						occurredAt: proof.occurredAt,
					};
		const hash = eventHashOf(
			JSON.stringify([
				attempt.binding.fingerprint,
				outcome.kind,
				outcome.kind === "succeeded" ? outcome.receipt : outcome.error.code,
			]),
		);
		const id =
			outcome.kind === "succeeded"
				? "receipt-" + eventHashOf(outcome.receipt)
				: "failure-" + hash;
		try {
			await settleConfiguredPayout(
				context,
				payout,
				sealed,
				attempt.binding.account,
				outcome,
				{ eventId: id, payloadHash: hash, evidence: events },
			);
		} catch (error) {
			if (error instanceof PayoutReceiptConflict)
				return review("payout_receipt_conflict");
			throw error;
		}
		const stored = await deps.internalAdapter.findPayoutById(payout.id);
		if (
			stored?.status !==
			(proof.status === "succeeded"
				? PayoutStatus.SUCCEEDED
				: PayoutStatus.FAILED)
		)
			return { status: "review" as const };
		return { status: proof.status, payoutId: payout.id };
	}
	if (step + 1 >= MAX_CHECK_STEPS) return review("payout_checks_exhausted");
	const data = { payout_id: payout.id, attempt: step + 1 };
	await rescheduleActiveOrEnqueue(
		deps,
		payoutCheckJobId(payout.id),
		{ type: "payout_check", data },
		UNAVAILABLE_CHECK_RETRY_MS,
		async (queues, delay) => {
			await schedulePayoutCheckJob(queues, data, delay);
		},
	);
	return { status: proof?.status ?? "unavailable", payoutId: payout.id };
}
