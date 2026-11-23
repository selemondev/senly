import type { CurrencyCode } from "@senly/shared";
import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

import {
	type LedgerGroup,
	type LedgerLeg,
	postLedgerGroup,
} from "./ledger-writer";
import {
	creditNoteReducedPosting,
	creditNoteReductionVoidedPosting,
	invoiceFinalizedPosting,
	invoiceVoidedPosting,
	revenueRecognizedPosting,
} from "./postings";
import { largestRemainderSplit } from "./tax-allocation";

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
	period_start: Date | null;
	period_end: Date | null;
}

export interface RecognitionSlicePlan {
	at: Date;
	amount: number;
}

export interface InvoiceRecognitionPlan {
	receivable: number;
	revenue: number;
	deferred: number;
	slices: RecognitionSlicePlan[];
}

export const planInvoiceRecognition = (
	lines: readonly PlannedLine[],
	finalizedAt: Date,
): InvoiceRecognitionPlan => {
	let receivable = 0;
	const slices: RecognitionSlicePlan[] = [];
	for (const line of lines) {
		const net = line.amount - line.discount_amount;
		receivable += net;
		if (
			net <= 0 ||
			!line.period_start ||
			!line.period_end ||
			line.period_end.getTime() <= line.period_start.getTime()
		) {
			continue;
		}
		const parts = recognitionSchedule(line.period_start, line.period_end);
		const amounts = largestRemainderSplit(
			net,
			parts.map((part) => part.weight),
		);
		parts.forEach((part, index) => {
			const amount = amounts[index]!;
			if (amount > 0 && part.at.getTime() > finalizedAt.getTime()) {
				slices.push({ at: part.at, amount });
			}
		});
	}
	if (receivable <= 0) {
		return { receivable: 0, revenue: 0, deferred: 0, slices: [] };
	}
	let deferred = slices.reduce((sum, slice) => sum + slice.amount, 0);
	let excess = deferred - receivable;
	for (let index = slices.length - 1; excess > 0 && index >= 0; index -= 1) {
		const take = Math.min(slices[index]!.amount, excess);
		slices[index]!.amount -= take;
		excess -= take;
	}
	const kept = slices.filter((slice) => slice.amount > 0);
	deferred = kept.reduce((sum, slice) => sum + slice.amount, 0);
	return {
		receivable,
		revenue: receivable - deferred,
		deferred,
		slices: kept,
	};
};

export const postInvoiceFinalized = async (
	adapter: LedgerAdapter,
	invoice: {
		id: string;
		currency: CurrencyCode;
		subscription_id: string | null;
	},
	finalizedAt: Date,
): Promise<void> => {
	const ops = getAdapterOperations(adapter);
	const lines = await ops.findAll("invoice_line_items", [
		{ field: "invoice_id", value: invoice.id },
	]);
	const plan = planInvoiceRecognition(
		lines.map((line) => ({
			amount: Number(line.amount),
			discount_amount: Number(line.discount_amount),
			period_start: line.period_start ?? null,
			period_end: line.period_end ?? null,
		})),
		finalizedAt,
	);
	if (plan.receivable <= 0) return;
	for (const slice of plan.slices) {
		await ops.create("revenue_recognition_slices", {
			invoice_id: invoice.id,
			subscription_id: invoice.subscription_id,
			recognize_at: slice.at,
			amount: slice.amount,
			recognized_at: null,
		});
	}
	await postLedgerGroup(
		adapter,
		invoiceFinalizedPosting({
			receivable: plan.receivable,
			revenue: plan.revenue,
			deferred: plan.deferred,
			currency: invoice.currency,
			sourceId: invoice.id,
		}),
	);
};

const scopeWhere = (scope: DeferredScope) =>
	"invoiceId" in scope
		? [{ field: "invoice_id", value: scope.invoiceId }]
		: [{ field: "subscription_id", value: scope.subscriptionId }];

