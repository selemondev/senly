import { sendClockPayout } from "@/core/payouts/clock";
import type {
	PayoutCheckJobData,
	PayoutSendJobData,
} from "@/core/types/queues.interface";

import {
	sendConfiguredPayout,
	checkConfiguredPayout,
} from "./configured-payouts";
import { type NeutralJobDependencies } from "./neutral-payment-jobs";

export const handlePayoutSend = async (
	data: PayoutSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { internalAdapter } = deps;
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	const sendState = await internalAdapter.findPayoutSendState(data.payout_id);
	if (!payout || !sendState) return { status: "missing" as const };
	if (payout.test_clock_id !== null)
		return sendClockPayout(deps.context, payout);
	if (sendState.configured)
		return sendConfiguredPayout(
			deps,
			payout,
			sendState.configured,
			sendState.send_status,
		);
	return { status: "unsupported" as const };
};
export const handlePayoutCheck = async (
	data: PayoutCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { internalAdapter } = deps;
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	const sendState = await internalAdapter.findPayoutSendState(data.payout_id);
	if (!payout || !sendState) return { status: "missing" as const };
	if (payout.test_clock_id !== null) return { status: "skipped" as const };
	if (sendState.configured)
		return checkConfiguredPayout(
			deps,
			payout,
			sendState.configured,
			sendState.send_status,
			data.attempt ?? 0,
		);
	return { status: "unsupported" as const };
};
