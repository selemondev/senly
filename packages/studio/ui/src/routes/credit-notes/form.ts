import {
	CREDIT_NOTE_LINES_MAX,
	CREDIT_NOTE_MEMO_MAX,
} from "../../../../src/lanes/domain/contract";
import type {
	CreditNoteCreateInput,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteSummary,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import {
	AMOUNT_TOO_LARGE,
	INTEGER_MAX,
	toMinorUnits,
} from "../prices/price-form";

export type CreditNoteMode = "amount" | "lines";

export type CreditNoteFormValues = {
	outcome: CreditNoteOutcome;
	mode: CreditNoteMode;
	amount: string;
	lines: Readonly<Record<string, string>>;
	reason: CreditNoteReason;
	memo: string;
};

export type CreditNoteFormErrors = {
	amount?: string;
	lines?: Readonly<Record<string, string>>;
	linesTotal?: string;
	memo?: string;
};

export type CreditableLine = {
	id: string;
	description: string;
	remaining: number;
};

export const emptyCreditNoteForm = (
	outcome: CreditNoteOutcome,
): CreditNoteFormValues => ({
	outcome,
	mode: "amount",
	amount: "",
	lines: {},
	reason: "OTHER",
	memo: "",
});

export const creditNoteFormDirty = (
	values: CreditNoteFormValues,
	defaultOutcome: CreditNoteOutcome,
): boolean =>
	values.mode !== "amount" ||
	values.reason !== "OTHER" ||
	values.outcome !== defaultOutcome ||
	values.amount.trim() !== "" ||
	Object.values(values.lines).some((amount) => amount.trim() !== "") ||
	values.memo.trim() !== "";

export const creditableLines = (
	lines: readonly InvoiceLine[],
	notes: readonly CreditNoteSummary[],
): CreditableLine[] => {
	const credited = new Map<string, number>();
	for (const note of notes) {
		if (note.status !== "ISSUED") continue;
		for (const line of note.lines) {
			credited.set(
				line.invoiceLineId,
				(credited.get(line.invoiceLineId) ?? 0) + line.amount,
			);
		}
	}
	return lines.map((line) => ({
		id: line.id,
		description: line.description,
		remaining: Math.max(
			0,
			line.amount -
				line.discountAmount +
				line.taxAmount -
				(credited.get(line.id) ?? 0),
		),
	}));
};

export const creditLeft = (
	invoice: Pick<InvoiceFull, "status" | "total" | "amountDue" | "amountPaid">,
	notes: readonly CreditNoteSummary[],
): number => {
	let credited = 0;
	let creditedAfterPayment = 0;
	for (const note of notes) {
		if (note.status !== "ISSUED") continue;
		credited += note.amount;
		if (note.outcome !== "REDUCE_AMOUNT_DUE")
			creditedAfterPayment += note.amount;
	}
	const collectable =
		invoice.status === "OPEN"
			? invoice.amountDue
			: invoice.amountPaid - creditedAfterPayment;
	return Math.max(0, Math.min(invoice.total - credited, collectable));
};

const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const AMOUNT_ZERO = "Enter an amount above 0";
const LINE_REQUIRED = "Enter an amount on at least one line";
const MEMO_TOO_LONG = `Use ${CREDIT_NOTE_MEMO_MAX} characters or fewer`;

const amountError = (
	text: string,
	cap: number | null,
	currency: string,
): { error: string } | { minor: number } => {
	const minor = toMinorUnits(text);
	if (text.startsWith("-") || minor === 0) return { error: AMOUNT_ZERO };
	if (minor === null) return { error: AMOUNT_FORMAT };
	if (minor > INTEGER_MAX) return { error: AMOUNT_TOO_LARGE };
	if (cap !== null && minor > cap) {
		return { error: `Enter at most ${formatMoney(cap, currency)}` };
	}
	return { minor };
};

export type CreditNoteDraft = Omit<
	CreditNoteCreateInput,
	"invoiceId" | "idempotencyKey"
>;

export type CreditNoteVerdict =
	| { state: "invalid"; errors: CreditNoteFormErrors }
	| { state: "ready"; input: CreditNoteDraft };

export const validateCreditNote = (
	values: CreditNoteFormValues,
	{
		left,
		lines,
		currency,
	}: {
		left: number | null;
		lines: readonly CreditableLine[];
		currency: string;
	},
): CreditNoteVerdict => {
	const errors: CreditNoteFormErrors = {};
	const memo = values.memo.trim();
	if (memo.length > CREDIT_NOTE_MEMO_MAX) errors.memo = MEMO_TOO_LONG;

	let amount: number | undefined;
	let credited: Array<{ invoiceLineId: string; amount: number }> | undefined;
	if (values.mode === "amount") {
		const text = values.amount.trim();
		if (text === "") {
			errors.amount = AMOUNT_REQUIRED;
		} else {
			const verdict = amountError(text, left, currency);
			if ("error" in verdict) errors.amount = verdict.error;
			else amount = verdict.minor;
		}
	} else {
		const lineErrors: Record<string, string> = {};
		const entered: Array<{ invoiceLineId: string; amount: number }> = [];
		for (const line of lines) {
			if (line.remaining === 0) continue;
			const text = (values.lines[line.id] ?? "").trim();
			if (text === "") continue;
			const verdict = amountError(text, line.remaining, currency);
			if ("error" in verdict) lineErrors[line.id] = verdict.error;
			else entered.push({ invoiceLineId: line.id, amount: verdict.minor });
		}
		if (Object.keys(lineErrors).length > 0) {
			errors.lines = lineErrors;
		} else if (entered.length === 0) {
			errors.linesTotal = LINE_REQUIRED;
		} else if (entered.length > CREDIT_NOTE_LINES_MAX) {
			errors.linesTotal = `Credit at most ${CREDIT_NOTE_LINES_MAX} lines at once`;
		} else if (
			left !== null &&
			entered.reduce((total, line) => total + line.amount, 0) > left
		) {
			errors.linesTotal = `Credit at most ${formatMoney(left, currency)} in total`;
		} else {
			credited = entered;
		}
	}

	if (
		errors.amount !== undefined ||
		errors.lines !== undefined ||
		errors.linesTotal !== undefined ||
		errors.memo !== undefined
	) {
		return { state: "invalid", errors };
	}
	const input: CreditNoteDraft =
		credited === undefined
			? { amount, outcome: values.outcome, reason: values.reason }
			: { lines: credited, outcome: values.outcome, reason: values.reason };
	if (memo !== "") input.memo = memo;
	return { state: "ready", input };
};
