import { ApiError } from "@senly/errors";
import { creditNoteLifecycle } from "@senly/machines/credit_note/credit_note.transition.machine";
import type { AuditActor, Currency } from "@senly/shared";
import {
	AuditAction,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	CustomerBalanceTransactionType,
	EventsEnum,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { lateCheckoutCreditTotal } from "@/core/checkout/late-payment-credit";
import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import {
	creditBalance,
	debitBalance,
	lockInvoiceForBalance,
} from "@/core/customer-balance";
import { REFUND_PAGE_SIZE } from "@/core/db/adapters/internal/adapter-constants";
import { createCursorPager } from "@/core/db/adapters/internal/pagination";
import { refundResponse } from "@/core/db/adapters/internal/responses/billing";
import {
	hydrateReporting,
	hydrateReportingMap,
	type ReportingValue,
} from "@/core/db/adapters/internal/responses/reporting";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	CREDIT_NOTE_NUMBER_PREFIX,
	createInvoiceNumberAllocator,
} from "@/core/invoices/invoice-number";
import {
	postCreditNoteReduction,
	postCreditNoteReductionVoided,
} from "@/core/ledger/accrual";
import {
	largestRemainderSplit,
	parseVatBasis,
} from "@/core/ledger/tax-allocation";
import {
	defaultAmountStep,
	isOnAmountStep,
	providerAmountStep,
	refuseAmountOffStep,
} from "@/core/payments/money-scale";
import {
	holdsRefundableAmount,
	sumRefundAmountHeld,
} from "@/core/payments/refund-reversal-claim";
import type {
	CreditNoteCreateRequest,
	CreditNoteLineResponse,
	CreditNoteListResponse,
	CreditNoteResponse,
	EventResponse,
	InvoiceResponse,
	RefundResponse,
} from "@/core/schemas";
import { computeRefundableAmount } from "@/core/schemas";
import {
	restoreSubscriptionAfterPayment,
	type SubscriptionStatusChange,
} from "@/core/subscriptions/dunning";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { DbCreditNote, DbInvoice } from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import type { Metadata } from "@/core/utils/metadata";

import { resolveCreditNoteAmounts } from "./credit-note-amounts";

export const CREDITABLE_OPEN_INVOICE_STATUSES: InvoiceStatus[] = [
	InvoiceStatus.OPEN,
];

export interface CreditNoteWriter {
	apiVersion: string;
	requestId?: string;
	paymentRegistry?: Pick<PaymentContext["paymentRegistry"], "router">;
	audit: {
		actor_type: AuditActor;
		ip_address?: string;
		user_agent?: string;
		metadata?: Metadata;
	};
}

export interface CreditNoteChange {
	creditNote: CreditNoteResponse;
	invoice: InvoiceResponse;
	refund: RefundResponse | null;
	events: EventResponse[];
	restored: SubscriptionStatusChange | null;
}

const POST_PAYMENT_OUTCOMES: ReadonlySet<string> = new Set([
	CreditNoteOutcome.REFUND,
	CreditNoteOutcome.CUSTOMER_BALANCE,
]);

const REFUND_REASON_BY_CREDIT_NOTE_REASON: Record<
	CreditNoteReason,
	RefundReason
> = {
	[CreditNoteReason.DUPLICATE]: RefundReason.DUPLICATE,
	[CreditNoteReason.FRAUDULENT]: RefundReason.FRAUDULENT,
	[CreditNoteReason.ORDER_CHANGE]: RefundReason.REQUESTED_BY_CUSTOMER,
	[CreditNoteReason.PRODUCT_UNSATISFACTORY]: RefundReason.REQUESTED_BY_CUSTOMER,
	[CreditNoteReason.OTHER]: RefundReason.OTHER,
};

export const creditNoteResponse = (
	row: DbCreditNote,
	reporting: ReportingValue | null = null,
): CreditNoteResponse => ({
	id: addPrefix("credit_notes", row.id),
	object: "credit_note",
	number: row.number,
	invoice_id: addPrefix("invoices", row.invoice_id),
	customer_id: addPrefix("customers", row.customer_id),
	// SAFETY: credit_notes.status is persisted only from CreditNoteStatus enum values.
	status: row.status as CreditNoteStatus,
	// SAFETY: credit_notes.outcome is persisted only from CreditNoteOutcome enum values.
	outcome: row.outcome as CreditNoteOutcome,
	// SAFETY: credit_notes.reason is persisted only from CreditNoteReason enum values.
	reason: row.reason as CreditNoteReason,
	amount: row.amount,
	tax: row.tax,
	currency: row.currency,
	// SAFETY: credit_notes.lines is persisted only as CreditNoteLineResponse entries.
	lines: (row.lines ?? []) as CreditNoteLineResponse[],
	refund_id: row.refund_id ? addPrefix("refunds", row.refund_id) : null,
	memo: row.memo ?? null,
	// SAFETY: credit_notes.metadata is persisted only from validated Metadata objects.
	metadata: (row.metadata ?? {}) as Metadata,
	reporting,
	voided_at: row.voided_at ? Math.floor(row.voided_at.getTime() / 1000) : null,
	created_at: Math.floor(row.created_at.getTime() / 1000),
	updated_at: Math.floor(row.updated_at.getTime() / 1000),
});

