import { reconciliationId } from "../payments/inbound/configured";
import { NETWORK_CHECK_HEALTHY_EVERY_MS } from "../payments/observe/thresholds";
import type { ProviderRegistry } from "../payments/provider-registry";
import type { InternalQueues } from "../types/queues.interface";
import {
	enqueueNetworkCheckJob,
	enqueueWebhookReconciliation,
	networkCheckJobId,
	observeJobId,
	upsertNetworkCheckScheduler,
} from "./queues/jobs";

export const RETIRED_PAYMENT_SCHEDULERS = [
	"payment-status-poll",
	"pull-recovery-sweep",
] as const;

const recoveryPrefix = "reconcile-transfers-";

async function syncReconciliationJobs(
	queues: InternalQueues,
	paymentRegistry?: ProviderRegistry,
) {
	const active = new Set<string>();
	for (const source of paymentRegistry?.configured?.observations
		.reconciliationSources ?? []) {
		if (source.testClock !== null) continue;
		const id = reconciliationId(source);
		const key = recoveryPrefix + id;
		active.add(key);
		await queues.payment.upsertJobScheduler(
			key,
			{ every: source.intervalMs },
			{
				name: "reconcile-transfers",
				data: { type: "reconcile_transfers", source: id },
				opts: { removeOnComplete: true, removeOnFail: { count: 100 } },
			},
		);
	}
	for (const job of await queues.payment.getJobSchedulers()) {
		if (
			job.name === "reconcile-transfers" &&
			job.key.startsWith(recoveryPrefix) &&
			!active.has(job.key)
		)
			await queues.payment.removeJobScheduler(job.key);
	}
}

