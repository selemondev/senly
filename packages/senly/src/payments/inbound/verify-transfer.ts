import { ApiError } from "@senly/errors";
import type { FinalTransfer, TransferFact } from "@senly/provider";
import { InvoiceStatus, money } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import {
	lockCustomer,
	lockInvoiceForBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { normalizeAccountReference } from "@/core/customer-balance/account-reference";
import { getAdapterOperations } from "@/core/db/hooks";
import { toUnix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import { normalizeInvoiceNumber } from "@/core/invoices/invoice-number";
import { checkInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import { claimProof } from "@/core/payments/configured-settlement";
import {
	creditPaymentReceipt,
	type PaymentReceiptCreditInput,
} from "@/core/payments/credit-payment-receipt";
import {
	isOnAmountStep,
	providerAmountStep,
} from "@/core/payments/money-scale";
import { receiptOwnedElsewhere } from "@/core/payments/receipt-identity";
import { checkProviderState } from "@/core/providers/configured";
import type {
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import { exactInteger } from "@/core/utils/exact-integer";

import { readIncomingTransfer } from "./configured";

async function matchReference(
	ctx: PaymentContext,
	receipt: PaymentReceiptRecord,
) {
	const store = ctx.internalAdapter;
	const reference = receipt.payment_reference;
	const account = normalizeAccountReference(reference);
	const customer =
		account &&
		(await getAdapterOperations(ctx.adapter).findOne("customers", [
			{ field: "account_reference", value: account },
		]));
	const invoice = await store.findInvoiceByNumber(reference);
	if (customer && invoice) return;
	if (invoice) {
		const locked = await lockInvoiceForBalance(store, ctx.adapter, invoice.id);
		const target = locked.invoice;
		const finalizedAt = toUnix(target.finalized_at);
		if (
			target.test_clock_id ||
			locked.customer.test_clock_id ||
			locked.customer.deleted ||
			finalizedAt === null ||
			finalizedAt > receipt.occurred_at ||
			target.number !== normalizeInvoiceNumber(reference) ||
			target.status !== InvoiceStatus.OPEN ||
			target.currency !== receipt.currency
		)
			return;
		const due = exactInteger(target.amount_due);
		const step = providerAmountStep(
			ctx.paymentRegistry.router(),
			receipt.provider,
			receipt.currency,
		);
		if (
			receipt.amount > due ||
			!isOnAmountStep(due, step) ||
			!checkInvoicePaymentAmount(
				ctx.options,
				{
					amount_due: due,
					currency: receipt.currency,
					partial_payments: target.partial_payments,
				},
				receipt.amount,
				{ step },
			).ok
		)
			return;
		return { customerId: locked.customer.id, applyToInvoiceId: target.id };
	}
	if (!customer) return "unmatched" as const;
	const locked = await lockCustomer(ctx.adapter, customer.id);
	if (
		locked.deleted ||
		locked.test_clock_id ||
		Math.floor(locked.created_at.getTime() / 1000) > receipt.occurred_at ||
		locked.account_reference !== account
	)
		return;
	return { customerId: locked.id };
}

function matchesFinalTransfer(
	expected: TransferFact,
	proof: TransferFact,
): proof is FinalTransfer {
	return (
		proof.trust === "final" &&
		proof.origin == null &&
		proof.account === expected.account &&
		proof.network === expected.network &&
		proof.asset === expected.asset &&
		proof.receipt === expected.receipt &&
		proof.transactionId === expected.transactionId &&
		proof.reference === expected.reference &&
		proof.occurredAt.getTime() === expected.occurredAt.getTime() &&
		proof.value.currency === expected.value.currency &&
		proof.value.decimals === expected.value.decimals &&
		proof.value.baseUnits === expected.value.baseUnits
	);
}

async function prepareIncomingTransfer(
	ctx: PaymentContext & { requestId?: string },
	receipt: PaymentReceiptRecord,
	{
		assignment,
		signal,
	}: {
		assignment?: PaymentReceiptCreditInput;
		signal?: AbortSignal;
	},
) {
	const registry = ctx.paymentRegistry.configured;
	if (!registry || receipt.status !== "NEEDS_REVIEW") return;
	const input = await readIncomingTransfer(ctx, receipt);
	if (!input) return;
	await checkProviderState(ctx);
	let proof: TransferFact | null = input.reconciled ? input.transfer : null;
	if (!proof) {
		const timeout = AbortSignal.timeout(30000);
		const confirmation = registry.observations.verify(
			input.source,
			input.transfer,
			signal ? AbortSignal.any([timeout, signal]) : timeout,
		);
		proof = await (assignment ? confirmation.catch(() => null) : confirmation);
	}
	if (!proof?.reference || !matchesFinalTransfer(input.transfer, proof)) return;
	if (input.reconciled && !registry.observations.canApply(input.source, proof))
		return;
	const reference = proof.reference;
	const store = ctx.internalAdapter;
	return async () => {
		const current = await store.lockPaymentReceiptByProviderTransactionId(
			receipt.provider,
			receipt.network,
			receipt.provider_transaction_id,
		);
		if (!current || !input.matches(current)) return;
		if (
			await receiptOwnedElsewhere(
				ctx,
				input.source,
				current.network,
				current.provider_transaction_id,
			)
		)
			return;
		const match = await matchReference(ctx, current);
		if (!match || (assignment && match !== "unmatched")) return;
		const target = match === "unmatched" ? assignment : match;
		if (!target) return;
		const { verification, incoming, ...raw } = current.raw;
		if (!verification) return;
		signal?.throwIfAborted();
		await checkProviderState(ctx);
		await store.updatePaymentReceipt(current.id, {
			raw: { ...raw, verifiedIncoming: incoming },
			review_reason: null,
			status: "UNMATCHED",
		});
		const result = await creditPaymentReceipt(
			store,
			ctx.adapter,
			{ ...target, receiptId: current.id },
			{
				apiVersion: ctx.version,
				requestId: ctx.requestId,
				paymentRegistry: ctx.paymentRegistry,
			},
		);
		const intentId = result.receipt.payment_intent_id;
		if (!result.created || !intentId)
			throw new Error("Missing incoming payment intent.");
		if (result.paymentIntent.test_clock_id)
			throw new ApiError(
				"A live receipt cannot fund a test clock.",
				"PAYMENT_RECEIPT_UNVERIFIED",
				409,
			);
		await claimProof(
			ctx,
			input.source,
			{
				status: "succeeded",
				reference,
				providerReference: proof.receipt,
				transactionId: proof.transactionId,
				account: proof.account,
				occurredAt: proof.occurredAt,
				money: money(current.amount, current.currency),
			},
			intentId,
			null,
		);
		return result;
	};
}

export async function prepareReceiptCredit(
	ctx: PaymentContext & { requestId?: string },
	input: PaymentReceiptCreditInput,
	clock: string | null,
) {
	const store = ctx.internalAdapter;
	const receipt = await store.findPaymentReceiptById(input.receiptId);
	const incoming = receipt?.raw.incoming;
	const verify =
		receipt && incoming && !clock && !receipt.payment_intent_id
			? await prepareIncomingTransfer(ctx, receipt, { assignment: input })
			: undefined;
	return async () => {
		if (verify) {
			const credit = await verify();
			if (credit) return credit;
		}
		return creditPaymentReceipt(store, ctx.adapter, input, {
			apiVersion: ctx.version,
			requestId: ctx.requestId,
			paymentRegistry: ctx.paymentRegistry,
		});
	};
}

export async function verifyIncomingTransfer(
	ctx: PaymentContext,
	receipt: PaymentReceiptRecord,
	signal?: AbortSignal,
) {
	const verify = await prepareIncomingTransfer(ctx, receipt, { signal });
	if (!verify) return;
	let credit;
	try {
		credit = await runWithTransaction(ctx.adapter, () => verify(), {
			requireTransaction: true,
		});
	} catch (error) {
		if (violatesConstraint(error, "provider_event_records_provider_event_idx"))
			return;
		throw error;
	}
	if (!credit) return;
	await runCustomerBalanceEffects(ctx, {
		events: credit.events,
		applications: credit.application ? [credit.application] : [],
	});
	return credit.receipt;
}