const sumAmounts = (notes: readonly { amount: number }[]) =>
	notes.reduce(
		(total, note) => exactInteger(total + exactInteger(note.amount)),
		0,
	);

const exceeds = (amount: number, creditable: number, invoiceId: string) =>
	new ApiError(
		`Credit note amount ${amount} exceeds the ${creditable} left to credit on invoice ${invoiceId}.`,
		"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
		409,
		{ amount, creditable },
	);

const findIssuedCreditNotes = async (adapter: DBAdapter, invoiceId: string) =>
	(
		await getAdapterOperations(adapter).findAll("credit_notes", [
			{ field: "invoice_id", value: stripPrefix(invoiceId) },
			{ field: "status", value: CreditNoteStatus.ISSUED },
		])
	).map((row) => creditNoteResponse(row));

export const findCreditNote = async (
	adapter: DBAdapter,
	id: string,
): Promise<CreditNoteResponse | null> => {
	const row = await getAdapterOperations(adapter).findOne("credit_notes", [
		{ field: "id", value: stripPrefix(id) },
	]);
	if (!row) return null;
	return creditNoteResponse(
		row,
		await hydrateReporting(adapter, "credit_note", row.id),
	);
};

export const listCreditNotes = async (
	adapter: DBAdapter,
	input: {
		invoiceId?: string;
		customerId?: string;
		limit?: number;
		startingAfter?: string;
		endingBefore?: string;
	},
): Promise<CreditNoteListResponse> => {
	const where: Where[] = [];
	if (input.invoiceId) {
		where.push({ field: "invoice_id", value: stripPrefix(input.invoiceId) });
	}
	if (input.customerId) {
		where.push({ field: "customer_id", value: stripPrefix(input.customerId) });
	}
	const { rows, hasMore } = await createCursorPager(
		getAdapterOperations(adapter),
	)("credit_notes", where, {
		limit: input.limit,
		startingAfter: input.startingAfter && stripPrefix(input.startingAfter),
		endingBefore: input.endingBefore && stripPrefix(input.endingBefore),
	});
	const reportingMap = await hydrateReportingMap(
		adapter,
		"credit_note",
		rows.map((row) => row.id),
	);
	return {
		object: "list",
		data: rows.map((row) =>
			creditNoteResponse(row, reportingMap.get(row.id) ?? null),
		),
		has_more: hasMore,
		url: "/credit_notes",
	};
};

export const findCreditNoteByRefund = async (
	adapter: DBAdapter,
	refundId: string,
): Promise<CreditNoteResponse | null> => {
	const row = await getAdapterOperations(adapter).findOne("credit_notes", [
		{ field: "refund_id", value: stripPrefix(refundId) },
	]);
	if (!row) return null;
	return creditNoteResponse(
		row,
		await hydrateReporting(adapter, "credit_note", row.id),
	);
};

interface InvoiceCreditRoom {
	creditedAfterPayment: number;
	room: number;
	unappliedLeft: Map<string, number>;
}

const findRefundsByIntents = async (
	adapter: DBAdapter,
	paymentIntentIds: string[],
): Promise<Map<string, RefundResponse[]>> => {
	const byIntent = new Map<string, RefundResponse[]>();
	if (paymentIntentIds.length === 0) return byIntent;
	const { findMany } = getAdapterOperations(adapter);
	for (let offset = 0; ; offset += REFUND_PAGE_SIZE) {
		const page = await findMany(
			"refunds",
			[
				{
					field: "payment_intent_id",
					value: paymentIntentIds,
					operator: "in",
				},
			],
			{
				limit: REFUND_PAGE_SIZE,
				offset,
				sortBy: { field: "id", direction: "asc" },
			},
		);
		for (const row of page) {
			const list = byIntent.get(row.payment_intent_id) ?? [];
			list.push(refundResponse(row));
			byIntent.set(row.payment_intent_id, list);
		}
		if (page.length < REFUND_PAGE_SIZE) return byIntent;
	}
};

