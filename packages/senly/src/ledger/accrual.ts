import type { Currency, Money } from "@senly/shared";
import {
	addMoney,
	applyRatio,
	currencyExponent,
	LedgerAccount,
	LedgerDirection,
	money,
	parseCurrency,
	RefundStatus,
	subtractMoney,
	sumMoney,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { INVOICE_ROUNDING_DESCRIPTION } from "@/core/db/adapters/internal/adapter-constants";
import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

import { LedgerGroupInvalidError } from "./ledger-error";
import {
	type LedgerGroup,
	type LedgerLeg,
	postLedgerGroup,
} from "./ledger-writer";
import {
	creditNoteReducedPosting,
	creditNoteReductionVoidedPosting,
	creditNoteVatAdjustmentPosting,
	invoiceFinalizedPosting,
	invoiceVoidedPosting,
	revenueRecognizedPosting,
	vatBadDebtReliefPosting,
} from "./postings";
import type { VatBasis } from "./tax-allocation";

type LedgerAdapter = DBAdapter | DBTransactionAdapter;

export type DeferredScope = { invoiceId: string } | { subscriptionId: string };

const DAY_MS = 86_400_000;
const MAX_RECOGNITION_MONTHS = 1_200;
const DUE_SLICE_BATCH = 200;
const TAKE_ATTEMPTS = 5;

export const addUtcMonths = (date: Date, months: number): Date => {
	const result = new Date(date.getTime());
	const day = result.getUTCDate();
	result.setUTCDate(1);
	result.setUTCMonth(result.getUTCMonth() + months);
	const lastDay = new Date(
		Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
	).getUTCDate();
	result.setUTCDate(Math.min(day, lastDay));
	return result;
};

export interface RecognitionPart {
	at: Date;
	weight: number;
}

export const recognitionSchedule = (
	start: Date,
	end: Date,
): RecognitionPart[] => {
	const starts: Date[] = [start];
	let closing = addUtcMonths(start, 1);
	for (let month = 1; month < MAX_RECOGNITION_MONTHS; month += 1) {
		closing = addUtcMonths(start, month);
		if (closing.getTime() >= end.getTime() - DAY_MS) break;
		starts.push(closing);
	}
	const wholeMonths = Math.abs(closing.getTime() - end.getTime()) <= DAY_MS;
	return starts.map((at, index) => ({
		at,
		weight: wholeMonths
			? 1
			: Math.max(1, (starts[index + 1] ?? end).getTime() - at.getTime()),
	}));
};

export interface PlannedLine {
	amount: number;
	discount_amount: number;
	currency: Currency;
	period_start: Date | null;
	period_end: Date | null;
	rounding: boolean;
}

export interface RecognitionSlicePlan {
	at: Date;
	amount: number;
	currency: Currency;
}

export interface InvoiceRecognitionPlan {
	receivable: number;
	revenue: number;
	deferred: number;
	rounding: number;
	slices: RecognitionSlicePlan[];
}

const splitRecognitionSchedule = (
	total: Money<Currency>,
	parts: readonly RecognitionPart[],
): Money<Currency>[] => {
	if (parts.length === 0) return [];
	let remaining = total;
	let remainingWeight = parts.reduce((sum, part) => sum + part.weight, 0);
	const amounts: Money<Currency>[] = [];
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index]!;
		const share =
			index === parts.length - 1
				? remaining
				: applyRatio(remaining, part.weight, remainingWeight, "floor");
		amounts.push(share);
		remaining = subtractMoney(remaining, share);
		remainingWeight -= part.weight;
	}
	return amounts;
};

