import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import type { PaymentContext } from "@/core/types/context";
import type { RefundReversalStatusCheckJobData } from "@/core/types/queues.interface";

import { isReversalFailureUnconfirmed } from "./refund-reversal-claim";

export const handleRefundReversalStatusCheck = async (
	data: RefundReversalStatusCheckJobData,
	context: Pick<PaymentContext, "internalAdapter" | "options">,
	darajaClientFor: (testClockId: string | null) => DarajaClient,
) => {
	const refund = await context.internalAdapter.findRefundById(data.refund_id);
	if (!refund?.provider_reference || !isReversalFailureUnconfirmed(refund)) {
		return;
	}
	await issueTransactionStatusQuery(
		darajaClientFor(refund.test_clock_id),
		context.options.redis,
		{ original_conversation_id: refund.provider_reference },
	);
};
