import { ApiError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { EventsEnum, PayoutStatus } from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	isBreakerRefusal,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { now, realClock } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import {
	type PaymentErrorContext,
	paymentErrorForOwner,
	providerResultError,
} from "@/core/payments/provider-errors";
import {
	classifyProviderInitiationFailure,
	isFinalProviderRefusal,
	outcomeUnknownMetadata,
} from "@/core/providers/daraja/initiation-outcome";
import { issueB2CPayment } from "@/core/providers/daraja/issued-requests";
import type { B2CPaymentResponse } from "@/core/providers/daraja/types";
import { enqueuePayoutCheckJob } from "@/core/queue/queues/jobs";
import {
	callDarajaThroughBreaker,
	holdOnUnreadableSendState,
	type DarajaAdapterResolver,
	resolveRowDarajaAdapter,
} from "@/core/queue/workers/provider-calls";
import {
	runOnRowClock,
	runWorkerPostCommitEffects,
} from "@/core/queue/workers/shared";
import type { EventResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PayoutRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { PayoutInitiationJobData } from "@/core/types/queues.interface";

import { emitPayoutLifecycle } from "./lifecycle";
import { returnPayoutBalance } from "./payout-balance";
import {
	canTransitionPayoutSendState,
	changePayoutUnderLock,
	claimPayoutRequest,
	FAILABLE_PAYOUT_STATUSES,
	holdPayoutSendState,
	PAYOUT_REQUESTED_AT,
	type PayoutSendEvent,
	payoutSendState,
	readPayoutMetadataObject,
} from "./send-state";

const B2C_ORIGINATOR_ALREADY_USED = "500.002.1001";

const DEFAULT_REMARKS = "Payout";

type InitiationOutcome = "retry_unsent" | "unknown" | "rejected";

const providerCodeOf = (cause: ApiError): string | undefined => {
	const parsed = z.string().safeParse(cause.context?.provider_code);
	return parsed.success ? parsed.data : undefined;
};

const classifyPayoutInitiation = (cause: unknown): InitiationOutcome => {
	if (isBreakerRefusal(cause)) return "retry_unsent";
	if (
		cause instanceof ApiError &&
		cause.context?.provider_code === B2C_ORIGINATOR_ALREADY_USED
	) {
		return "unknown";
	}
	if (
		classifyProviderInitiationFailure(cause).kind ===
		"ambiguous_transport_failure"
	) {
		return "unknown";
	}
	if (!(cause instanceof ApiError)) return "retry_unsent";
	const providerCode = providerCodeOf(cause);
	return isFinalProviderRefusal(cause) || providerCode !== undefined
		? "rejected"
		: "retry_unsent";
};

const payoutErrorFromCause = (
	context: PaymentErrorContext,
	provider: PayoutRecord["provider"],
	cause: unknown,
	at: Date,
): PaymentError => {
	if (cause instanceof ApiError) {
		const providerCode = providerCodeOf(cause);
		if (providerCode !== undefined && cause.errorCode.startsWith("payout_")) {
			return providerResultError(
				context,
				{ provider },
				"payout",
				providerCode,
				at,
			);
		}
	}
	return paymentErrorFromCause(
		context,
		{ provider },
		cause,
		at,
		"payout_initiation_failed",
	);
};

export const markPayoutInitiationFailed = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
	payout: { id: string; customer_id: string },
	lastError: PaymentError,
	event: PayoutSendEvent,
) => {
	let balanceEvent: EventResponse | null = null;
	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			balanceEvent = null;
			await internalAdapter.lockCustomer(payout.customer_id);
			const current = await internalAdapter.lockPayout(payout.id);
			if (
				!current ||
				!canTransitionPayoutSendState(payoutSendState(current), event)
			) {
				return null;
			}
			const failed = await internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				FAILABLE_PAYOUT_STATUSES,
				{
					status: PayoutStatus.FAILED,
					send_status:
						event.type === "REJECT"
							? ProviderRequestStatus.ANSWERED
							: ProviderRequestStatus.EXHAUSTED,
					failed_at: now(),
					last_error: lastError,
					provider_metadata: {
						...readPayoutMetadataObject(current.provider_metadata),
						[PAYOUT_REQUESTED_AT]: undefined,
					},
				},
			);
			if (failed) {
				balanceEvent = await returnPayoutBalance(
					internalAdapter,
					adapter,
					failed,
					{ apiVersion, requestId: `payout:${payout.id}` },
				);
			}
			return failed;
		},
		event: (failed) =>
			failed
				? {
						type: EventsEnum.PAYOUT_FAILED,
						data: { payout: failed, error: lastError },
						object_type: "payout",
						object_id: payout.id,
						api_version: apiVersion,
						request_id: `payout:${payout.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYOUT_FAILED,
							payout.id,
						),
					}
				: null,
	});
	await runCustomerBalanceEffects(context, { event: balanceEvent });
	if (!change.result) return;
	await emitPayoutLifecycle(
		context,
		internalAdapter,
		{ result: change.result, event: change.event },
		{
			scope: "payout.failed",
			runtimeType: "payout.failed",
			action: "failed",
			objectId: payout.id,
			outcome: "failed",
			error: {
				name: "ProviderError",
				message: lastError.message,
				code: lastError.code,
				statusCode: 402,
			},
		},
	);
};

const sendPayout = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
	payout: PayoutRecord,
) => {
	if (
		payout.status !== PayoutStatus.PROCESSING ||
		payoutSendState(payout) !== "unsent"
	) {
		return;
	}
	const resolvedAdapter = await resolveRowDarajaAdapter(
		darajaAdapterFor,
		payout.test_clock_id,
	);
	const currencySupported = resolvedAdapter
		.describe()
		.networks.some((network) =>
			network.assets.some((asset) => asset.unit === payout.currency),
		);
	if (!currencySupported) {
		await markPayoutInitiationFailed(
			context,
			internalAdapter,
			adapter,
			apiVersion,
			payout,
			paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: payout.provider },
				"provider_rejected",
				now(),
			),
			{ type: "FAIL_UNSENT" },
		);
		return;
	}
	const { directClient } = resolvedAdapter;
	const claimed = await claimPayoutRequest(adapter, internalAdapter, payout.id);
	if (!claimed) return;

	const release = (lastError?: PaymentError) =>
		changePayoutUnderLock(
			adapter,
			internalAdapter,
			payout.id,
			{ type: "RELEASE" },
			(current) => {
				const update: Parameters<InternalAdapter["updatePayout"]>[1] = {
					provider_metadata: {
						...readPayoutMetadataObject(current.provider_metadata),
						[PAYOUT_REQUESTED_AT]: undefined,
					},
				};
				if (lastError) update.last_error = lastError;
				return update;
			},
		);

	let ack: B2CPaymentResponse;
	try {
		ack = await callDarajaThroughBreaker(
			breakers,
			payout.test_clock_id,
			"payout.start",
			(signal) =>
				issueB2CPayment(
					directClient,
					context.options.redis,
					{
						originator_conversation_id: payout.originator_conversation_id,
						phone_number: payout.phone_number,
						amount: payout.amount,
						command_id: "BusinessPayment",
						remarks: payout.description ?? DEFAULT_REMARKS,
					},
					{ signal },
				),
		);
	} catch (cause) {
		const outcome = classifyPayoutInitiation(cause);
		if (outcome === "unknown") {
			await changePayoutUnderLock(
				adapter,
				internalAdapter,
				payout.id,
				{ type: "OUTCOME_UNKNOWN" },
				(current) => ({
					last_error: paymentErrorForOwner(
						context.paymentRegistry,
						{ provider: payout.provider },
						"payout_outcome_unknown",
						realClock.now(),
					),
					provider_metadata: {
						...readPayoutMetadataObject(current.provider_metadata),
						...outcomeUnknownMetadata,
					},
				}),
			);
			const queues = context.internalQueues;
			if (queues) {
				await runWorkerPostCommitEffects(
					context,
					null,
					"payout.status_check",
					() => enqueuePayoutCheckJob(queues, { payout_id: payout.id }),
				);
			}
			return;
		}
		if (outcome === "rejected") {
			await markPayoutInitiationFailed(
				context,
				internalAdapter,
				adapter,
				apiVersion,
				payout,
				payoutErrorFromCause(context, payout.provider, cause, realClock.now()),
				{ type: "REJECT" },
			);
			return;
		}
		await release(
			isBreakerRefusal(cause)
				? undefined
				: payoutErrorFromCause(
						context,
						payout.provider,
						cause,
						realClock.now(),
					),
		);
		throw cause;
	}

	const acknowledged = await changePayoutUnderLock(
		adapter,
		internalAdapter,
		payout.id,
		{ type: "ACK" },
		(current) => ({
			conversation_id: ack.ConversationID,
			last_error: null,
			provider_metadata: {
				...readPayoutMetadataObject(current.provider_metadata),
				payout_ack: {
					response_code: ack.ResponseCode,
					response_description: ack.ResponseDescription,
				},
			},
		}),
	);
	if (!acknowledged) {
		const settled = await internalAdapter.findPayoutById(payout.id);
		if (
			settled &&
			!settled.conversation_id &&
			settled.status !== PayoutStatus.SUCCEEDED
		) {
			await internalAdapter.updatePayout(payout.id, {
				conversation_id: ack.ConversationID,
			});
		}
	}
};

export const handlePayoutInitiation = async (
	data: PayoutInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
) => {
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	if (!payout) {
		throw new Error(`Payout ${data.payout_id} not found`);
	}
	return holdOnUnreadableSendState(
		() =>
			runOnRowClock(internalAdapter, payout.test_clock_id, () =>
				sendPayout(
					context,
					internalAdapter,
					adapter,
					apiVersion,
					breakers,
					darajaAdapterFor,
					payout,
				),
			),
		() => holdPayoutSendState(context, internalAdapter, adapter, payout.id),
	);
};

export const markPayoutInitiationExhausted = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
	payoutId: string,
	cause: unknown,
) => {
	const marked = await changePayoutUnderLock(
		adapter,
		internalAdapter,
		payoutId,
		{ type: "OUTCOME_UNKNOWN" },
		(current) => ({
			last_error: paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: current.provider },
				"payout_outcome_unknown",
				realClock.now(),
			),
			provider_metadata: {
				...readPayoutMetadataObject(current.provider_metadata),
				...outcomeUnknownMetadata,
			},
		}),
	);
	if (marked) return;
	const payout = await internalAdapter.findPayoutById(payoutId);
	if (!payout) return;
	await markPayoutInitiationFailed(
		context,
		internalAdapter,
		adapter,
		apiVersion,
		payout,
		payoutErrorFromCause(context, payout.provider, cause, realClock.now()),
		{ type: "FAIL_UNSENT" },
	);
};