export const planInvoiceRecognition = (
	lines: readonly PlannedLine[],
	finalizedAt: Date,
): InvoiceRecognitionPlan => {
	if (lines.length === 0) {
		return { receivable: 0, revenue: 0, deferred: 0, rounding: 0, slices: [] };
	}
	const currency = lines[0]!.currency;
	let receivable = money(0, currency);
	let rounding = money(0, currency);
	const slices: RecognitionSlicePlan[] = [];
	for (const line of lines) {
		const net = subtractMoney(
			money(line.amount, line.currency),
			money(line.discount_amount, line.currency),
		);
		receivable = addMoney(receivable, net);
		if (line.rounding) {
			rounding = addMoney(rounding, net);
			continue;
		}
		if (
			net.amount <= 0 ||
			!line.period_start ||
			!line.period_end ||
			line.period_end.getTime() <= line.period_start.getTime()
		) {
			continue;
		}
		const parts = recognitionSchedule(line.period_start, line.period_end);
		const amounts = splitRecognitionSchedule(net, parts);
		parts.forEach((part, index) => {
			const share = amounts[index]!;
			if (share.amount > 0 && part.at.getTime() > finalizedAt.getTime()) {
				slices.push({
					at: part.at,
					amount: share.amount,
					currency: share.currency,
				});
			}
		});
	}
	if (receivable.amount <= 0) {
		return { receivable: 0, revenue: 0, deferred: 0, rounding: 0, slices: [] };
	}
	const sales = subtractMoney(receivable, rounding);
	let deferred = sumMoney(
		currency,
		slices.map((slice) => money(slice.amount, slice.currency)),
	);
	let excess = subtractMoney(deferred, sales);
	for (
		let index = slices.length - 1;
		excess.amount > 0 && index >= 0;
		index -= 1
	) {
		const slice = slices[index]!;
		const take = money(Math.min(slice.amount, excess.amount), currency);
		slice.amount = subtractMoney(
			money(slice.amount, slice.currency),
			take,
		).amount;
		excess = subtractMoney(excess, take);
	}
	const kept = slices.filter((slice) => slice.amount > 0);
	deferred = sumMoney(
		currency,
		kept.map((slice) => money(slice.amount, slice.currency)),
	);
	return {
		receivable: receivable.amount,
		revenue: subtractMoney(sales, deferred).amount,
		deferred: deferred.amount,
		rounding: rounding.amount,
		slices: kept,
	};
};

export const postInvoiceFinalized = async (
	adapter: LedgerAdapter,
	invoice: {
		id: string;
		currency: Currency;
		subscription_id: string | null;
		tax?: number;
		vat_basis?: VatBasis | null;
	},
	finalizedAt: Date,
): Promise<void> => {
	const ops = getAdapterOperations(adapter);
	const lines = await ops.findAll("invoice_line_items", [
		{ field: "invoice_id", value: invoice.id },
	]);
	const wholeUnit = 10 ** currencyExponent(invoice.currency);
	const plannedLines = lines.map((line) => {
		const lineCurrency = parseCurrency(line.currency);
		if (lineCurrency !== invoice.currency) {
			throw new LedgerGroupInvalidError(
				`Invoice ${invoice.id} line item currency ${lineCurrency} does not match invoice currency ${invoice.currency}.`,
				{ sourceType: "invoice", sourceId: invoice.id },
			);
		}
		return {
			amount: exactInteger(line.amount),
			discount_amount: exactInteger(line.discount_amount),
			currency: lineCurrency,
			period_start: line.period_start ?? null,
			period_end: line.period_end ?? null,
			rounding:
				line.description === INVOICE_ROUNDING_DESCRIPTION &&
				line.price_id == null &&
				Math.abs(exactInteger(line.amount)) < wholeUnit,
		};
	});
	const plan = planInvoiceRecognition(plannedLines, finalizedAt);
	const tax =
		invoice.vat_basis === "accrual"
			? Math.max(0, exactInteger(invoice.tax ?? 0))
			: 0;
	if (plan.receivable + tax <= 0) return;
	for (const slice of plan.slices) {
		await ops.create("revenue_recognition_slices", {
			invoice_id: invoice.id,
			subscription_id: invoice.subscription_id,
			recognize_at: slice.at,
			currency: slice.currency,
			amount: slice.amount,
			recognized_at: null,
		});
	}
	const posting = invoiceFinalizedPosting({
		receivable: plan.receivable + tax,
		revenue: plan.revenue,
		deferred: plan.deferred,
		rounding: plan.rounding,
		tax,
		currency: invoice.currency,
		sourceId: invoice.id,
	});
	posting.createdAt = finalizedAt;
	await postLedgerGroup(adapter, posting);
};

const scopeWhere = (scope: DeferredScope) =>
	"invoiceId" in scope
		? [{ field: "invoice_id", value: scope.invoiceId }]
		: [{ field: "subscription_id", value: scope.subscriptionId }];