const invoiceCreditRoom = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	invoice: { id: string; amount_paid: number; balance_applied: number },
	excludeRefundId?: string,
): Promise<InvoiceCreditRoom> => {
	const excluded = excludeRefundId ? stripPrefix(excludeRefundId) : null;
	const issued = await findIssuedCreditNotes(adapter, invoice.id);
	const creditNoteRefundIds = new Set(
		issued.flatMap((note) =>
			note.refund_id ? [stripPrefix(note.refund_id)] : [],
		),
	);
	const creditedAfterPayment = sumAmounts(
		issued.filter(
			(note) =>
				POST_PAYMENT_OUTCOMES.has(note.outcome) &&
				(note.refund_id === null || stripPrefix(note.refund_id) !== excluded),
		),
	);
	const succeeded = (
		await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
	)
		.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
		.sort(
			(a, b) =>
				(a.completed_at ?? a.created_at) - (b.completed_at ?? b.created_at) ||
				stripPrefix(a.id).localeCompare(stripPrefix(b.id)),
		);
	let uncounted = Math.max(
		0,
		exactInteger(invoice.amount_paid) - exactInteger(invoice.balance_applied),
	);
	let countedRefunded = 0;
	const unappliedLeft = new Map<string, number>();
	const refundsByIntent = await findRefundsByIntents(
		adapter,
		succeeded.map((intent) => stripPrefix(intent.id)),
	);
	for (const intent of succeeded) {
		const refunds = refundsByIntent.get(stripPrefix(intent.id)) ?? [];
		const automatic = refunds.find(
			(refund) =>
				refund.idempotency_key === `auto_refund_${stripPrefix(intent.id)}`,
		);
		const counted = Math.min(
			intent.amount - (automatic?.amount ?? 0),
			uncounted,
		);
		uncounted -= counted;
		const refundedOutside = sumAmounts(
			refunds.filter(
				(refund) =>
					holdsRefundableAmount(refund) &&
					!creditNoteRefundIds.has(stripPrefix(refund.id)) &&
					stripPrefix(refund.id) !== excluded,
			),
		);
		const unapplied = intent.amount - counted;
		countedRefunded = exactInteger(
			countedRefunded + Math.max(0, refundedOutside - unapplied),
		);
		unappliedLeft.set(
			stripPrefix(intent.id),
			Math.max(0, unapplied - refundedOutside),
		);
	}
	return {
		creditedAfterPayment,
		room:
			exactInteger(invoice.amount_paid) -
			creditedAfterPayment -
			countedRefunded,
		unappliedLeft,
	};
};

export const creditableOnPayment = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: {
		id: string;
		customer_id: string;
		amount: number;
		currency: Currency;
		invoice_id?: string | null;
	},
	excludeRefundId?: string,
): Promise<number> => {
	const refunded = await sumRefundAmountHeld(
		internalAdapter,
		paymentIntent.id,
		excludeRefundId,
	);
	const credited = await lateCheckoutCreditTotal(adapter, paymentIntent);
	const onPayment = Math.max(
		0,
		computeRefundableAmount(
			paymentIntent.amount,
			exactInteger(refunded + credited),
		),
	);
	const invoice = paymentIntent.invoice_id
		? await internalAdapter.findInvoiceById(paymentIntent.invoice_id)
		: null;
	if (!invoice) return onPayment;
	const credit = await invoiceCreditRoom(
		internalAdapter,
		adapter,
		invoice,
		excludeRefundId,
	);
	if (credit.creditedAfterPayment === 0) return onPayment;
	return Math.min(
		onPayment,
		(credit.unappliedLeft.get(stripPrefix(paymentIntent.id)) ?? 0) +
			Math.max(0, credit.room),
	);
};

const audit = async (
	internalAdapter: InternalAdapter,
	writer: CreditNoteWriter,
	action: AuditAction,
	objectType: string,
	objectId: string,
	changes: NonNullable<
		Parameters<InternalAdapter["createAuditLog"]>[0]["changes"]
	>,
) =>
	internalAdapter.createAuditLog({
		action,
		actor_type: writer.audit.actor_type,
		object_type: objectType,
		object_id: objectId,
		changes,
		api_version: writer.apiVersion,
		ip_address: writer.audit.ip_address,
		user_agent: writer.audit.user_agent,
		metadata: writer.audit.metadata,
	});

