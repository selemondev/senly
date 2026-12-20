import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { currentClock, now } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { scheduleReceiptRecheckJob } from "@/core/queue/queues/jobs";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";

import { RECEIPT_RECHECK_AFTER_MS } from "./observe/thresholds";

export const restoreReceiptRechecks = async (
	adapter: DBAdapter,
	queues: InternalQueues,
	paymentIntentId: string,
	network: string,
) => {
	if (currentClock().testClockId !== null) return;
	const settled = await getAdapterOperations(adapter).findAll(
		"payment_receipts",
		[
			{ field: "payment_intent_id", value: stripPrefix(paymentIntentId) },
			{ field: "network", value: network },
			{ field: "status", value: "SETTLED" },
		],
	);
	for (const receipt of settled) {
		if (!receipt.settled_at) continue;
		await scheduleReceiptRecheckJob(
			queues,
			{ receipt_id: receipt.id, network: receipt.network },
			receipt.settled_at.getTime() + RECEIPT_RECHECK_AFTER_MS - now().getTime(),
		);
	}
};

export const runResolvedReceiptRechecks = async (
	context: PaymentContext,
	receiptId: string,
) => {
	const queues = context.internalQueues;
	if (!queues || currentClock().testClockId !== null) return;
	await runPostCommitEffects(
		{ context },
		{
			scope: "payment_receipt.resolve.rechecks",
			task: async () => {
				const receipt = await context.internalAdapter.findPaymentReceiptById(
					stripPrefix(receiptId),
				);
				if (receipt?.status !== "SETTLED" || !receipt.payment_intent_id) return;
				const owner = context.paymentRegistry
					.router()
					.byNetwork(receipt.network);
				if (owner?.network.flow !== "PAYER_TRANSFER") return;
				const intent = await context.internalAdapter.findPaymentIntentById(
					receipt.payment_intent_id,
				);
				if (!intent || intent.test_clock_id) return;
				await restoreReceiptRechecks(
					context.adapter,
					queues,
					intent.id,
					receipt.network,
				);
			},
		},
	);
};