const takeDeferred = async (
	adapter: LedgerAdapter,
	scope: DeferredScope,
	wanted: number,
	currency: Currency,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	let taken = 0;
	for (let attempt = 0; attempt < TAKE_ATTEMPTS; attempt += 1) {
		const slices = await ops.findAll("revenue_recognition_slices", [
			...scopeWhere(scope),
			{ field: "currency", value: currency },
			{ field: "recognized_at", value: null },
			{ field: "amount", value: 0, operator: "gt" },
		]);
		slices.sort((a, b) => b.recognize_at.getTime() - a.recognize_at.getTime());
		let conflict = false;
		for (const slice of slices) {
			if (taken >= wanted) break;
			const take = Math.min(exactInteger(slice.amount), wanted - taken);
			const claimed = await ops.update(
				"revenue_recognition_slices",
				[
					{ field: "id", value: slice.id },
					{ field: "recognized_at", value: null },
					{ field: "amount", value: exactInteger(slice.amount) },
				],
				{ amount: exactInteger(slice.amount) - take },
			);
			if (claimed) {
				taken += take;
			} else {
				conflict = true;
			}
		}
		if (taken >= wanted || !conflict) return taken;
	}
	return taken;
};

export const withDeferredFirst = async (
	adapter: LedgerAdapter,
	scope: DeferredScope | null,
	group: LedgerGroup,
): Promise<LedgerGroup> => {
	if (!scope) return group;
	const revenueLeg = group.legs.find(
		(leg) =>
			leg.account === LedgerAccount.REVENUE &&
			leg.direction === LedgerDirection.DEBIT,
	);
	if (!revenueLeg) return group;
	const taken = await takeDeferred(
		adapter,
		scope,
		revenueLeg.amount,
		revenueLeg.currency,
	);
	if (taken === 0) return group;
	const legs = group.legs.flatMap((leg) => {
		if (leg !== revenueLeg) return [leg];
		const split: LedgerLeg[] = [
			{
				account: LedgerAccount.DEFERRED_REVENUE,
				direction: LedgerDirection.DEBIT,
				amount: taken,
				currency: revenueLeg.currency,
			},
		];
		if (revenueLeg.amount > taken) {
			split.push({ ...revenueLeg, amount: revenueLeg.amount - taken });
		}
		return split;
	});
	return { ...group, legs };
};

export const recognizeDueRevenue = async (
	adapter: DBAdapter,
	asOf: Date,
	limit = DUE_SLICE_BATCH,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const due = await ops.findMany(
		"revenue_recognition_slices",
		[
			{ field: "recognized_at", value: null },
			{ field: "recognize_at", value: asOf, operator: "lte" },
			{ field: "amount", value: 0, operator: "gt" },
		],
		{ limit, sortBy: { field: "recognize_at", direction: "asc" } },
	);
	const byCurrency = new Map<Currency, typeof due>();
	for (const slice of due) {
		const currency = parseCurrency(slice.currency);
		const bucket = byCurrency.get(currency);
		if (bucket) bucket.push(slice);
		else byCurrency.set(currency, [slice]);
	}
	let recognized = 0;
	for (const currency of [...byCurrency.keys()].sort()) {
		const slices = byCurrency.get(currency)!;
		const count = await runWithTransaction(
			adapter,
			async () => {
				const claimed: typeof slices = [];
				for (const slice of slices) {
					const updated = await ops.update(
						"revenue_recognition_slices",
						[
							{ field: "id", value: slice.id },
							{ field: "recognized_at", value: null },
							{ field: "amount", value: exactInteger(slice.amount) },
						],
						{ recognized_at: asOf },
					);
					if (updated) claimed.push(slice);
				}
				if (claimed.length === 0) return 0;
				const total = sumMoney(
					currency,
					claimed.map((slice) =>
						money(exactInteger(slice.amount), parseCurrency(slice.currency)),
					),
				);
				const sourceId =
					claimed.length === 1
						? claimed[0]!.id
						: `${asOf.toISOString()}:${currency}:${claimed[0]!.id}`;
				await postLedgerGroup(
					adapter,
					revenueRecognizedPosting({
						amount: total.amount,
						currency,
						sourceId,
					}),
				);
				return claimed.length;
			},
			{ requireTransaction: true },
		);
		recognized += count;
	}
	return recognized;
};