const assertNoPaymentInProgress = async (
	adapter: DBAdapter,
	invoiceId: string,
) => {
	const [inFlight] = await getAdapterOperations(adapter).findMany(
		"payment_intents",
		[
			{ field: "invoice_id", value: invoiceId },
			{
				field: "status",
				value: [
					PaymentIntentStatus.PROCESSING,
					PaymentIntentStatus.REQUIRES_ACTION,
				],
				operator: "in",
			},
		],
		{ limit: 1 },
	);
	if (inFlight) {
		const paymentIntentId = addPrefix("payment_intents", inFlight.id);
		throw new ApiError(
			`Invoice '${addPrefix("invoices", invoiceId)}' has payment '${paymentIntentId}' in progress; credit it after the payment ends.`,
			"INVOICE_PAYMENT_IN_PROGRESS",
			409,
			{ payment_intent_id: paymentIntentId },
		);
	}
};

interface InvoiceCreditPatch {
	amount_credited: number;
	tax_credited: number;
	amount_due: number;
	status?: InvoiceStatus;
	paid_at?: Date;
}

const changeAmountCredited = async (
	adapter: DBAdapter,
	invoice: DbInvoice,
	amount: number,
	tax: number,
	paymentRegistry: CreditNoteWriter["paymentRegistry"],
) => {
	const amountDue = exactInteger(invoice.amount_due) - amount;
	if (amountDue > 0) {
		refuseAmountOffStep(
			amountDue,
			invoice.currency,
			paymentRegistry?.router().amountRules(invoice.currency) ?? {
				step: defaultAmountStep(invoice.currency),
			},
			`The remaining amount due on invoice '${addPrefix("invoices", invoice.id)}'`,
			"amount_due",
		);
	}
	const patch: InvoiceCreditPatch = {
		amount_credited: exactInteger(
			exactInteger(invoice.amount_credited) + amount,
		),
		tax_credited: exactInteger(exactInteger(invoice.tax_credited) + tax),
		amount_due: amountDue,
	};
	if (amountDue === 0) {
		patch.status = InvoiceStatus.PAID;
		patch.paid_at = now();
	}
	return getAdapterOperations(adapter).update(
		"invoices",
		[
			{ field: "id", value: invoice.id },
			{
				field: "status",
				value: CREDITABLE_OPEN_INVOICE_STATUSES,
				operator: "in",
			},
			{ field: "amount_credited", value: invoice.amount_credited },
		],
		patch,
	);
};

const bareAndPrefixedIds = (
	table: "payment_intents" | "refunds",
	ids: readonly string[],
) => ids.flatMap((id) => [stripPrefix(id), addPrefix(table, stripPrefix(id))]);

const sumVatDirection = async (
	adapter: DBAdapter,
	sourceType: string,
	sourceIds: readonly string[],
	direction: LedgerDirection,
): Promise<number> => {
	if (sourceIds.length === 0) return 0;
	const groups = await getAdapterOperations(adapter).sumBy(
		"ledger_entries",
		"account",
		"amount",
		[
			{ field: "source_type", value: sourceType },
			{ field: "source_id", value: [...sourceIds], operator: "in" },
			{ field: "account", value: LedgerAccount.VAT_PAYABLE },
			{ field: "direction", value: direction },
		],
	);
	return groups.reduce(
		(total, group) => exactInteger(total + exactInteger(group.sum)),
		0,
	);
};

