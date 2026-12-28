import { createHash, randomUUID } from "node:crypto";

import {
	IdempotencyKeyReuseError,
	TestClockAdvancingError,
	TestClockNotFoundError,
	TestClockAccountNotOnClockError,
} from "@senly/errors";
import { InvoiceStatus, TestClockStatus, parseCurrency } from "@senly/shared";

import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { runWithClock } from "@/core/context/clock";
import {
	lockCustomer,
	lockInvoiceForBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { normalizeAccountReference } from "@/core/customer-balance/account-reference";
import { testClockResponse } from "@/core/db/adapters/internal/responses/test-clocks";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
} from "@/core/idempotency";
import { normalizeInvoiceNumber } from "@/core/invoices/invoice-number";
import type { ClockPrompt } from "@/core/payments/clock-prompt";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { testClockTransferResponseSchema } from "@/core/schemas";
import type {
	TestClockTransfer,
	TestClockTransferResponse,
} from "@/core/schemas";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";

type Incoming = Exclude<TestClockTransfer, { direction: "outbound" }>;
type Codes = NonNullable<ReturnType<ClockPrompt["transfer"]>>;

type Transfer = {
	provider: ClockPrompt;
	codes: Codes;
	input: Incoming;
	payer: string;
	key?: string;
};

export async function simulateIncomingTransfer(
	ctx: PaymentContext,
	clock: TestClockResponse,
	transfer: Transfer,
): Promise<TestClockTransferResponse> {
	let at = clock.frozen_time * 1000;
	return runWithClock({ testClockId: clock.id, now: () => new Date(at) }, () =>
		runWithTransaction(
			ctx.adapter,
			async () => {
				const [row] = await getAdapterOperations(ctx.adapter).findMany(
					"test_clocks",
					[{ field: "id", value: stripPrefix(clock.id) }],
					{ limit: 1, lock: "update" },
				);
				if (!row || row.deleted_at) throw new TestClockNotFoundError(clock.id);
				const current = testClockResponse(row);
				at = current.frozen_time * 1000;
				const { key, input, payer } = transfer;
				const claim = key
					? await claimIdempotencyRecord(ctx, {
							scope: "test_clock.transfer:" + clock.id,
							key,
							...idempotencyRequestHashes({
								...input,
								direction: "inbound",
								payer,
							}),
						})
					: null;
				if (claim?.kind === "replay")
					return testClockTransferResponseSchema.parse(claim.response);
				if (current.status === TestClockStatus.ADVANCING)
					throw new TestClockAdvancingError({
						testClockId: clock.id,
						advanceTarget: current.advance_target ?? current.frozen_time,
					});
				const result = await applyTransfer(ctx, current, transfer);
				if (claim)
					await completeIdempotencyRecord(ctx, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						responseBody: result,
						responseStatus: 200,
					});
				return result;
			},
			{ requireTransaction: true },
		),
	);
}

async function applyTransfer(
	ctx: PaymentContext,
	clock: TestClockResponse,
	{ provider, codes, input, payer, key }: Transfer,
): Promise<TestClockTransferResponse> {
	const at = new Date(clock.frozen_time * 1000);
	const { account, network, amount, asset } = input;
	const store = ctx.internalAdapter;
	const trans_id =
		"sim_" +
		createHash("sha256")
			.update(JSON.stringify([clock.id, key || randomUUID()]))
			.digest("hex")
			.slice(0, 32);
	const reject = (code: string) => ({
		network,
		trans_id,
		accepted: false,
		provider_code: code,
		matched: false,
		invoice_id: null,
	});
	const accepted = (invoice_id: string | null) => ({
		network,
		trans_id,
		accepted: true,
		provider_code: codes.accepted,
		matched: invoice_id !== null,
		invoice_id,
	});
	const previous = await store.findPaymentReceiptByProviderTransactionId(
		provider.id,
		network,
		trans_id,
	);
	if (previous) {
		if (
			previous.raw.simulation !== clock.id ||
			previous.payment_reference !== account ||
			previous.amount !== amount ||
			previous.payer_phone_number !== payer ||
			previous.raw.asset !== (asset ?? null) ||
			!previous.payment_intent_id ||
			input.attempt
		)
			throw new IdempotencyKeyReuseError("test_clock.transfer");
		return accepted(
			previous.matched_invoice_id
				? addPrefix("invoices", stripPrefix(previous.matched_invoice_id))
				: null,
		);
	}
	const invoice = await store.findInvoiceByNumber(account);
	const customer = await store.findCustomerByAccountReference(account);
	if ((!invoice && !customer) || (invoice && customer) || input.attempt)
		return reject(codes.invalidAccount);
	const target = invoice
		? await lockInvoiceForBalance(store, ctx.adapter, invoice.id)
		: null;
	const buyer =
		target?.customer ?? (await lockCustomer(ctx.adapter, customer!.id));
	const bill = target?.invoice;
	if (
		!buyer.test_clock_id ||
		stripPrefix(buyer.test_clock_id) !== stripPrefix(clock.id) ||
		(bill &&
			(!bill.test_clock_id ||
				stripPrefix(bill.test_clock_id) !== stripPrefix(clock.id)))
	)
		throw new TestClockAccountNotOnClockError({
			testClockId: clock.id,
			account,
			customerId: addPrefix("customers", stripPrefix(buyer.id)),
		});
	if (
		buyer.deleted ||
		(bill
			? bill.number !== normalizeInvoiceNumber(account)
			: buyer.account_reference !== normalizeAccountReference(account))
	)
		return reject(codes.invalidAccount);
	if (bill && bill.status !== InvoiceStatus.OPEN)
		return reject(codes.closedAccount ?? codes.invalidAccount);
	const line = provider.describe().networks.find((n) => n.id === network);
	const [unit, other] =
		line?.assets.filter(
			(a) =>
				(asset === undefined || asset === a.id) &&
				(!bill || bill.currency === a.unit),
		) ?? [];
	if (
		!line ||
		!unit ||
		other ||
		!Number.isSafeInteger(amount) ||
		!provider.accepts(network, unit.id, BigInt(amount)) ||
		(bill && Number(bill.amount_due) !== amount)
	)
		return reject(codes.invalidAmount);
	const receipt = await store.createPaymentReceipt({
		simulated: true,
		provider: provider.id,
		network,
		account: line.accounts[0]!,
		asset_id: unit.id,
		asset_amount: String(amount),
		amount,
		currency: parseCurrency(unit.unit),
		provider_transaction_id: trans_id,
		payment_reference: account,
		occurred_at: clock.frozen_time,
		provider_transaction_time: at.toISOString().replace(/\D/g, "").slice(0, 14),
		payer_phone_number: payer,
		normalized_payer_phone_number: payer,
		payer_is_masked: false,
		raw: { simulation: clock.id, asset: asset ?? null, transaction: trans_id },
	});
	const credited = await creditPaymentReceipt(
		store,
		ctx.adapter,
		{
			receiptId: receipt.id,
			customerId: buyer.id,
			applyToInvoiceId: bill?.id,
			phoneNumber: payer,
		},
		{ apiVersion: ctx.version, paymentRegistry: ctx.paymentRegistry },
	);
	if (!credited.created || (bill && credited.application?.applied !== amount))
		throw new Error("Simulated payment could not be applied in full.");
	await queueAfterTransactionHook(() =>
		runCustomerBalanceEffects(ctx, {
			events: credited.events,
			applications: credited.application ? [credited.application] : [],
		}),
	);
	return accepted(invoice?.id ?? null);
}