export const registerScheduledJobs = async (
	queues: InternalQueues,
	paymentRegistry?: ProviderRegistry,
): Promise<void> => {
	await queues.webhook.upsertJobScheduler(
		"webhook-reconcile-pending",
		{
			every: 60_000,
		},
		{
			name: "reconcile-pending-webhooks",
			data: { type: "reconcile_pending" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await enqueueWebhookReconciliation(queues).catch(() => null);

	await queues.subscription.upsertJobScheduler(
		"subscription-renewal-check",
		{
			every: 60_000,
		},
		{
			name: "check-renewals",
			data: { type: "renewal_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"subscription-trial-end-check",
		{
			every: 60_000,
		},
		{
			name: "check-trial-ends",
			data: { type: "trial_end_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"subscription-resume-check",
		{
			every: 60_000,
		},
		{
			name: "check-resumes",
			data: { type: "resume_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"subscription-incomplete-expiry-check",
		{
			every: 60_000,
		},
		{
			name: "check-incomplete-expiries",
			data: { type: "incomplete_expiry_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"subscription-reminder-check",
		{
			every: 15 * 60_000,
		},
		{
			name: "check-subscription-reminders",
			data: { type: "reminder_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"meter-credit-expiry-sweep",
		{
			every: 60_000,
		},
		{
			name: "expire-meter-credits",
			data: { type: "meter_credit_expiry_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"benefit-grant-expiry-sweep",
		{
			every: 60_000,
		},
		{
			name: "expire-benefit-grants",
			data: { type: "benefit_grant_expiry_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.invoice.upsertJobScheduler(
		"invoice-auto-finalize-check",
		{
			every: 5 * 60_000,
		},
		{
			name: "check-auto-finalize",
			data: { type: "auto_finalize_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.invoice.upsertJobScheduler(
		"invoice-dunning-sweep",
		{
			every: 15 * 60_000,
		},
		{
			name: "sweep-arrears-invoices",
			data: { type: "invoice_dunning_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"attempt-sweep",
		{
			every: 30_000,
		},
		{
			name: "sweep-live-attempts",
			data: { type: "attempt_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"x402-lapsed-sweep",
		{
			every: 300_000,
		},
		{
			name: "void-lapsed-x402-payments",
			data: { type: "x402_lapsed_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"refund-status-sweep",
		{
			every: 5 * 60_000,
		},
		{
			name: "sweep-stale-refunds",
			data: { type: "refund_status_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"payout-status-sweep",
		{
			every: 5 * 60_000,
		},
		{
			name: "sweep-stale-payouts",
			data: { type: "payout_status_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await syncReconciliationJobs(queues, paymentRegistry);
	if (paymentRegistry) {
		for (const providerId of paymentRegistry.ids()) {
			const adapter = paymentRegistry.adapter(providerId);
			for (const network of adapter.describe().networks) {
				const checkData = {
					provider: adapter.id,
					network: network.id,
					slug: network.slug,
				};
				await upsertNetworkCheckScheduler(
					queues,
					checkData,
					NETWORK_CHECK_HEALTHY_EVERY_MS,
				);
				await enqueueNetworkCheckJob(queues, checkData).catch(() => null);
			}
			for (const stream of adapter.observe?.streams() ?? []) {
				await queues.payment.upsertJobScheduler(
					observeJobId(adapter.id, stream.id),
					{
						every: stream.idleEveryMs,
					},
					{
						name: `observe-${adapter.id.toLowerCase()}-${stream.id}`,
						data: {
							type: "observe",
							data: {
								provider: adapter.id,
								stream: stream.id,
								network: stream.network,
							},
						},
						opts: {
							removeOnComplete: true,
							removeOnFail: { count: 100 },
						},
					},
				);
			}
		}
		for (const adapter of paymentRegistry.watchOnlyAdapters()) {
			for (const stream of adapter.observe?.streams() ?? []) {
				await queues.payment.upsertJobScheduler(
					observeJobId(adapter.id, stream.id),
					{
						every: stream.idleEveryMs,
					},
					{
						name: `observe-${adapter.id.toLowerCase()}-${stream.id}`,
						data: {
							type: "observe",
							data: {
								provider: adapter.id,
								stream: stream.id,
								network: stream.network,
							},
						},
						opts: {
							removeOnComplete: true,
							removeOnFail: { count: 100 },
						},
					},
				);
			}
		}
	}

	for (const retiredId of RETIRED_PAYMENT_SCHEDULERS) {
		await queues.payment.removeJobScheduler(retiredId).catch(() => null);
	}

	await queues.payment.upsertJobScheduler(
		"ledger-conservation-check",
		{
			every: 5 * 60_000,
		},
		{
			name: "check-ledger-conservation",
			data: { type: "ledger_conservation_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"revenue-recognition-sweep",
		{
			every: 15 * 60_000,
		},
		{
			name: "sweep-due-revenue-recognition",
			data: { type: "revenue_recognition_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"checkout-session-expiry-sweep",
		{
			every: 5 * 60_000,
		},
		{
			name: "expire-checkout-sessions",
			data: { type: "checkout_session_expiry_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"agent-order-approval-expiry-sweep",
		{
			every: 60_000,
		},
		{
			name: "expire-agent-order-approvals",
			data: { type: "agent_order_approval_expiry_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"idempotency-record-purge",
		{
			every: 15 * 60_000,
		},
		{
			name: "purge-expired-idempotency-records",
			data: { type: "idempotency_record_purge" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.payment.upsertJobScheduler(
		"retention-purge",
		{
			every: 60 * 60_000,
		},
		{
			name: "purge-retained-data",
			data: { type: "retention_purge" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"dunning-retry-check",
		{
			every: 15 * 60_000,
		},
		{
			name: "check-dunning-retries",
			data: { type: "dunning_check" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);

	await queues.subscription.upsertJobScheduler(
		"benefit-fulfillment-sweep",
		{
			every: 15 * 60_000,
		},
		{
			name: "sweep-pending-benefit-fulfillments",
			data: { type: "benefit_fulfillment_sweep" },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);
};

export const removeScheduledJobs = async (
	queues: InternalQueues,
	paymentRegistry?: ProviderRegistry,
): Promise<void> => {
	await queues.webhook.removeJobScheduler("webhook-reconcile-pending");
	await queues.subscription.removeJobScheduler("subscription-renewal-check");
	await queues.subscription.removeJobScheduler("subscription-trial-end-check");
	await queues.subscription.removeJobScheduler("subscription-resume-check");
	await queues.subscription.removeJobScheduler(
		"subscription-incomplete-expiry-check",
	);
	await queues.subscription.removeJobScheduler("subscription-reminder-check");
	await queues.subscription.removeJobScheduler("meter-credit-expiry-sweep");
	await queues.subscription.removeJobScheduler("dunning-retry-check");
	await queues.subscription.removeJobScheduler("benefit-fulfillment-sweep");
	await queues.subscription.removeJobScheduler("benefit-grant-expiry-sweep");
	await queues.invoice.removeJobScheduler("invoice-auto-finalize-check");
	await queues.invoice.removeJobScheduler("invoice-dunning-sweep");
	await queues.payment.removeJobScheduler("attempt-sweep");
	await queues.payment.removeJobScheduler("x402-lapsed-sweep");
	await queues.payment.removeJobScheduler("payment-status-poll");
	await queues.payment.removeJobScheduler("refund-status-sweep");
	await queues.payment.removeJobScheduler("payout-status-sweep");
	await queues.payment.removeJobScheduler("pull-recovery-sweep");
	await syncReconciliationJobs(queues);
	if (paymentRegistry) {
		for (const providerId of paymentRegistry.ids()) {
			const adapter = paymentRegistry.adapter(providerId);
			for (const network of adapter.describe().networks) {
				await queues.payment.removeJobScheduler(
					networkCheckJobId(adapter.id, network.slug),
				);
			}
			for (const stream of adapter.observe?.streams() ?? []) {
				await queues.payment.removeJobScheduler(
					observeJobId(adapter.id, stream.id),
				);
			}
		}
		for (const adapter of paymentRegistry.watchOnlyAdapters()) {
			for (const stream of adapter.observe?.streams() ?? []) {
				await queues.payment.removeJobScheduler(
					observeJobId(adapter.id, stream.id),
				);
			}
		}
	}
	await queues.payment.removeJobScheduler("ledger-conservation-check");
	await queues.payment.removeJobScheduler("revenue-recognition-sweep");
	await queues.payment.removeJobScheduler("checkout-session-expiry-sweep");
	await queues.payment.removeJobScheduler("agent-order-approval-expiry-sweep");
	await queues.payment.removeJobScheduler("idempotency-record-purge");
	await queues.payment.removeJobScheduler("retention-purge");
};
