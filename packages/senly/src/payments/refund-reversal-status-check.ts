import type { DarajaDirectClient } from "@/core/providers/daraja";
import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { PaymentContext } from "@/core/types/context";
import type { RefundReversalStatusCheckJobData } from "@/core/types/queues.interface";

import { isReversalFailureUnconfirmed } from "./refund-reversal-claim";

export const handleRefundReversalStatusCheck = async (
	data: RefundReversalStatusCheckJobData,
	context: Pick<PaymentContext, "internalAdapter" | "options">,
	darajaClientFor: (
		testClockId: string | null,
	) => DarajaDirectClient | Promise<DarajaDirectClient>,
) => {
	const refund = await context.internalAdapter.findRefundById(data.refund_id);
	if (!refund?.provider_reference || !isReversalFailureUnconfirmed(refund)) {
		return;
	}
	await issueTransactionStatusQuery(
		await darajaClientFor(refund.test_clock_id),
		context.options.redis,
		{ original_conversation_id: refund.provider_reference },
		{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
	);
};