const sumReceivable = async (
	adapter: LedgerAdapter,
	sourceType: string,
	sourceIds: string[],
): Promise<number> => {
	if (sourceIds.length === 0) return 0;
	const sums = await getAdapterOperations(adapter).sumBy(
		"ledger_entries",
		"direction",
		"amount",
		[
			{ field: "account", value: LedgerAccount.CUSTOMER_RECEIVABLE },
			{ field: "source_type", value: sourceType },
			{ field: "source_id", value: sourceIds, operator: "in" },
		],
	);
	const total = (direction: LedgerDirection) =>
		exactInteger(sums.find((group) => group.key === direction)?.sum ?? 0);
	return total(LedgerDirection.DEBIT) - total(LedgerDirection.CREDIT);
};

const sumVatPayable = async (
	adapter: LedgerAdapter,
	sourceType: string,
	sourceIds: string[],
): Promise<number> => {
	if (sourceIds.length === 0) return 0;
	const sums = await getAdapterOperations(adapter).sumBy(
		"ledger_entries",
		"direction",
		"amount",
		[
			{ field: "account", value: LedgerAccount.VAT_PAYABLE },
			{ field: "source_type", value: sourceType },
			{ field: "source_id", value: sourceIds, operator: "in" },
		],
	);
	const total = (direction: LedgerDirection) =>
		exactInteger(sums.find((group) => group.key === direction)?.sum ?? 0);
	return total(LedgerDirection.CREDIT) - total(LedgerDirection.DEBIT);
};

export const invoiceOutstandingVat = async (
	adapter: LedgerAdapter,
	invoiceId: string,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const [payments, movements, creditNotes] = await Promise.all([
		ops.findAll("payment_intents", [{ field: "invoice_id", value: invoiceId }]),
		ops.findAll("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
		]),
		ops.findAll("credit_notes", [{ field: "invoice_id", value: invoiceId }]),
	]);
	const ids = (rows: ReadonlyArray<{ id?: string }>) =>
		rows.map((row) => String(row.id));
	const parts = await Promise.all([
		sumVatPayable(adapter, "invoice", [invoiceId]),
		sumVatPayable(adapter, "invoice_tax_point", [invoiceId]),
		sumVatPayable(adapter, "invoice_void", [invoiceId]),
		sumVatPayable(adapter, "vat_bad_debt_relief", [invoiceId]),
		sumVatPayable(adapter, "payment_intent", ids(payments)),
		sumVatPayable(adapter, "customer_balance_transaction", ids(movements)),
		sumVatPayable(
			adapter,
			"credit_note",
			creditNotes.flatMap((note) => [note.id, `${note.id}:void`]),
		),
	]);
	return parts.reduce((sum, part) => exactInteger(sum + part), 0);
};

export const invoiceReceivable = async (
	adapter: LedgerAdapter,
	invoiceId: string,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const [payments, movements, creditNotes] = await Promise.all([
		ops.findAll("payment_intents", [{ field: "invoice_id", value: invoiceId }]),
		ops.findAll("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
		]),
		ops.findAll("credit_notes", [{ field: "invoice_id", value: invoiceId }]),
	]);
	const ids = (rows: ReadonlyArray<{ id?: string }>) =>
		rows.map((row) => String(row.id));
	const parts = await Promise.all([
		sumReceivable(adapter, "invoice", [invoiceId]),
		sumReceivable(adapter, "vat_bad_debt_relief", [invoiceId]),
		sumReceivable(adapter, "payment_intent", ids(payments)),
		sumReceivable(adapter, "customer_balance_transaction", ids(movements)),
		sumReceivable(
			adapter,
			"credit_note",
			creditNotes.flatMap((note) => [note.id, `${note.id}:void`]),
		),
	]);
	return parts.reduce((sum, part) => exactInteger(sum + part), 0);
};

const outstandingRounding = async (
	adapter: LedgerAdapter,
	invoiceId: string,
	refundIds: readonly string[],
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const [creditNotes, movements] = await Promise.all([
		ops.findAll("credit_notes", [{ field: "invoice_id", value: invoiceId }]),
		ops.findAll("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
		]),
	]);
	const sums = await ops.sumBy("ledger_entries", "direction", "amount", [
		{ field: "account", value: LedgerAccount.ROUNDING_DIFFERENCES },
		{
			field: "source_id",
			value: [
				invoiceId,
				...creditNotes.flatMap((note) => [note.id, `${note.id}:void`]),
				...movements.map((movement) => movement.id),
				...refundIds,
			],
			operator: "in",
		},
	]);
	const total = (direction: LedgerDirection) =>
		exactInteger(sums.find((group) => group.key === direction)?.sum ?? 0);
	return total(LedgerDirection.CREDIT) - total(LedgerDirection.DEBIT);
};

