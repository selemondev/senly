import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { runWithTransaction } from "@/core/context";
import { realClock, runWithClock } from "@/core/context/clock";
import type { CustomerBalanceApplication } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix, toUnix } from "@/core/db/utils";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { validateOperatorActor } from "@/core/payments/operator-actor";
import {
	asReceiptReviewSource,
	findHintingAttempts,
	registryPayerCanonicalizer,
} from "@/core/payments/receipt-review";
import { approveRefundTransfer } from "@/core/payments/recorded-refund";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import {
	resolvePaymentReceipt,
	resolveReceiptClockId,
} from "@/core/payments/resolve-payment-receipt";
import type {
	EventResponse,
	OperatorApprovalReason,
	OperatorApprovalRequest,
	OperatorApprovalResponse,
	OperatorApprovalResult,
	PaymentReceiptCandidateAttempt,
	PaymentReceiptResolutionAction,
	RefundScreeningResult,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	InternalAdapter,
	OperatorApprovalKind,
	OperatorApprovalRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { Metadata } from "@/core/utils/metadata";
import { getAuditIpAddress } from "@/core/utils/request-ip";

export const OPERATOR_SELF_APPROVAL_DELAY_MS = 24 * 60 * 60 * 1000;

export type PayerMatchesSender = "claimed" | "none";

export const payerMatchesSender = (
	claimedPayer: string | null | undefined,
): PayerMatchesSender =>
	(claimedPayer ?? "").trim() === "" ? "none" : "claimed";

export const attemptCarriesBuyerClaim = (attempt: {
	hint_reference: string | null;
	claimed_payer?: string | null | undefined;
}): boolean =>
	(attempt.hint_reference ?? "").trim() !== "" ||
	payerMatchesSender(attempt.claimed_payer) === "claimed";

export const resolutionCarriesBuyerClaim = async (
	internalAdapter: InternalAdapter,
	resolution: {
		action: PaymentReceiptResolutionAction;
		paymentAttemptId: string | undefined;
		hintingAttempts: readonly PaymentReceiptCandidateAttempt[];
	},
): Promise<boolean> => {
	if (resolution.action === "ignore") return false;
	if (resolution.hintingAttempts.length > 0) return true;
	if (resolution.paymentAttemptId === undefined) return false;
	const attempt = await internalAdapter.findPaymentAttempt(
		stripPrefix(resolution.paymentAttemptId),
	);
	return attempt !== null && attemptCarriesBuyerClaim(attempt);
};

export interface OperatorApprovalCheck {
	overrideScreening?: boolean;
	confirmCompetingHints?: boolean;
	transferPredatesAttempt?: boolean;
	buyerClaim?: boolean;
	destinationOverride?: boolean;
	screening?: RefundScreeningResult | null;
	assetAmount: bigint | null;
	highValueFrom: bigint | null;
}

export const assetHighValueFrom = (
	registry: PaymentContext["paymentRegistry"],
	network: string,
	assetId: string,
): bigint | null =>
	registry
		.router()
		.byNetwork(network)
		?.network.assets.find((asset) => asset.id === assetId)?.highValueFrom ??
	null;

export const reversalAssetAmount = async (
	internalAdapter: InternalAdapter,
	registry: PaymentContext["paymentRegistry"],
	intent: { id: string; amount: number },
	amount: number,
): Promise<Pick<OperatorApprovalCheck, "assetAmount" | "highValueFrom">> => {
	const paid = (
		await internalAdapter.listPaymentAttemptsForIntent(intent.id)
	).find(
		(attempt) =>
			attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE",
	);
	if (paid === undefined || intent.amount <= 0) {
		return { assetAmount: null, highValueFrom: null };
	}
	const priorHeld = await sumRefundAmountHeld(internalAdapter, intent.id);
	const cumulativeAmount = priorHeld + amount;
	return {
		assetAmount:
			(paid.asset_amount * BigInt(cumulativeAmount)) / BigInt(intent.amount),
		highValueFrom: assetHighValueFrom(registry, paid.network, paid.asset_id),
	};
};

export const operatorApprovalReasons = (
	check: OperatorApprovalCheck,
): OperatorApprovalReason[] => {
	const reasons: OperatorApprovalReason[] = [];
	if (check.overrideScreening === true) reasons.push("override_screening");
	if (check.confirmCompetingHints === true) {
		reasons.push("confirm_competing_hints");
	}
	if (check.transferPredatesAttempt === true) {
		reasons.push("transfer_predates_attempt");
	}
	if (check.buyerClaim === true) reasons.push("buyer_claim");
	if (check.destinationOverride === true) reasons.push("destination_override");
	if (
		check.assetAmount !== null &&
		check.highValueFrom !== null &&
		check.assetAmount >= check.highValueFrom
	) {
		reasons.push("high_value");
	}
	if (check.screening === "review") reasons.push("screening_review");
	if (check.screening === "unavailable") reasons.push("screening_unavailable");
	return reasons;
};

export const toOperatorApprovalResponse = (
	record: OperatorApprovalRecord,
): OperatorApprovalResponse => ({
	id: record.id,
	object: "operator_approval",
	...(record.action === "payment_intent.external_reversal"
		? { action: record.action, payload: record.payload }
		: record.action === "payment_receipt.resolve"
			? { action: record.action, payload: record.payload }
			: { action: record.action, payload: record.payload }),
	object_type: record.object_type,
	object_id: record.object_id,
	reasons: [...record.reasons],
	amount: record.amount,
	currency: record.currency,
	status: record.status,
	approval_kind: record.approval_kind,
	requested_by: record.requested_by,
	requested_at: Math.floor(record.requested_at.getTime() / 1000),
	self_approve_after: Math.floor(record.self_approve_after.getTime() / 1000),
	decided_by: record.decided_by,
	decided_at: toUnix(record.decided_at),
	result: record.result,
	created_at: Math.floor(record.created_at.getTime() / 1000),
	updated_at: Math.floor(record.updated_at.getTime() / 1000),
});

export interface OperatorWriter {
	apiVersion: string;
	requestId: string | null;
	ipAddress: string | undefined;
	userAgent: string | undefined;
	paymentRegistry: PaymentContext["paymentRegistry"];
}

type OperatorRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

export const operatorWriterOf = (
	ctx: OperatorRouteContext,
): OperatorWriter => ({
	apiVersion: ctx.context.version,
	requestId: ctx.context.requestId ?? null,
	ipAddress: getAuditIpAddress(ctx.request, ctx.context.options),
	userAgent: ctx.request?.headers.get("user-agent") ?? undefined,
	paymentRegistry: ctx.context.paymentRegistry,
});

const auditMetadata = (writer: OperatorWriter, fields: Metadata): Metadata => {
	const metadata: Metadata = { ...fields };
	if (writer.requestId !== null) metadata.request_id = writer.requestId;
	return metadata;
};

const recordApprovalEvent = (
	internalAdapter: InternalAdapter,
	writer: OperatorWriter,
	type:
		| EventsEnum.OPERATOR_APPROVAL_CREATED
		| EventsEnum.OPERATOR_APPROVAL_APPROVED
		| EventsEnum.OPERATOR_APPROVAL_CANCELED,
	approval: OperatorApprovalResponse,
) =>
	internalAdapter.createEvent({
		type,
		data: { operator_approval: approval },
		object_type: "operator_approval",
		object_id: approval.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(type, approval.id),
	});

export interface OperatorApprovalHold {
	request: OperatorApprovalRequest;
	reasons: readonly OperatorApprovalReason[];
	objectType: string;
	objectId: string;
	amount: number;
	currency: string;
	actor: string;
}

export const requestOperatorApproval = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	hold: OperatorApprovalHold,
	writer: OperatorWriter,
): Promise<{ approval: OperatorApprovalResponse; event: EventResponse }> => {
	const actor = validateOperatorActor(hold.actor);
	return runWithTransaction(
		adapter,
		async () => {
			const requestedAt = realClock.now();
			const created = await internalAdapter.createOperatorApproval({
				...hold.request,
				object_type: hold.objectType,
				object_id: hold.objectId,
				reasons: hold.reasons,
				amount: hold.amount,
				currency: hold.currency,
				requested_by: actor,
				requested_at: requestedAt,
				self_approve_after: new Date(
					requestedAt.getTime() + OPERATOR_SELF_APPROVAL_DELAY_MS,
				),
			});
			const approval = toOperatorApprovalResponse(created);
			const event = await recordApprovalEvent(
				internalAdapter,
				writer,
				EventsEnum.OPERATOR_APPROVAL_CREATED,
				approval,
			);
			await internalAdapter.createAuditLog({
				action: AuditAction.CREATE,
				actor_type: AuditActor.OPERATOR,
				actor_id: actor,
				object_type: "operator_approval",
				object_id: created.id,
				changes: { after: approval },
				api_version: writer.apiVersion,
				ip_address: writer.ipAddress,
				user_agent: writer.userAgent,
				metadata: auditMetadata(writer, {
					action: hold.request.action,
					target_object_type: hold.objectType,
					target_object_id: hold.objectId,
					reasons: [...hold.reasons],
				}),
			});
			return { approval, event };
		},
		{ requireTransaction: true },
	);
};