const remainingInvoiceVat = async (
	adapter: DBAdapter,
	invoiceId: string,
	succeededIntentIds: readonly string[],
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const invoiceIds = [invoiceId, addPrefix("invoices", invoiceId)];
	const intentKeys = bareAndPrefixedIds("payment_intents", succeededIntentIds);
	const refunds =
		succeededIntentIds.length > 0
			? await ops.findAll("refunds", [
					{ field: "payment_intent_id", value: intentKeys, operator: "in" },
					{ field: "status", value: RefundStatus.SUCCEEDED },
				])
			: [];
	const refundKeys = bareAndPrefixedIds(
		"refunds",
		refunds.map((refund) => refund.id),
	);
	const balanceTxIds = (
		await ops.findAll("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
		])
	).map((tx) => tx.id);
	const creditNoteIds = (
		await ops.findAll("credit_notes", [
			{ field: "invoice_id", value: invoiceId },
		])
	).map((note) => note.id);

	const [
		invCr,
		invDr,
		piCr,
		piDr,
		refCr,
		refDr,
		balCr,
		balDr,
		cnCr,
		cnDr,
		badDebtDr,
	] = await Promise.all([
		sumVatDirection(adapter, "invoice", invoiceIds, LedgerDirection.CREDIT),
		sumVatDirection(adapter, "invoice", invoiceIds, LedgerDirection.DEBIT),
		sumVatDirection(
			adapter,
			"payment_intent",
			intentKeys,
			LedgerDirection.CREDIT,
		),
		sumVatDirection(
			adapter,
			"payment_intent",
			intentKeys,
			LedgerDirection.DEBIT,
		),
		sumVatDirection(adapter, "refund", refundKeys, LedgerDirection.CREDIT),
		sumVatDirection(adapter, "refund", refundKeys, LedgerDirection.DEBIT),
		sumVatDirection(
			adapter,
			"customer_balance_transaction",
			balanceTxIds,
			LedgerDirection.CREDIT,
		),
		sumVatDirection(
			adapter,
			"customer_balance_transaction",
			balanceTxIds,
			LedgerDirection.DEBIT,
		),
		sumVatDirection(
			adapter,
			"credit_note",
			creditNoteIds,
			LedgerDirection.CREDIT,
		),
		sumVatDirection(
			adapter,
			"credit_note",
			creditNoteIds,
			LedgerDirection.DEBIT,
		),
		sumVatDirection(
			adapter,
			"vat_bad_debt_relief",
			invoiceIds,
			LedgerDirection.DEBIT,
		),
	]);
	return Math.max(
		0,
		invCr +
			piCr +
			refCr +
			balCr +
			cnCr -
			(invDr + piDr + refDr + balDr + cnDr + badDebtDr),
	);
};

const capCreditNoteTax = (
	amounts: ReturnType<typeof resolveCreditNoteAmounts>,
	maxTax: number,
): ReturnType<typeof resolveCreditNoteAmounts> => {
	const cappedTax = Math.max(0, Math.min(amounts.tax, maxTax));
	if (cappedTax === amounts.tax) return amounts;
	if (amounts.lines.length === 0) {
		return { ...amounts, tax: cappedTax };
	}
	const weights = amounts.lines.map((line) => Math.max(0, line.tax));
	const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
	const split =
		totalWeight > 0
			? largestRemainderSplit(cappedTax, weights)
			: amounts.lines.map(() => 0);
	return {
		...amounts,
		tax: cappedTax,
		lines: amounts.lines.map((line, index) => ({
			...line,
			tax: split[index] ?? 0,
		})),
	};
};