const invoiceRefunds = async (adapter: LedgerAdapter, invoiceId: string) => {
	const ops = getAdapterOperations(adapter);
	const intents = await ops.findAll("payment_intents", [
		{ field: "invoice_id", value: invoiceId },
	]);
	return intents.length === 0
		? []
		: ops.findAll("refunds", [
				{
					field: "payment_intent_id",
					value: intents.map((intent) => intent.id),
					operator: "in",
				},
			]);
};

export const withRoundingReturned = async (
	adapter: LedgerAdapter,
	invoiceId: string,
	group: LedgerGroup,
	currentRefundId: string | null = null,
): Promise<LedgerGroup> => {
	const revenueLeg = group.legs.find(
		(leg) =>
			leg.account === LedgerAccount.REVENUE &&
			leg.direction === LedgerDirection.DEBIT,
	);
	if (!revenueLeg) return group;
	const ops = getAdapterOperations(adapter);
	const invoice = await ops.findOne("invoices", [
		{ field: "id", value: invoiceId },
	]);
	if (!invoice) return group;
	const [creditNotes, refunds] = await Promise.all([
		ops.findAll("credit_notes", [
			{ field: "invoice_id", value: invoiceId },
			{ field: "voided_at", value: null },
		]),
		invoiceRefunds(adapter, invoiceId),
	]);
	const creditNoteRefunds = new Set(
		creditNotes.flatMap((note) => (note.refund_id ? [note.refund_id] : [])),
	);
	const refunded = refunds
		.filter(
			(refund) =>
				!creditNoteRefunds.has(refund.id) &&
				(refund.id === currentRefundId ||
					refund.status === RefundStatus.SUCCEEDED),
		)
		.reduce(
			(sum, refund) => exactInteger(sum + exactInteger(refund.amount)),
			0,
		);
	const credited = creditNotes.reduce(
		(sum, note) => exactInteger(sum + exactInteger(note.amount)),
		0,
	);
	if (exactInteger(credited + refunded) < exactInteger(invoice.total))
		return group;
	const rounding = await outstandingRounding(
		adapter,
		invoiceId,
		refunds.map((refund) => refund.id),
	);
	if (rounding === 0 || rounding >= revenueLeg.amount) return group;
	const legs = group.legs.flatMap((leg): LedgerLeg[] =>
		leg === revenueLeg
			? [
					{ ...leg, amount: leg.amount - rounding },
					{
						account: LedgerAccount.ROUNDING_DIFFERENCES,
						direction:
							rounding > 0 ? LedgerDirection.DEBIT : LedgerDirection.CREDIT,
						amount: Math.abs(rounding),
						currency: leg.currency,
					},
				]
			: [leg],
	);
	return { ...group, legs };
};

export const postInvoiceVoided = async (
	adapter: LedgerAdapter,
	invoice: { id: string; currency: Currency; vat_basis?: VatBasis | null },
): Promise<void> => {
	const ops = getAdapterOperations(adapter);
	const finalized = await ops.count("ledger_entries", [
		{ field: "source_type", value: "invoice" },
		{ field: "source_id", value: invoice.id },
	]);
	if (finalized === 0) return;
	const remaining = await invoiceReceivable(adapter, invoice.id);
	const tax =
		invoice.vat_basis === "accrual"
			? Math.max(0, await invoiceOutstandingVat(adapter, invoice.id))
			: 0;
	if (remaining <= 0 && tax <= 0) return;
	const rounding = await outstandingRounding(
		adapter,
		invoice.id,
		(await invoiceRefunds(adapter, invoice.id)).map((refund) => refund.id),
	);
	await postLedgerGroup(
		adapter,
		await withDeferredFirst(
			adapter,
			{ invoiceId: invoice.id },
			invoiceVoidedPosting({
				amount: Math.max(0, remaining),
				rounding,
				tax,
				currency: invoice.currency,
				sourceId: invoice.id,
			}),
		),
	);
};