export const holdForOperatorApproval = async (
	ctx: OperatorRouteContext,
	hold: OperatorApprovalHold,
): Promise<OperatorApprovalResponse | null> => {
	if (hold.reasons.length === 0) return null;
	const pending = await requestOperatorApproval(
		ctx.context.internalAdapter,
		ctx.context.adapter,
		hold,
		operatorWriterOf(ctx),
	);
	await runPostCommitEffects(ctx, {
		event: pending.event,
		scope: `${hold.request.action}.approval_requested`,
	});
	return pending.approval;
};

interface ExecutedOperatorAction {
	result: OperatorApprovalResult;
	events: EventResponse[];
	applications: CustomerBalanceApplication[];
}

type OperatorExecutionContext = PaymentContext & { requestId?: string };

type ApprovalOf<Action extends OperatorApprovalRecord["action"]> = Extract<
	OperatorApprovalRecord,
	{ action: Action }
>;

const executeExternalReversal = async (
	context: OperatorExecutionContext,
	approval: ApprovalOf<"payment_intent.external_reversal">,
	approver: string,
	approvalKind: OperatorApprovalKind,
	writer: OperatorWriter,
): Promise<ExecutedOperatorAction> => {
	const { internalAdapter, adapter } = context;
	const intent = await internalAdapter.findPaymentIntentById(
		approval.object_id,
	);
	const { payload } = approval;
	const reversal = await runWithClock(
		await resolveRowClock(internalAdapter, intent?.test_clock_id ?? null),
		() =>
			recordExternalReversal(
				internalAdapter,
				adapter,
				{
					paymentIntentId: approval.object_id,
					providerReference: payload.provider_reference,
					amount: payload.amount,
					reversedAt:
						payload.reversed_at === undefined
							? undefined
							: new Date(payload.reversed_at * 1000),
					reason: payload.reason,
				},
				writer,
			),
	);
	if (reversal.created) {
		const fields: Metadata = {
			operator_approval_id: approval.id,
			approval_kind: approvalKind,
			requested_by: approval.requested_by,
		};
		if (payload.note !== undefined) fields.note = payload.note;
		await internalAdapter.createAuditLog({
			action: AuditAction.CREATE,
			actor_type: AuditActor.OPERATOR,
			actor_id: approver,
			object_type: "refund",
			object_id: reversal.refund.id,
			changes: { after: reversal.refund },
			api_version: writer.apiVersion,
			ip_address: writer.ipAddress,
			user_agent: writer.userAgent,
			metadata: auditMetadata(writer, fields),
		});
	}
	return {
		result: { object: "refund", id: reversal.refund.id },
		events: reversal.events,
		applications: [],
	};
};

