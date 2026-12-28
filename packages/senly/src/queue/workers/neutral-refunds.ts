import { EventsEnum } from "@senly/shared";

import { failUnsentRefund } from "@/core/payments/refund-reversal-claim";
import {
	checkRecordedRefundTransfer,
	recordedRefundRecheckMs,
} from "@/core/payments/refund-transfer-check";
import type { RefundResponse } from "@/core/schemas";
import type {
	InternalQueues,
	RefundCheckJobData,
	RefundSendJobData,
} from "@/core/types/queues.interface";

import { unrecoverableError } from "../bullmq";
import {
	enqueueRefundCheckJob,
	refundCheckJobId,
	scheduleRefundCheckJob,
} from "../queues/jobs";
import {
	sendConfiguredRefund,
	checkConfiguredRefund,
} from "./configured-refunds";
import {
	type NeutralJobDependencies,
	rescheduleActiveOrEnqueue,
	runWithOptionalRowClock,
} from "./neutral-payment-jobs";
import { emitRefundLifecycle } from "./refunds";

const handleRecordedRefundCheck = (
	data: RefundCheckJobData,
	refund: RefundResponse,
	deps: NeutralJobDependencies,
) =>
	runWithOptionalRowClock(
		deps.internalAdapter,
		refund.test_clock_id,
		async () => {
			const checked = await checkRecordedRefundTransfer(
				deps.context,
				{
					refundId: refund.id,
					apiVersion: deps.apiVersion,
					requestId: `refund-check:${refund.id}`,
				},
				deps.signal,
			);
			if (checked.status !== "waiting") {
				return {
					status: checked.status,
					refundId: refund.id,
					refundStatus: checked.refund?.status ?? null,
				};
			}
			const attempt = (data.attempt ?? 0) + 1;
			const nextDelayMs = recordedRefundRecheckMs(
				deps.context,
				checked.refund,
				checked.reason,
				attempt,
			);
			const nextData: RefundCheckJobData = {
				refund_id: refund.id,
				attempt,
				network: checked.refund.network ?? undefined,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				refundCheckJobId(refund.id),
				{ type: "refund_check", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleRefundCheckJob(queues, nextData, delay);
				},
			);
			return {
				status: checked.reason,
				refundId: refund.id,
				refundStatus: checked.refund.status,
				nextDelayMs,
			};
		},
	);

const LIVE_JOB_STATES: ReadonlySet<string> = new Set([
	"waiting",
	"delayed",
	"active",
	"prioritized",
	"waiting-children",
]);

export const requeueRecordedRefundChecks = async (
	deps: Pick<NeutralJobDependencies, "context" | "internalAdapter">,
	queues: InternalQueues,
	limit: number,
): Promise<number> => {
	const checking =
		await deps.internalAdapter.findCheckingRecordedRefunds(limit);
	let requeued = 0;
	for (const refund of checking) {
		const job = await queues.payment.getJob(refundCheckJobId(refund.id));
		if (job && LIVE_JOB_STATES.has(await job.getState())) continue;
		await enqueueRefundCheckJob(
			queues,
			{
				refund_id: refund.id,
				attempt: 0,
				network: refund.network ?? undefined,
			},
			{
				delay: recordedRefundRecheckMs(deps.context, refund, null, 0),
			},
		);
		requeued++;
	}
	return requeued;
};

export const handleRefundSend = async (
	data: RefundSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { internalAdapter } = deps;
	const refund = await internalAdapter.findRefundById(data.refund_id);
	const sendState = await internalAdapter.findRefundSendState(data.refund_id);
	if (!refund || !sendState) return { status: "missing" as const };
	if (refund.test_clock_id && !deps.context.options.testClocks) {
		return runWithOptionalRowClock(
			internalAdapter,
			refund.test_clock_id,
			async () => {
				const { result, event } = await failUnsentRefund(
					deps.context.paymentRegistry,
					deps.adapter,
					internalAdapter,
					refund.id,
					{
						reason: "test_clocks_disabled",
						apiVersion: deps.apiVersion,
						requestId: "refund-send:" + sendState.reference,
					},
				);
				if (!result) return { status: "skipped" as const };
				await emitRefundLifecycle(
					deps.context,
					internalAdapter,
					{ result: result.refund, event },
					{
						scope: EventsEnum.REFUND_FAILED,
						runtimeType: EventsEnum.REFUND_FAILED,
						action: "failed",
						objectId: refund.id,
						outcome: "failed",
						before: refund,
						error: {
							name: "TestClocksDisabledError",
							message: result.lastError.message,
							code: result.lastError.code,
							statusCode: 404,
						},
					},
				);
				throw unrecoverableError(result.lastError.message);
			},
		);
	}
	if (sendState.configured)
		return runWithOptionalRowClock(internalAdapter, refund.test_clock_id, () =>
			sendConfiguredRefund(deps, refund, sendState),
		);
	return { status: "unsupported" as const };
};
export const handleRefundCheck = async (
	data: RefundCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { internalAdapter } = deps;
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (refund !== null && refund.transfer_status !== null) {
		return handleRecordedRefundCheck(data, refund, deps);
	}
	const sendState = await internalAdapter.findRefundSendState(data.refund_id);
	if (!refund || !sendState) return { status: "missing" as const };
	if (sendState.configured)
		return checkConfiguredRefund(deps, refund, sendState, data.attempt ?? 0);
	return { status: "unsupported" as const };
};
