import { ApiError, SenlyError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	LedgerAccount,
	LedgerDirection,
	RefundStatus,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup, x402KeptPosting } from "@/core/ledger";
import type { OperatorWriter } from "@/core/payments/operator-controls";
import { findPaymentTransactionId } from "@/core/payments/payment-transaction";
import type {
	InternalAdapter,
	PaymentContext,
	X402PaymentRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { Metadata } from "@/core/utils/metadata";

const REFUNDS_THAT_MOVED_NO_MONEY: readonly RefundStatus[] = [
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
];

const heldLiability = async (
	adapter: DBAdapter,
	paymentIntent: { id: string; amount: number },
): Promise<number> => {
	const captured = async (
		account: LedgerAccount,
		direction: LedgerDirection,
	) => {
		const [group] = await getAdapterOperations(adapter).sumBy(
			"ledger_entries",
			"account",
			"amount",
			[
				{ field: "source_type", value: "payment_intent" },
				{ field: "source_id", value: stripPrefix(paymentIntent.id) },
				{ field: "account", value: account },
				{ field: "direction", value: direction },
			],
		);
		return Number(group?.sum ?? 0);
	};
	const settlementExcess =
		(await captured(LedgerAccount.PROVIDER_CLEARING, LedgerDirection.DEBIT)) -
		paymentIntent.amount;
	return (
		(await captured(LedgerAccount.CREDITS_LIABILITY, LedgerDirection.CREDIT)) -
		settlementExcess
	);
};

export const refuseRefundOfKeptX402Payment = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
): Promise<void> => {
	const payment =
		await internalAdapter.lockX402PaymentByIntent(paymentIntentId);
	if (payment?.kept_at != null) {
		throw new ApiError(
			`Payment intent ${paymentIntentId} pays for x402 payment ${payment.id}, which was kept, so it cannot be refunded`,
			"REFUND_X402_PAYMENT_KEPT",
			409,
		);
	}
};

export const keepX402Payment = async (
	context: Pick<PaymentContext, "adapter" | "internalAdapter">,
	input: { paymentId: string; actor: string; note: string },
	writer: Pick<
		OperatorWriter,
		"apiVersion" | "requestId" | "ipAddress" | "userAgent"
	>,
): Promise<X402PaymentRecord> =>
	runWithTransaction(
		context.adapter,
		async () => {
			const { adapter, internalAdapter } = context;
			const found = await internalAdapter.findX402PaymentById(input.paymentId);
			if (!found) {
				throw new ApiError(
					`No x402 payment found with id: '${input.paymentId}'`,
					"X402_PAYMENT_NOT_FOUND",
					404,
				);
			}
			await internalAdapter.lockPaymentIntent(found.payment_intent_id);
			const payment = await internalAdapter.lockX402PaymentByIntent(
				found.payment_intent_id,
			);
			if (!payment || payment.status !== "UNDELIVERED") {
				throw new ApiError(
					`x402 payment ${found.id} is ${payment?.status ?? found.status}; only an UNDELIVERED payment can be kept`,
					"X402_PAYMENT_NOT_UNDELIVERED",
					409,
					{ status: payment?.status ?? found.status },
				);
			}
			if (payment.kept_at !== null) {
				throw new ApiError(
					`x402 payment ${payment.id} was already kept`,
					"X402_PAYMENT_ALREADY_KEPT",
					409,
				);
			}
			const refund = (
				await internalAdapter.findRefundsByPaymentIntent(
					payment.payment_intent_id,
				)
			).find(({ status }) => !REFUNDS_THAT_MOVED_NO_MONEY.includes(status));
			if (refund) {
				throw new ApiError(
					`x402 payment ${payment.id} has refund ${refund.id} in status ${refund.status}; a payment with a refund that did not fail cannot be kept`,
					"X402_PAYMENT_REFUNDED",
					409,
					{ refund_id: refund.id, refund_status: refund.status },
				);
			}
			const paymentIntent = await internalAdapter.findPaymentIntentById(
				payment.payment_intent_id,
			);
			if (!paymentIntent) {
				throw new SenlyError(
					`x402 payment ${payment.id} names payment intent ${payment.payment_intent_id}, which does not exist`,
				);
			}
			const amount = await heldLiability(adapter, paymentIntent);
			const kept = await internalAdapter.keepX402Payment(
				payment.id,
				realClock.now(),
			);
			if (!kept) {
				throw new SenlyError(
					`x402 payment ${payment.id} changed while it was locked`,
				);
			}
			await postLedgerGroup(
				adapter,
				x402KeptPosting({
					amount,
					currency: paymentIntent.currency,
					sourceId: stripPrefix(payment.id),
					transactionId: await findPaymentTransactionId(
						internalAdapter,
						payment.payment_intent_id,
					),
				}),
			);
			const metadata: Metadata = {
				actor: input.actor,
				note: input.note,
				amount,
				currency: paymentIntent.currency,
			};
			if (writer.requestId !== null) metadata.request_id = writer.requestId;
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.OPERATOR,
				actor_id: input.actor,
				object_type: "x402_payment",
				object_id: payment.id,
				changes: {
					before: { kept_at: null },
					after: { kept_at: kept.kept_at?.toISOString() ?? null },
				},
				api_version: writer.apiVersion,
				ip_address: writer.ipAddress,
				user_agent: writer.userAgent,
				metadata,
			});
			return kept;
		},
		{ requireTransaction: true },
	);
