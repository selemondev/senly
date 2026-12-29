import { createHash } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { PayoutStatus, money } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now, runWithClock } from "@/core/context/clock";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext, PayoutRecord } from "@/core/types/context";

import { resolveClockPayout, samePayout } from "./provider";
import { settleConfiguredPayout } from "./result";
import {
	isPayoutReconciliationPending,
	readPayoutMetadataObject,
} from "./send-state";

export async function sendClockPayout(
	ctx: PaymentContext,
	payout: PayoutRecord,
) {
	const store = ctx.internalAdapter;
	const clock = await resolveRowClock(store, payout.test_clock_id);
	if (!clock.testClockId || clock.testClockId !== payout.test_clock_id)
		throw Error("Invalid payout clock.");
	return runWithClock(clock, async () => {
		const claim = await runWithTransaction(
			ctx.adapter,
			async () => {
				await store.lockCustomer(payout.customer_id);
				const current = await store.lockPayout(payout.id);
				const state = await store.findPayoutSendState(payout.id);
				if (
					!current ||
					current.status !== PayoutStatus.PROCESSING ||
					!samePayout(current, payout) ||
					!state?.configured ||
					isPayoutReconciliationPending(current)
				)
					return;
				const plan = await resolveClockPayout(ctx, current, state.configured);
				const reference = current.originator_conversation_id;
				const conversation = "sim_payout_" + reference;
				const previous = await store.findSimulatedResult(plan.clock, reference);
				if (previous) {
					if (
						current.conversation_id !== conversation ||
						state.send_status !== ProviderRequestStatus.ANSWERED
					)
						throw Error("Invalid simulated payout acknowledgement.");
					return {
						sent: current,
						plan,
						sealed: state.configured,
						outcome: previous,
					};
				}
				if (
					state.send_status !== ProviderRequestStatus.NOT_SENT ||
					state.sent_at !== null ||
					current.conversation_id !== null
				)
					return;
				const outcome =
					(await store.takeTestClockOutcome(
						plan.clock,
						"payout",
						plan.network,
					)) ?? plan.outcome(current.phone_number);
				const at = now();
				await store.recordSimulatedResult(plan.clock, reference, outcome, at);
				const sent = await store.updatePayout(current.id, {
					conversation_id: conversation,
					receiver_party_public_name:
						outcome === "success"
							? current.phone_number + " - Test Customer"
							: null,
					send_status: ProviderRequestStatus.ANSWERED,
					sent_at: at,
				});
				return { sent, plan, sealed: state.configured, outcome };
			},
			{ requireTransaction: true },
		);
		if (!claim) return { status: "skipped" as const };
		const { sent, plan, sealed, outcome } = claim;
		if (outcome === "no_response") return { status: "started" as const };
		const reference = sent.originator_conversation_id;
		const hash = createHash("sha256")
			.update(JSON.stringify([plan.clock, reference, outcome]))
			.digest("hex");
		const error =
			outcome !== "success" && plan.errorFor("payout", plan.failures[outcome]);
		if (outcome !== "success" && !error)
			throw Error("Unknown simulated payout failure.");
		await settleConfiguredPayout(
			ctx,
			sent,
			sealed,
			"simulation:" + plan.provider,
			error
				? { type: "failed", error }
				: {
						type: "succeeded",
						receipt: "sim_receipt_" + reference,
						providerReference: sent.conversation_id!,
						money: money(sent.amount, sent.currency),
						occurredAt: now(),
					},
			{ eventId: "sim_payout_" + hash, payloadHash: hash, evidence: null },
		);
		return { status: error ? ("failed" as const) : ("succeeded" as const) };
	});
}

export async function checkClockPayout(
	ctx: PaymentContext,
	clock: string,
	payoutId: string,
	at: Date,
) {
	const store = ctx.internalAdapter;
	await runWithTransaction(
		ctx.adapter,
		async () => {
			const row = await store.lockPayout(payoutId);
			if (
				!row ||
				row.test_clock_id !== clock ||
				row.status !== PayoutStatus.PROCESSING ||
				isPayoutReconciliationPending(row)
			)
				return;
			const state = await store.findPayoutSendState(payoutId);
			if (
				!state?.configured ||
				state.send_status !== ProviderRequestStatus.ANSWERED ||
				(await store.findSimulatedResult(clock, state.reference)) !==
					"no_response"
			)
				return;
			await resolveClockPayout(ctx, row, state.configured);
			await store.updatePayout(payoutId, {
				provider_metadata: {
					...readPayoutMetadataObject(row.provider_metadata),
					configured_payout: state.configured,
					reconciliation: {
						pending: true,
						reason: "payout_result_not_received",
						status_query_initiated: true,
						last_reconcile_attempt_at_ms: at.getTime(),
					},
				},
			});
		},
		{ requireTransaction: true },
	);
}