export const createCreditNote = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	request: CreditNoteCreateRequest,
	writer: CreditNoteWriter,
): Promise<CreditNoteChange> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const invoiceId = stripPrefix(request.invoice_id);
			const { invoice: locked } = await lockInvoiceForBalance(
				internalAdapter,
				adapter,
				invoiceId,
			);
			// SAFETY: invoices.status is persisted only from InvoiceStatus enum values.
			const status = locked.status as InvoiceStatus;
			if (status !== InvoiceStatus.OPEN && status !== InvoiceStatus.PAID) {
				throw new ApiError(
					`Invoice ${request.invoice_id} is ${status}; credit notes apply to OPEN or PAID invoices only.`,
					"CREDIT_NOTE_INVOICE_NOT_CREDITABLE",
					409,
					{ invoice_status: status },
				);
			}
			const isOpen = status === InvoiceStatus.OPEN;
			if (
				isOpen
					? request.outcome !== CreditNoteOutcome.REDUCE_AMOUNT_DUE
					: !POST_PAYMENT_OUTCOMES.has(request.outcome)
			) {
				throw new ApiError(
					isOpen
						? `Invoice ${request.invoice_id} is OPEN; a credit note on it can only reduce the amount due, not use outcome ${request.outcome}.`
						: `Invoice ${request.invoice_id} is PAID; a credit note on it must refund the payment or credit the customer balance, not use outcome ${request.outcome}.`,
					"CREDIT_NOTE_OUTCOME_NOT_ALLOWED",
					409,
					{ invoice_status: status, outcome: request.outcome },
				);
			}

			const invoiceIntents =
				await internalAdapter.findPaymentIntentsByInvoice(invoiceId);
			const succeededIntentIds = [
				...new Set([
					...invoiceIntents
						.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
						.map((intent) => stripPrefix(intent.id)),
					...(locked.payment_intent_id
						? [stripPrefix(locked.payment_intent_id)]
						: []),
				]),
			].sort();
			for (const intentId of succeededIntentIds) {
				await internalAdapter.lockPaymentIntent(intentId);
			}
			const issued = await findIssuedCreditNotes(adapter, invoiceId);
			const lines = await internalAdapter.findInvoiceItemsByInvoice(invoiceId);
			const resolvedAmounts = resolveCreditNoteAmounts({
				invoice: {
					total: exactInteger(locked.total),
					tax: exactInteger(locked.tax),
					lines: lines.map((line) => ({
						id: line.id,
						description: line.description,
						amount: exactInteger(line.amount),
						tax_amount: exactInteger(line.tax_amount),
						discount_amount: exactInteger(line.discount_amount),
					})),
				},
				prior: issued,
				request: request.lines
					? { lines: request.lines }
					: { amount: request.amount! },
			});
			const needsVatCap =
				resolvedAmounts.tax > 0 &&
				(POST_PAYMENT_OUTCOMES.has(request.outcome) ||
					parseVatBasis(locked.vat_basis) === "accrual");
			const amounts = needsVatCap
				? capCreditNoteTax(
						resolvedAmounts,
						await remainingInvoiceVat(adapter, invoiceId, succeededIntentIds),
					)
				: resolvedAmounts;

			const paymentIntent =
				!isOpen && locked.payment_intent_id
					? await internalAdapter.findPaymentIntentById(
							locked.payment_intent_id,
						)
					: null;
			if (isOpen) {
				await assertNoPaymentInProgress(adapter, invoiceId);
				if (amounts.amount > exactInteger(locked.amount_due)) {
					throw exceeds(
						amounts.amount,
						exactInteger(locked.amount_due),
						request.invoice_id,
					);
				}
			} else {
				const { room: creditable } = await invoiceCreditRoom(
					internalAdapter,
					adapter,
					{
						id: invoiceId,
						amount_paid: exactInteger(locked.amount_paid),
						balance_applied: exactInteger(locked.balance_applied),
					},
				);
				if (amounts.amount > creditable) {
					throw exceeds(
						amounts.amount,
						Math.max(0, creditable),
						request.invoice_id,
					);
				}
			}

			if (request.outcome === CreditNoteOutcome.REFUND) {
				const intentProvider = paymentIntent
					? ((await internalAdapter.findPaymentIntentPayer(paymentIntent.id))
							?.provider ?? "DARAJA")
					: null;
				if (
					paymentIntent?.status !== PaymentIntentStatus.SUCCEEDED ||
					intentProvider !== "DARAJA"
				) {
					throw new ApiError(
						`Invoice ${request.invoice_id} has no succeeded M-PESA payment to refund.`,
						"CREDIT_NOTE_REFUND_UNAVAILABLE",
						409,
					);
				}
				const refundable = await creditableOnPayment(
					internalAdapter,
					adapter,
					paymentIntent,
				);
				if (amounts.amount > refundable) {
					throw new ApiError(
						`Credit note amount ${amounts.amount} exceeds the ${refundable} still refundable on payment ${paymentIntent.id}.`,
						"CREDIT_NOTE_REFUND_UNAVAILABLE",
						409,
						{ amount: amounts.amount, refundable },
					);
				}
				const step = providerAmountStep(
					writer.paymentRegistry?.router(),
					intentProvider,
					paymentIntent.currency,
				);
				if (
					amounts.amount !== refundable &&
					!isOnAmountStep(amounts.amount, step)
				) {
					throw new ApiError(
						`M-PESA reverses whole shillings only: credit note amount ${amounts.amount} must be a multiple of ${step}, or the full refundable ${refundable}.`,
						"REFUND_AMOUNT_OFF_STEP",
						400,
					);
				}
			}

			const number = await createInvoiceNumberAllocator(
				ops,
				CREDIT_NOTE_NUMBER_PREFIX,
				"credit_notes",
			).allocate();
			let row = await ops.create("credit_notes", {
				number,
				invoice_id: invoiceId,
				customer_id: locked.customer_id,
				status: CreditNoteStatus.ISSUED,
				outcome: request.outcome,
				reason: request.reason ?? CreditNoteReason.OTHER,
				amount: amounts.amount,
				tax: amounts.tax,
				currency: locked.currency,
				lines: amounts.lines,
				memo: request.memo ?? null,
				metadata: request.metadata ?? {},
				created_at: now(),
				updated_at: now(),
			});
			const events: EventResponse[] = [];
			let refund: RefundResponse | null = null;

			if (request.outcome === CreditNoteOutcome.REDUCE_AMOUNT_DUE) {
				const credited = await changeAmountCredited(
					adapter,
					locked,
					amounts.amount,
					amounts.tax,
					writer.paymentRegistry,
				);
				if (!credited) {
					throw exceeds(
						amounts.amount,
						exactInteger(locked.amount_due),
						request.invoice_id,
					);
				}
				await postCreditNoteReduction(adapter, {
					id: row.id,
					invoice_id: invoiceId,
					amount: amounts.amount,
					tax: amounts.tax,
					currency: row.currency,
					vat_basis: parseVatBasis(locked.vat_basis),
				});
			} else if (request.outcome === CreditNoteOutcome.CUSTOMER_BALANCE) {
				const movement = await creditBalance(
					internalAdapter,
					adapter,
					{
						customerId: locked.customer_id,
						type: CustomerBalanceTransactionType.CREDIT_NOTE,
						amount: amounts.amount,
						currency: row.currency,
						tax: amounts.tax,
						invoiceId,
						idempotencyKey: `credit_note:${row.id}`,
						description: `Credit note ${number}`,
						metadata: { credit_note_id: addPrefix("credit_notes", row.id) },
					},
					writer,
				);
				if (movement.event) events.push(movement.event);
			} else {
				const created = await internalAdapter.createRefund({
					payment_intent_id: paymentIntent!.id,
					customer_id: locked.customer_id,
					amount: amounts.amount,
					currency: row.currency,
					reason:
						REFUND_REASON_BY_CREDIT_NOTE_REASON[
							request.reason ?? CreditNoteReason.OTHER
						],
					provider: "DARAJA",
					description: `Credit note ${number}`,
					idempotency_key: `credit_note_${row.id}`,
					metadata: {
						credit_note_id: addPrefix("credit_notes", row.id),
						invoice_id: request.invoice_id,
					},
				});
				refund = created;
				row =
					(await ops.update("credit_notes", [{ field: "id", value: row.id }], {
						refund_id: stripPrefix(created.id),
					})) ?? row;
				events.push(
					await internalAdapter.createEvent({
						type: EventsEnum.REFUND_CREATED,
						data: { refund: created },
						object_type: "refund",
						object_id: created.id,
						api_version: writer.apiVersion,
						request_id: writer.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_CREATED,
							created.id,
						),
					}),
				);
				await audit(
					internalAdapter,
					writer,
					AuditAction.CREATE,
					"refund",
					created.id,
					{ after: created },
				);
			}

			const creditNote = creditNoteResponse(row);
			const invoice = await internalAdapter.findInvoiceById(invoiceId);
			if (!invoice) throw new Error(`Invoice ${invoiceId} not found`);
			const paidByCredit =
				request.outcome === CreditNoteOutcome.REDUCE_AMOUNT_DUE &&
				invoice.status === InvoiceStatus.PAID;
			if (paidByCredit) {
				events.push(
					await internalAdapter.createEvent({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice },
						object_type: "invoice",
						object_id: invoiceId,
						api_version: writer.apiVersion,
						request_id: writer.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_PAID,
							invoiceId,
						),
					}),
				);
			}
			const restored = paidByCredit
				? await restoreSubscriptionAfterPayment(internalAdapter, invoice, {
						apiVersion: writer.apiVersion,
						requestId: writer.requestId ?? "",
					})
				: null;
			events.unshift(
				await internalAdapter.createEvent({
					type: EventsEnum.CREDIT_NOTE_CREATED,
					data: { credit_note: creditNote, invoice },
					object_type: "credit_note",
					object_id: row.id,
					api_version: writer.apiVersion,
					request_id: writer.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.CREDIT_NOTE_CREATED,
						creditNote.id,
					),
				}),
			);
			await audit(
				internalAdapter,
				writer,
				AuditAction.CREATE,
				"credit_note",
				creditNote.id,
				{ after: creditNote },
			);
			return { creditNote, invoice, refund, events, restored };
		},
		{ requireTransaction: true },
	);