const takeDeferred = async (
	adapter: LedgerAdapter,
	scope: DeferredScope,
	wanted: number,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	let taken = 0;
	for (let attempt = 0; attempt < TAKE_ATTEMPTS; attempt += 1) {
		const slices = await ops.findAll("revenue_recognition_slices", [
			...scopeWhere(scope),
			{ field: "recognized_at", value: null },
			{ field: "amount", value: 0, operator: "gt" },
		]);
		slices.sort((a, b) => b.recognize_at.getTime() - a.recognize_at.getTime());
		let conflict = false;
		for (const slice of slices) {
			if (taken >= wanted) break;
			const take = Math.min(Number(slice.amount), wanted - taken);
			const claimed = await ops.update(
				"revenue_recognition_slices",
				[
					{ field: "id", value: slice.id },
					{ field: "recognized_at", value: null },
					{ field: "amount", value: Number(slice.amount) },
				],
				{ amount: Number(slice.amount) - take },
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
	const taken = await takeDeferred(adapter, scope, revenueLeg.amount);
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
	let recognized = 0;
	const currencies = new Map<string, CurrencyCode>();
	const invoiceCurrency = async (invoiceId: string): Promise<CurrencyCode> => {
		const known = currencies.get(invoiceId);
		if (known) return known;
		const invoice = await ops.findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (!invoice) {
			throw new Error(
				`Revenue recognition slice names invoice ${invoiceId}, which does not exist.`,
			);
		}
		currencies.set(invoiceId, invoice.currency);
		return invoice.currency;
	};
	for (const slice of due) {
		const done = await runWithTransaction(
			adapter,
			async () => {
				const claimed = await ops.update(
					"revenue_recognition_slices",
					[
						{ field: "id", value: slice.id },
						{ field: "recognized_at", value: null },
						{ field: "amount", value: Number(slice.amount) },
					],
					{ recognized_at: asOf },
				);
				if (!claimed) return false;
				await postLedgerGroup(
					adapter,
					revenueRecognizedPosting({
						amount: Number(slice.amount),
						currency: await invoiceCurrency(slice.invoice_id),
						sourceId: slice.id,
					}),
				);
				return true;
			},
			{ requireTransaction: true },
		);
		if (done) recognized += 1;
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
		Number(sums.find((group) => group.key === direction)?.sum ?? 0);
	return total(LedgerDirection.DEBIT) - total(LedgerDirection.CREDIT);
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
		sumReceivable(adapter, "payment_intent", ids(payments)),
		sumReceivable(adapter, "customer_balance_transaction", ids(movements)),
		sumReceivable(
			adapter,
			"credit_note",
			creditNotes.flatMap((note) => [note.id, `${note.id}:void`]),
		),
	]);
	return parts.reduce((sum, part) => sum + part, 0);
};

export const postInvoiceVoided = async (
	adapter: LedgerAdapter,
	invoice: { id: string; currency: CurrencyCode },
): Promise<void> => {
	const ops = getAdapterOperations(adapter);
	const finalized = await ops.count("ledger_entries", [
		{ field: "source_type", value: "invoice" },
		{ field: "source_id", value: invoice.id },
	]);
	if (finalized === 0) return;
	const remaining = await invoiceReceivable(adapter, invoice.id);
	if (remaining <= 0) return;
	await postLedgerGroup(
		adapter,
		await withDeferredFirst(
			adapter,
			{ invoiceId: invoice.id },
			invoiceVoidedPosting({
				amount: remaining,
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
		currency: CurrencyCode;
	},
): Promise<void> => {
	const net = creditNote.amount - creditNote.tax;
	if (net <= 0) return;
	await postLedgerGroup(
		adapter,
		await withDeferredFirst(
			adapter,
			{ invoiceId: creditNote.invoice_id },
			creditNoteReducedPosting({
				amount: net,
				currency: creditNote.currency,
				sourceId: creditNote.id,
			}),
		),
	);
};

export const postCreditNoteReductionVoided = async (
	adapter: LedgerAdapter,
	creditNote: {
		id: string;
		amount: number;
		tax: number;
		currency: CurrencyCode;
	},
): Promise<void> => {
	const net = creditNote.amount - creditNote.tax;
	if (net <= 0) return;
	await postLedgerGroup(
		adapter,
		creditNoteReductionVoidedPosting({
			amount: net,
			currency: creditNote.currency,
			sourceId: `${creditNote.id}:void`,
		}),
	);
};