const executeReceiptResolution = async (
	context: OperatorExecutionContext,
	approval: ApprovalOf<"payment_receipt.resolve">,
	writer: OperatorWriter,
): Promise<ExecutedOperatorAction> => {
	const { payload } = approval;
	const clockId = await resolveReceiptClockId(context.internalAdapter, {
		customerId: payload.customer,
		paymentAttemptId: payload.payment_attempt,
	});
	const resolved = await runWithClock(
		await resolveRowClock(context.internalAdapter, clockId),
		() =>
			resolvePaymentReceipt(
				context,
				{
					receiptId: approval.object_id,
					actor: approval.requested_by,
					action: payload.action,
					note: payload.note,
					paymentAttemptId: payload.payment_attempt,
					customerId: payload.customer,
					applyToInvoiceId: payload.apply_to_invoice,
					overrideScreening: payload.override_screening,
					confirmCompetingHints: payload.confirm_competing_hints,
					transferPredatesAttempt: payload.transfer_predates_attempt,
				},
				{ ipAddress: writer.ipAddress, userAgent: writer.userAgent },
			),
	);
	return {
		result: { object: "payment_receipt", id: resolved.receipt.id },
		events: resolved.events,
		applications: resolved.application === null ? [] : [resolved.application],
	};
};

const executeRefundTransfer = async (
	context: OperatorExecutionContext,
	approval: ApprovalOf<"refund.transfer">,
	approver: string,
	approvalKind: OperatorApprovalKind,
	writer: OperatorWriter,
): Promise<ExecutedOperatorAction> => {
	const refund = await approveRefundTransfer(context, approval.object_id);
	await context.internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		actor_type: AuditActor.OPERATOR,
		actor_id: approver,
		object_type: "refund",
		object_id: refund.id,
		changes: {
			before: { transfer_status: "awaiting_approval" },
			after: { transfer_status: refund.transfer_status },
		},
		api_version: writer.apiVersion,
		ip_address: writer.ipAddress,
		user_agent: writer.userAgent,
		metadata: auditMetadata(writer, {
			operator_approval_id: approval.id,
			approval_kind: approvalKind,
			requested_by: approval.requested_by,
		}),
	});
	return {
		result: { object: "refund", id: refund.id },
		events: [],
		applications: [],
	};
};