const VOIDABLE_CREDIT_NOTE_STATUSES = creditNoteLifecycle.sources({
	type: "VOID",
});

const notVoidable = (creditNote: DbCreditNote, why: string) =>
	new ApiError(
		`Credit note ${addPrefix("credit_notes", creditNote.id)} cannot be voided: ${why}`,
		"CREDIT_NOTE_NOT_VOIDABLE",
		409,
		{ status: creditNote.status, outcome: creditNote.outcome },
	);

export const voidCreditNote = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	creditNoteId: string,
	writer: CreditNoteWriter,
): Promise<CreditNoteChange> =>
	runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const id = stripPrefix(creditNoteId);
			const found = await ops.findOne("credit_notes", [
				{ field: "id", value: id },
			]);
			if (!found) {
				throw new ApiError(
					`No credit note found with id: '${creditNoteId}'`,
					"CREDIT_NOTE_NOT_FOUND",
					404,
				);
			}
			const { invoice: locked } = await lockInvoiceForBalance(
				internalAdapter,
				adapter,
				found.invoice_id,
			);
			const existing = await ops.findOne("credit_notes", [
				{ field: "id", value: id },
			]);
			if (!existing) {
				throw notVoidable(found, "it is already void.");
			}
			// SAFETY: credit_notes.status is persisted only from CreditNoteStatus enum values.
			const existingStatus = existing.status as CreditNoteStatus;
			if (!VOIDABLE_CREDIT_NOTE_STATUSES.includes(existingStatus)) {
				throw notVoidable(found, "it is already void.");
			}
			if (existing.outcome === CreditNoteOutcome.REFUND) {
				throw notVoidable(existing, "its refund was already created.");
			}

			const events: EventResponse[] = [];
			if (existing.outcome === CreditNoteOutcome.REDUCE_AMOUNT_DUE) {
				if (locked.status !== InvoiceStatus.OPEN) {
					throw notVoidable(existing, `its invoice is ${locked.status}.`);
				}
				await assertNoPaymentInProgress(adapter, locked.id);
				const restored = await changeAmountCredited(
					adapter,
					locked,
					-existing.amount,
					-existing.tax,
					writer.paymentRegistry,
				);
				if (!restored) {
					throw notVoidable(existing, "its invoice changed during the void.");
				}
				await postCreditNoteReductionVoided(adapter, {
					id: existing.id,
					amount: existing.amount,
					tax: existing.tax,
					currency: existing.currency,
					vat_basis: parseVatBasis(locked.vat_basis),
				});
			} else {
				const credited = await getAdapterOperations(adapter).findOne(
					"customer_balance_transactions",
					[
						{ field: "customer_id", value: existing.customer_id },
						{
							field: "idempotency_key",
							value: `credit_note:${existing.id}`,
						},
					],
				);
				let movement: Awaited<ReturnType<typeof debitBalance>>;
				try {
					movement = await debitBalance(
						internalAdapter,
						adapter,
						{
							customerId: existing.customer_id,
							type: CustomerBalanceTransactionType.CREDIT_NOTE_VOID,
							amount: existing.amount,
							currency: existing.currency,
							tax: existing.tax,
							invoiceId: existing.invoice_id,
							idempotencyKey: `credit_note_void:${existing.id}`,
							description: `Credit note ${existing.number} voided`,
							metadata: {
								credit_note_id: addPrefix("credit_notes", existing.id),
							},
							reversesMovementId: credited?.id,
						},
						writer,
					);
				} catch (error) {
					if (
						error instanceof ApiError &&
						error.errorCode === "CUSTOMER_BALANCE_INSUFFICIENT"
					) {
						throw notVoidable(
							existing,
							"the customer balance it added was already spent.",
						);
					}
					throw error;
				}
				if (movement.event) events.push(movement.event);
			}

			const voided = await ops.update(
				"credit_notes",
				[
					{ field: "id", value: id },
					{
						field: "status",
						value: VOIDABLE_CREDIT_NOTE_STATUSES,
						operator: "in",
					},
				],
				{ status: CreditNoteStatus.VOID, voided_at: now() },
			);
			if (!voided) throw notVoidable(existing, "it is already void.");
			const reporting = await hydrateReporting(adapter, "credit_note", id);
			const before = creditNoteResponse(existing, reporting);
			const creditNote = creditNoteResponse(voided, reporting);
			const invoice = await internalAdapter.findInvoiceById(locked.id);
			if (!invoice) throw new Error(`Invoice ${locked.id} not found`);
			events.unshift(
				await internalAdapter.createEvent({
					type: EventsEnum.CREDIT_NOTE_VOIDED,
					data: { credit_note: creditNote, invoice },
					object_type: "credit_note",
					object_id: id,
					api_version: writer.apiVersion,
					request_id: writer.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.CREDIT_NOTE_VOIDED,
						creditNote.id,
					),
				}),
			);
			await audit(
				internalAdapter,
				writer,
				AuditAction.UPDATE,
				"credit_note",
				creditNote.id,
				{ before, after: creditNote },
			);
			return { creditNote, invoice, refund: null, events, restored: null };
		},
		{ requireTransaction: true },
	);
