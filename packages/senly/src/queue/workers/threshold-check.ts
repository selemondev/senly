import { AuditAction, EventsEnum, SubscriptionStatus } from "@senly/shared";
import type { Job } from "bullmq";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithClock } from "@/core/context/clock";
import { enqueueInvoiceFinalize } from "@/core/queue/queues/jobs";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

import { runWorkerResourceTransitionEffects } from "./worker";

export const handleSubscriptionThresholdCheck = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
): Promise<void> => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "threshold_check" }
	>;
	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	const clock = await resolveRowClock(
		internalAdapter,
		subscription.test_clock_id,
	);
	await runWithClock(clock, async () => {
		const created = await atomicStateChange(adapter, internalAdapter, {
			execute: () =>
				internalAdapter.createThresholdInvoice(data.subscription_id),
			event: (invoice) =>
				invoice
					? {
							type: EventsEnum.INVOICE_CREATED,
							data: { invoice },
							object_type: "invoice",
							object_id: invoice.id,
							api_version: apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_CREATED,
								invoice.id,
							),
						}
					: null,
		});
		const invoice = created.result;
		if (invoice) {
			await runWorkerResourceTransitionEffects({
				context,
				internalAdapter,
				change: { result: invoice, event: created.event },
				scope: "invoice.created.threshold",
				runtimeType: "invoice.created",
				domain: "invoice",
				action: "created",
				objectType: "invoice",
				objectId: invoice.id,
				auditAction: AuditAction.CREATE,
			});
		}
		const current = await internalAdapter.findSubscriptionById(
			data.subscription_id,
		);
		if (!current || current.status === SubscriptionStatus.UNPAID) return;
		for (const invoiceId of await internalAdapter.findDraftThresholdInvoiceIds(
			data.subscription_id,
		)) {
			await enqueueInvoiceFinalize(queues, { invoice_id: invoiceId });
		}
	});
};