const executeOperatorAction = (
	context: OperatorExecutionContext,
	approval: OperatorApprovalRecord,
	approver: string,
	approvalKind: OperatorApprovalKind,
	writer: OperatorWriter,
): Promise<ExecutedOperatorAction> => {
	switch (approval.action) {
		case "payment_intent.external_reversal":
			return executeExternalReversal(
				context,
				approval,
				approver,
				approvalKind,
				writer,
			);
		case "payment_receipt.resolve":
			return executeReceiptResolution(context, approval, writer);
		case "refund.transfer":
			return executeRefundTransfer(
				context,
				approval,
				approver,
				approvalKind,
				writer,
			);
	}
};

const lockPendingApproval = async (
	internalAdapter: InternalAdapter,
	approvalId: string,
): Promise<OperatorApprovalRecord> => {
	const locked = await internalAdapter.lockOperatorApproval(approvalId);
	if (!locked) {
		throw new ApiError(
			`Operator approval ${approvalId} not found`,
			"OPERATOR_APPROVAL_NOT_FOUND",
			404,
		);
	}
	if (locked.status !== "pending") {
		throw new ApiError(
			`Operator approval ${locked.id} is already ${locked.status}`,
			"OPERATOR_APPROVAL_NOT_PENDING",
			409,
			{ status: locked.status },
		);
	}
	return locked;
};

const heldResolutionCarriesBuyerClaim = async (
	context: OperatorExecutionContext,
	approval: OperatorApprovalRecord,
): Promise<boolean> => {
	if (approval.reasons.includes("buyer_claim")) return true;
	if (
		approval.action !== "payment_receipt.resolve" ||
		approval.payload.action === "ignore"
	) {
		return false;
	}
	const receiptRow = await getAdapterOperations(context.adapter).findOne(
		"payment_receipts",
		[{ field: "id", value: stripPrefix(approval.object_id) }],
	);
	if (receiptRow === null) return false;
	return resolutionCarriesBuyerClaim(context.internalAdapter, {
		action: approval.payload.action,
		paymentAttemptId: approval.payload.payment_attempt,
		hintingAttempts: await findHintingAttempts(
			context.adapter,
			asReceiptReviewSource(receiptRow),
			registryPayerCanonicalizer(context.paymentRegistry),
		),
	});
};

const approvalKindFor = (
	approval: OperatorApprovalRecord,
	actor: string,
	decidedAt: Date,
	buyerClaim: boolean,
): OperatorApprovalKind => {
	if (actor !== approval.requested_by) return "second_actor";
	if (buyerClaim) {
		throw new ApiError(
			`The requesting actor '${actor}' cannot approve this request because a buyer claimed the transaction; another operator must approve it.`,
			"OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED",
			409,
		);
	}
	if (decidedAt.getTime() >= approval.self_approve_after.getTime()) {
		return "timed_self";
	}
	throw new ApiError(
		`The requesting actor '${actor}' can approve this request only after ${approval.self_approve_after.toISOString()}; another operator can approve it now.`,
		"OPERATOR_APPROVAL_SELF_TOO_EARLY",
		409,
		{
			self_approve_after: Math.floor(
				approval.self_approve_after.getTime() / 1000,
			),
		},
	);
};

const storeDecision = async (
	internalAdapter: InternalAdapter,
	approvalId: string,
	patch: Parameters<InternalAdapter["updateOperatorApproval"]>[1],
): Promise<OperatorApprovalResponse> => {
	const updated = await internalAdapter.updateOperatorApproval(
		approvalId,
		patch,
	);
	if (!updated) {
		throw new ApiError(
			`Operator approval ${approvalId} not found`,
			"OPERATOR_APPROVAL_NOT_FOUND",
			404,
		);
	}
	return toOperatorApprovalResponse(updated);
};

