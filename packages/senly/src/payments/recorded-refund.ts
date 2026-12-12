import { ApiError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import {
	ProviderRequestStatus,
	transitionRefundTransfer,
} from "@senly/machines";
import type { RefundTransferEvent } from "@senly/machines";
import { transitionRefund } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	RefundStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { revokeBenefitsForRefundedPayment } from "@/core/benefits/grant-service";
import { now } from "@/core/context/clock";
import { validateOperatorActor } from "@/core/payments/operator-actor";
import { maskPayer } from "@/core/payments/payer-identifier";
import { heldRefundBalance } from "@/core/payments/refund-balance";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import type {
	BenefitGrantResponse,
	EventResponse,
	RefundCreateRequest,
	RefundResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const refundModeOf = (
	registry: PaymentContext["paymentRegistry"],
	provider: string,
	testClockId: string | null,
): "provider" | "recorded" | "none" =>
	registry.has(provider, testClockId)
		? registry.adapter(provider, testClockId).describe().refunds
		: "provider";

export const maskRefundAddress = (address: string): string =>
	maskPayer({ type: "address", value: address });

export interface RecordedRefundRequest {
	actor: string;
	destination: string;
	destinationOverride: boolean;
}

const missingField = (param: "destination" | "reason") =>
	new ApiError(
		`A refund of a chain payment needs ${param}`,
		"VALIDATION_ERROR",
		400,
		{ param, location: "body" },
	);

export const recordedRefundRequest = (
	body: Pick<
		RefundCreateRequest,
		"actor" | "destination" | "destination_override" | "reason"
	>,
): RecordedRefundRequest => {
	const actor = validateOperatorActor(body.actor ?? "");
	if (body.reason === undefined) throw missingField("reason");
	if (body.destination === undefined) throw missingField("destination");
	return {
		actor,
		destination: body.destination,
		destinationOverride: body.destination_override === true,
	};
};

const refundNotFound = (refundId: string) =>
	new ApiError(`Refund ${refundId} not found`, "REFUND_NOT_FOUND", 404);

export const approveRefundTransfer = async (
	context: PaymentContext,
	refundId: string,
): Promise<RefundResponse> => {
	const { internalAdapter } = context;
	const locked = await internalAdapter.lockRefund(refundId);
	if (!locked) throw refundNotFound(refundId);
	if (
		locked.status !== RefundStatus.PENDING ||
		locked.transfer_status !== "awaiting_approval"
	) {
		throw new ApiError(
			`Refund ${locked.id} is ${locked.status} with transfer_status ${locked.transfer_status ?? "none"} and is not waiting for approval`,
			"REFUND_NOT_AWAITING_APPROVAL",
			409,
			{ status: locked.status, transfer_status: locked.transfer_status },
		);
	}
	const transferStatus = transitionRefundTransfer(locked.transfer_status, {
		type: "APPROVE",
	});
	const approved = await internalAdapter.updateRefundStatusIfCurrent(
		locked.id,
		[RefundStatus.PENDING],
		{ status: RefundStatus.PENDING, transfer_status: transferStatus },
	);
	if (!approved) throw refundNotFound(refundId);
	return approved;
};

export type RefundTransferOutcome =
	| { kind: "verified"; sentFrom: string | null }
	| { kind: "rejected" | "missing"; error: PaymentError };

const transferEventOf = (
	outcome: RefundTransferOutcome,
): RefundTransferEvent => {
	switch (outcome.kind) {
		case "verified":
			return { type: "VERIFY" };
		case "rejected":
			return { type: "REJECT" };
		case "missing":
			return { type: "MISS" };
	}
};

interface SettledRefundTransfer {
	refund: RefundResponse;
	revokedGrants: BenefitGrantResponse[];
}

const settleRefundTransfer = async (
	context: PaymentContext,
	refund: RefundResponse,
	outcome: RefundTransferOutcome,
): Promise<SettledRefundTransfer | null> => {
	const { internalAdapter, adapter } = context;
	const transferStatus = transitionRefundTransfer(
		refund.transfer_status ?? "awaiting_transfer",
		transferEventOf(outcome),
	);
	if (outcome.kind === "verified") {
		transitionRefund(refund.status, {
			type: "REFUND_SUCCEEDED",
		});
		const succeeded = await internalAdapter.updateRefundStatusIfCurrent(
			refund.id,
			[RefundStatus.PROCESSING],
			{
				status: RefundStatus.SUCCEEDED,
				transfer_status: transferStatus,
				send_status: ProviderRequestStatus.ANSWERED,
				sent_from:
					outcome.sentFrom === null
						? null
						: maskRefundAddress(outcome.sentFrom),
				succeeded_at: now(),
				failed_at: null,
			},
		);
		if (!succeeded) return null;
		await postSettledRefund(
			adapter,
			internalAdapter,
			succeeded,
			await heldRefundBalance(adapter, succeeded),
			context.paymentRegistry,
		);
		const revokedGrants = await revokeBenefitsForRefundedPayment(context, {
			paymentIntentId: succeeded.payment_intent_id,
		});
		return { refund: succeeded, revokedGrants };
	}
	transitionRefund(refund.status, { type: "REFUND_FAILED" });
	const failed = await internalAdapter.updateRefundStatusIfCurrent(
		refund.id,
		[RefundStatus.PROCESSING],
		{
			status: RefundStatus.FAILED,
			transfer_status: transferStatus,
			failed_at: now(),
			last_error: outcome.error,
		},
	);
	return failed === null ? null : { refund: failed, revokedGrants: [] };
};

export interface RecordedRefundTransferResult {
	refund: RefundResponse;
	event: EventResponse | null;
	revokedGrants: BenefitGrantResponse[];
}

export const recordRefundTransferOutcome = async (
	context: PaymentContext,
	input: {
		refundId: string;
		reference: string;
		outcome: RefundTransferOutcome;
	},
	writer: { apiVersion: string; requestId?: string },
): Promise<RecordedRefundTransferResult> => {
	const { internalAdapter, adapter } = context;
	const { result, event } = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const existing = await internalAdapter.findRefundById(input.refundId);
			if (!existing) throw refundNotFound(input.refundId);
			await internalAdapter.lockPaymentIntent(existing.payment_intent_id);
			const locked = await internalAdapter.lockRefund(input.refundId);
			if (!locked) throw refundNotFound(input.refundId);
			if (locked.provider_receipt !== input.reference) {
				throw new ApiError(
					`Transfer ${input.reference} is no longer attached to refund ${locked.id}`,
					"REFUND_ALREADY_PROCESSING",
					409,
				);
			}
			const settled = await settleRefundTransfer(
				context,
				locked,
				input.outcome,
			);
			if (!settled) {
				throw new ApiError(
					`Refund ${locked.id} can no longer be settled`,
					"REFUND_ALREADY_PROCESSING",
					409,
				);
			}
			await context.internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "refund",
				object_id: settled.refund.id,
				changes: {
					before: {
						status: locked.status,
						transfer_status: locked.transfer_status,
					},
					after: {
						status: settled.refund.status,
						transfer_status: settled.refund.transfer_status,
						last_error: settled.refund.last_error,
					},
				},
				api_version: writer.apiVersion,
			});
			return settled;
		},
		event: ({ refund }) => {
			const fields = {
				object_type: "refund",
				object_id: refund.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId,
			};
			return input.outcome.kind === "verified"
				? {
						type: EventsEnum.REFUND_SUCCEEDED,
						data: { refund },
						...fields,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_SUCCEEDED,
							refund.id,
						),
					}
				: {
						type: EventsEnum.REFUND_FAILED,
						data: { refund, error: input.outcome.error },
						...fields,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_FAILED,
							`${refund.id}:${refund.provider_receipt ?? "transfer"}`,
						),
					};
		},
	});
	return { refund: result.refund, event, revokedGrants: result.revokedGrants };
};