export const postCreditNoteReduction = async (
	adapter: LedgerAdapter,
	creditNote: {
		id: string;
		invoice_id: string;
		amount: number;
		tax: number;
		currency: Currency;
		vat_basis?: VatBasis | null;
	},
): Promise<void> => {
	const isAccrual = creditNote.vat_basis === "accrual";
	const vat = isAccrual ? creditNote.tax : 0;
	const amount = isAccrual
		? creditNote.amount
		: creditNote.amount - creditNote.tax;
	if (amount <= 0) return;
	await postLedgerGroup(
		adapter,
		await withDeferredFirst(
			adapter,
			{ invoiceId: creditNote.invoice_id },
			await withRoundingReturned(
				adapter,
				creditNote.invoice_id,
				creditNoteReducedPosting({
					amount,
					tax: vat,
					currency: creditNote.currency,
					sourceId: creditNote.id,
				}),
			),
		),
	);
};

export const postCreditNoteVatAdjustment = async (
	adapter: LedgerAdapter,
	creditNote: {
		id: string;
		invoice_id: string;
		tax: number;
		currency: Currency;
	},
): Promise<void> => {
	if (creditNote.tax <= 0) return;
	const outstandingVat = await invoiceOutstandingVat(
		adapter,
		creditNote.invoice_id,
	);
	const amount = Math.min(creditNote.tax, Math.max(0, outstandingVat));
	if (amount <= 0) return;
	await postLedgerGroup(
		adapter,
		creditNoteVatAdjustmentPosting({
			amount,
			currency: creditNote.currency,
			sourceId: creditNote.id,
		}),
	);
};

export const postVatBadDebtRelief = async (
	adapter: LedgerAdapter,
	relief: {
		invoiceId: string;
		amount: number;
		currency: Currency;
		createdAt?: Date;
	},
): Promise<void> => {
	const posting = vatBadDebtReliefPosting({
		amount: relief.amount,
		currency: relief.currency,
		sourceId: relief.invoiceId,
	});
	if (relief.createdAt) {
		posting.createdAt = relief.createdAt;
	}
	await postLedgerGroup(adapter, posting);
};

export const withRoundingRestored = async (
	adapter: LedgerAdapter,
	originalSourceId: string,
	group: LedgerGroup,
): Promise<LedgerGroup> => {
	const revenueLeg = group.legs.find(
		(leg) =>
			leg.account === LedgerAccount.REVENUE &&
			leg.direction === LedgerDirection.CREDIT,
	);
	if (!revenueLeg) return group;
	const sums = await getAdapterOperations(adapter).sumBy(
		"ledger_entries",
		"direction",
		"amount",
		[
			{ field: "account", value: LedgerAccount.ROUNDING_DIFFERENCES },
			{ field: "source_id", value: originalSourceId },
		],
	);
	const total = (direction: LedgerDirection) =>
		exactInteger(sums.find((sum) => sum.key === direction)?.sum ?? 0);
	const returned = total(LedgerDirection.DEBIT) - total(LedgerDirection.CREDIT);
	if (returned === 0 || returned >= revenueLeg.amount) return group;
	const legs = group.legs.flatMap((leg): LedgerLeg[] =>
		leg === revenueLeg
			? [
					{ ...leg, amount: leg.amount - returned },
					{
						account: LedgerAccount.ROUNDING_DIFFERENCES,
						direction:
							returned > 0 ? LedgerDirection.CREDIT : LedgerDirection.DEBIT,
						amount: Math.abs(returned),
						currency: leg.currency,
					},
				]
			: [leg],
	);
	return { ...group, legs };
};

export const postCreditNoteReductionVoided = async (
	adapter: LedgerAdapter,
	creditNote: {
		id: string;
		amount: number;
		tax: number;
		currency: Currency;
		vat_basis?: VatBasis | null;
	},
): Promise<void> => {
	const isAccrual = creditNote.vat_basis === "accrual";
	const vat = isAccrual ? creditNote.tax : 0;
	const amount = isAccrual
		? creditNote.amount
		: creditNote.amount - creditNote.tax;
	if (amount <= 0) return;
	await postLedgerGroup(
		adapter,
		await withRoundingRestored(
			adapter,
			creditNote.id,
			creditNoteReductionVoidedPosting({
				amount,
				tax: vat,
				currency: creditNote.currency,
				sourceId: `${creditNote.id}:void`,
			}),
		),
	);
};