export const approveOperatorApproval = async (
	context: OperatorExecutionContext,
	input: { approvalId: string; actor: string },
	writer: OperatorWriter,
): Promise<{
	approval: OperatorApprovalResponse;
	events: EventResponse[];
	applications: CustomerBalanceApplication[];
}> => {
	const { internalAdapter, adapter } = context;
	const actor = validateOperatorActor(input.actor);
	return runWithTransaction(
		adapter,
		async () => {
			const locked = await lockPendingApproval(
				internalAdapter,
				input.approvalId,
			);
			const decidedAt = realClock.now();
			const approvalKind = approvalKindFor(
				locked,
				actor,
				decidedAt,
				actor === locked.requested_by &&
					(await heldResolutionCarriesBuyerClaim(context, locked)),
			);
			const executed = await executeOperatorAction(
				context,
				locked,
				actor,
				approvalKind,
				writer,
			);
			const approval = await storeDecision(internalAdapter, locked.id, {
				status: "approved",
				approval_kind: approvalKind,
				decided_by: actor,
				decided_at: decidedAt,
				result: executed.result,
			});
			const approvedEvent = await recordApprovalEvent(
				internalAdapter,
				writer,
				EventsEnum.OPERATOR_APPROVAL_APPROVED,
				approval,
			);
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.OPERATOR,
				actor_id: actor,
				object_type: "operator_approval",
				object_id: approval.id,
				changes: {
					before: { status: "pending" },
					after: {
						status: "approved",
						approval_kind: approvalKind,
						decided_by: actor,
					},
				},
				api_version: writer.apiVersion,
				ip_address: writer.ipAddress,
				user_agent: writer.userAgent,
				metadata: auditMetadata(writer, {
					requested_by: locked.requested_by,
					approval_kind: approvalKind,
				}),
			});
			return {
				approval,
				events: [...executed.events, approvedEvent],
				applications: executed.applications,
			};
		},
		{ requireTransaction: true },
	);
};

export const REFUND_CANCELED_DECIDER = "senly:refund_canceled";

export const withdrawRefundTransferApprovals = async (
	internalAdapter: InternalAdapter,
	refundId: string,
	writer: OperatorWriter,
): Promise<EventResponse[]> => {
	const pending = await internalAdapter.listOperatorApprovals(
		100,
		undefined,
		undefined,
		{ status: "pending", object_type: "refund", object_id: refundId },
	);
	const events: EventResponse[] = [];
	for (const listed of pending.data) {
		if (listed.action !== "refund.transfer") continue;
		const locked = await internalAdapter.lockOperatorApproval(listed.id);
		if (locked?.status !== "pending") continue;
		const approval = await storeDecision(internalAdapter, locked.id, {
			status: "canceled",
			approval_kind: null,
			decided_by: REFUND_CANCELED_DECIDER,
			decided_at: realClock.now(),
			result: null,
		});
		events.push(
			await recordApprovalEvent(
				internalAdapter,
				writer,
				EventsEnum.OPERATOR_APPROVAL_CANCELED,
				approval,
			),
		);
		await internalAdapter.createAuditLog({
			action: AuditAction.CANCEL,
			actor_type: AuditActor.SYSTEM,
			actor_id: REFUND_CANCELED_DECIDER,
			object_type: "operator_approval",
			object_id: approval.id,
			changes: {
				before: { status: "pending" },
				after: { status: "canceled", decided_by: REFUND_CANCELED_DECIDER },
			},
			api_version: writer.apiVersion,
			ip_address: writer.ipAddress,
			user_agent: writer.userAgent,
			metadata: auditMetadata(writer, { refund_id: refundId }),
		});
	}
	return events;
};

export const cancelOperatorApproval = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: { approvalId: string; actor: string },
	writer: OperatorWriter,
): Promise<{ approval: OperatorApprovalResponse; event: EventResponse }> => {
	const actor = validateOperatorActor(input.actor);
	return runWithTransaction(
		adapter,
		async () => {
			const locked = await lockPendingApproval(
				internalAdapter,
				input.approvalId,
			);
			const approval = await storeDecision(internalAdapter, locked.id, {
				status: "canceled",
				approval_kind: null,
				decided_by: actor,
				decided_at: realClock.now(),
				result: null,
			});
			const event = await recordApprovalEvent(
				internalAdapter,
				writer,
				EventsEnum.OPERATOR_APPROVAL_CANCELED,
				approval,
			);
			await internalAdapter.createAuditLog({
				action: AuditAction.CANCEL,
				actor_type: AuditActor.OPERATOR,
				actor_id: actor,
				object_type: "operator_approval",
				object_id: approval.id,
				changes: {
					before: { status: "pending" },
					after: { status: "canceled", decided_by: actor },
				},
				api_version: writer.apiVersion,
				ip_address: writer.ipAddress,
				user_agent: writer.userAgent,
				metadata: auditMetadata(writer, {}),
			});
			return { approval, event };
		},
		{ requireTransaction: true },
	);
};
