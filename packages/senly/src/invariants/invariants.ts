import type {
	Invariant,
	LedgerLeg,
	Snapshot,
	StatusTransition,
	Violation,
} from "./types";
import { TERMINAL_STATES } from "./types";

const isNonNegativeInteger = (value: number): boolean =>
	Number.isInteger(value) && value >= 0;

const isPositiveInteger = (value: number): boolean =>
	Number.isInteger(value) && value > 0;

export const conservation: Invariant = {
	id: "I1_CONSERVATION",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const violations: Violation[] = [];
		const groups = new Map<string, LedgerLeg[]>();
		for (const leg of legs) {
			const bucket = groups.get(leg.entryGroupId);
			if (bucket) bucket.push(leg);
			else groups.set(leg.entryGroupId, [leg]);
		}
		for (const [entryGroupId, groupLegs] of groups) {
			if (groupLegs.length < 2) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group has fewer than two legs",
					evidence: { entryGroupId, legCount: groupLegs.length },
				});
			}
			const currencies = new Set(groupLegs.map((leg) => leg.currency));
			if (currencies.size > 1) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group mixes currencies",
					evidence: { entryGroupId, currencies: [...currencies] },
				});
			}
			let debitTotal = 0;
			let creditTotal = 0;
			for (const leg of groupLegs) {
				if (!isPositiveInteger(leg.amount)) {
					violations.push({
						invariant: "I1_CONSERVATION",
						severity: "CRITICAL",
						detail: "ledger leg amount is not a positive integer",
						evidence: { entryGroupId, amount: leg.amount },
					});
				}
				if (leg.direction === "DEBIT") debitTotal += leg.amount;
				else creditTotal += leg.amount;
			}
			if (debitTotal !== creditTotal) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group does not balance (debits !== credits)",
					evidence: { entryGroupId, debitTotal, creditTotal },
				});
			}
		}
		return violations;
	},
};

export const oneToOneSettlement: Invariant = {
	id: "I2_ONE_TO_ONE_SETTLEMENT",
	severity: "CRITICAL",
	check: (snapshot) => {
		const settlements = snapshot.settlements;
		if (!settlements) return [];
		const violations: Violation[] = [];

		const eventSeen = new Set<string>();
		for (const settlement of settlements) {
			if (eventSeen.has(settlement.providerEventId)) {
				violations.push({
					invariant: "I2_ONE_TO_ONE_SETTLEMENT",
					severity: "CRITICAL",
					detail: "provider event applied more than once",
					evidence: { providerEventId: settlement.providerEventId },
				});
			}
			eventSeen.add(settlement.providerEventId);
		}

		const ledgeredPerIntent = new Map<string, number>();
		for (const settlement of settlements) {
			if (settlement.ledgerEntryGroupId === null) continue;
			const count =
				(ledgeredPerIntent.get(settlement.paymentIntentId) ?? 0) + 1;
			ledgeredPerIntent.set(settlement.paymentIntentId, count);
		}
		for (const [paymentIntentId, count] of ledgeredPerIntent) {
			if (count > 1) {
				violations.push({
					invariant: "I2_ONE_TO_ONE_SETTLEMENT",
					severity: "CRITICAL",
					detail: "payment intent settled to a ledger group more than once",
					evidence: { paymentIntentId, settlementCount: count },
				});
			}
		}
		return violations;
	},
};

export const terminalMonotonicity: Invariant = {
	id: "I3_TERMINAL_MONOTONICITY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const transitions = snapshot.transitions;
		if (!transitions) return [];
		const violations: Violation[] = [];

		const byObject = new Map<string, StatusTransition[]>();
		for (const transition of transitions) {
			const key = `${transition.objectType}:${transition.objectId}`;
			const bucket = byObject.get(key);
			if (bucket) bucket.push(transition);
			else byObject.set(key, [transition]);
		}

		for (const [key, objectTransitions] of byObject) {
			const ordered = [...objectTransitions].sort((a, b) => a.seq - b.seq);
			const terminals = TERMINAL_STATES[ordered[0]!.objectType];
			let reachedTerminalAtSeq: number | null = null;
			for (const transition of ordered) {
				if (terminals.has(transition.from)) {
					violations.push({
						invariant: "I3_TERMINAL_MONOTONICITY",
						severity: "CRITICAL",
						detail: "transition originates from a terminal state",
						evidence: { object: key, from: transition.from, to: transition.to },
					});
				}
				if (reachedTerminalAtSeq !== null) {
					violations.push({
						invariant: "I3_TERMINAL_MONOTONICITY",
						severity: "CRITICAL",
						detail: "transition occurs after object reached a terminal state",
						evidence: {
							object: key,
							terminalAtSeq: reachedTerminalAtSeq,
							offendingSeq: transition.seq,
							to: transition.to,
						},
					});
				}
				if (terminals.has(transition.to) && reachedTerminalAtSeq === null) {
					reachedTerminalAtSeq = transition.seq;
				}
			}
		}
		return violations;
	},
};

export const idempotency: Invariant = {
	id: "I4_IDEMPOTENCY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const records = snapshot.idempotency;
		if (!records) return [];
		const violations: Violation[] = [];
		for (const record of records) {
			if (record.effectCount > 1) {
				violations.push({
					invariant: "I4_IDEMPOTENCY",
					severity: "CRITICAL",
					detail: "idempotency key produced more than one effect",
					evidence: {
						scope: record.scope,
						key: record.key,
						effectCount: record.effectCount,
					},
				});
			}
		}
		return violations;
	},
};

export const integerMoney: Invariant = {
	id: "I5_INTEGER_MONEY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const violations: Violation[] = [];
		const flag = (context: Record<string, unknown>, value: number) => {
			if (!isNonNegativeInteger(value)) {
				violations.push({
					invariant: "I5_INTEGER_MONEY",
					severity: "CRITICAL",
					detail: "money value is not a non-negative integer",
					evidence: { ...context, value },
				});
			}
		};
		for (const leg of snapshot.ledgerLegs ?? []) {
			flag({ kind: "ledger_leg", entryGroupId: leg.entryGroupId }, leg.amount);
		}
		for (const pi of snapshot.paymentIntents ?? []) {
			flag({ kind: "payment_intent", id: pi.id }, pi.amount);
		}
		for (const inv of snapshot.invoices ?? []) {
			flag({ kind: "invoice.subtotal", id: inv.id }, inv.subtotal);
			flag({ kind: "invoice.tax", id: inv.id }, inv.tax);
			flag({ kind: "invoice.discount", id: inv.id }, inv.discount);
			flag({ kind: "invoice.total", id: inv.id }, inv.total);
			flag({ kind: "invoice.amountPaid", id: inv.id }, inv.amountPaid);
			flag({ kind: "invoice.amountDue", id: inv.id }, inv.amountDue);
		}
		return violations;
	},
};

export const invoiceArithmetic: Invariant = {
	id: "I6_INVOICE_ARITHMETIC",
	severity: "HIGH",
	check: (snapshot) => {
		const invoices = snapshot.invoices;
		if (!invoices) return [];
		const violations: Violation[] = [];
		for (const inv of invoices) {
			const expectedTotal = inv.subtotal + inv.tax - inv.discount;
			if (inv.total !== expectedTotal) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice total != subtotal + tax - discount",
					evidence: { id: inv.id, total: inv.total, expectedTotal },
				});
			}
			const amountCredited = inv.amountCredited ?? 0;
			if (inv.amountDue !== inv.total - inv.amountPaid - amountCredited) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountDue != total - amountPaid - amountCredited",
					evidence: {
						id: inv.id,
						amountDue: inv.amountDue,
						total: inv.total,
						amountPaid: inv.amountPaid,
						amountCredited,
					},
				});
			}
			if (inv.amountDue < 0) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountDue is negative",
					evidence: { id: inv.id, amountDue: inv.amountDue },
				});
			}
			if (inv.amountPaid < 0 || inv.amountPaid > inv.total) {
				violations.push({
					invariant: "I6_INVOICE_ARITHMETIC",
					severity: "HIGH",
					detail: "invoice amountPaid outside [0, total]",
					evidence: {
						id: inv.id,
						amountPaid: inv.amountPaid,
						total: inv.total,
					},
				});
			}
		}
		return violations;
	},
};

export const benefitNonDoubleIssue: Invariant = {
	id: "I7_BENEFIT_NON_DOUBLE_ISSUE",
	severity: "HIGH",
	check: (snapshot) => {
		const grants = snapshot.benefitGrants;
		if (!grants) return [];
		const violations: Violation[] = [];
		const grantedPerTuple = new Map<string, number>();
		for (const grant of grants) {
			if (grant.status !== "GRANTED") continue;
			const key = `${grant.customerId}:${grant.benefitId}:${grant.sourceType}:${grant.sourceId}`;
			const count = (grantedPerTuple.get(key) ?? 0) + 1;
			grantedPerTuple.set(key, count);
		}
		for (const [key, count] of grantedPerTuple) {
			if (count > 1) {
				violations.push({
					invariant: "I7_BENEFIT_NON_DOUBLE_ISSUE",
					severity: "HIGH",
					detail:
						"benefit granted more than once for the same (customer, benefit, source)",
					evidence: { tuple: key, grantCount: count },
				});
			}
		}
		return violations;
	},
};

const VAT_PAYABLE_ACCOUNT = "VAT_PAYABLE";
const ALLOWED_VAT_DEBIT_SOURCE_TYPES: ReadonlySet<string> = new Set([
	"refund",
	"vat_remittance",
	"customer_balance_transaction",
]);

export const taxLiability: Invariant = {
	id: "I10_TAX_LIABILITY",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const violations: Violation[] = [];
		const byCurrency = new Map<string, { credited: number; debited: number }>();
		for (const leg of legs) {
			if (leg.account !== VAT_PAYABLE_ACCOUNT) continue;
			const totals = byCurrency.get(leg.currency) ?? {
				credited: 0,
				debited: 0,
			};
			byCurrency.set(leg.currency, totals);
			if (leg.direction === "CREDIT") {
				totals.credited += leg.amount;
			} else {
				totals.debited += leg.amount;
				if (!ALLOWED_VAT_DEBIT_SOURCE_TYPES.has(leg.sourceType)) {
					violations.push({
						invariant: "I10_TAX_LIABILITY",
						severity: "CRITICAL",
						detail:
							"VAT_PAYABLE debited by a source that may not reduce tax liability (only a refund, a customer balance transaction or a tax remittance may)",
						evidence: {
							entryGroupId: leg.entryGroupId,
							sourceType: leg.sourceType,
							amount: leg.amount,
						},
					});
				}
			}
		}
		for (const [currency, { credited, debited }] of byCurrency) {
			if (credited - debited >= 0) continue;
			violations.push({
				invariant: "I10_TAX_LIABILITY",
				severity: "CRITICAL",
				detail:
					"VAT_PAYABLE balance is negative (more tax un-booked than was collected)",
				evidence: { currency, credited, debited, balance: credited - debited },
			});
		}
		return violations;
	},
};

const PAYOUT_PORT_ACCOUNTS: ReadonlySet<string> = new Set([
	"PROVIDER_FEES",
	"PROVIDER_PAYOUT_FLOAT",
]);

const SUCCEEDED_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
	"SUCCEEDED",
	"SUCCEEDED_LATE",
]);

export const feesAndFloatNeedPayoutPort: Invariant = {
	id: "I19_FEES_AND_FLOAT_NEED_PAYOUT_PORT",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		const providers = snapshot.payoutPortProviders;
		if (!legs || providers === undefined) return [];
		const allowed =
			providers instanceof Set ? providers : new Set<string>(providers);
		const violations: Violation[] = [];
		for (const leg of legs) {
			if (!PAYOUT_PORT_ACCOUNTS.has(leg.account)) continue;
			if (!leg.provider || !allowed.has(leg.provider)) {
				violations.push({
					invariant: "I19_FEES_AND_FLOAT_NEED_PAYOUT_PORT",
					severity: "CRITICAL",
					detail:
						"PROVIDER_FEES or PROVIDER_PAYOUT_FLOAT entry names a provider without a payout port",
					evidence: {
						entryGroupId: leg.entryGroupId,
						account: leg.account,
						provider: leg.provider ?? null,
						sourceType: leg.sourceType,
						sourceId: leg.sourceId,
					},
				});
			}
		}
		return violations;
	},
};

export const clearingDebitHasReceipt: Invariant = {
	id: "I20_CLEARING_DEBIT_HAS_RECEIPT",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		const attempts = snapshot.paymentAttempts;
		const receipts = snapshot.paymentReceipts;
		if (!legs || !attempts || !receipts) return [];
		const receiptById = new Map(
			receipts.map((receipt) => [receipt.id, receipt]),
		);
		const settledIntentIds = new Set(
			receipts.flatMap((receipt) =>
				receipt.status === "SETTLED" && receipt.paymentIntentId !== null
					? [receipt.paymentIntentId]
					: [],
			),
		);
		const attemptsByIntent = new Map<
			string,
			NonNullable<Snapshot["paymentAttempts"]>[number][]
		>();
		for (const attempt of attempts) {
			const bucket = attemptsByIntent.get(attempt.paymentIntentId);
			if (bucket) bucket.push(attempt);
			else attemptsByIntent.set(attempt.paymentIntentId, [attempt]);
		}
		const violations: Violation[] = [];
		for (const leg of legs) {
			if (leg.account !== "PROVIDER_CLEARING" || leg.direction !== "DEBIT") {
				continue;
			}
			if (leg.sourceType === "customer_balance_transaction") {
				continue;
			}
			const intentAttempts =
				leg.sourceType === "payment_intent"
					? (attemptsByIntent.get(leg.sourceId) ?? [])
					: [];
			const resolved = intentAttempts.some((attempt) => {
				if (!SUCCEEDED_ATTEMPT_STATUSES.has(attempt.status)) {
					return false;
				}
				if (attempt.receiptId !== null) {
					const receipt = receiptById.get(attempt.receiptId);
					return (
						receipt?.status === "SETTLED" &&
						(receipt.paymentIntentId === null ||
							receipt.paymentIntentId === leg.sourceId)
					);
				}
				return settledIntentIds.has(leg.sourceId);
			});
			if (!resolved) {
				violations.push({
					invariant: "I20_CLEARING_DEBIT_HAS_RECEIPT",
					severity: "CRITICAL",
					detail:
						"PROVIDER_CLEARING debit does not resolve to a SETTLED receipt through its intent's attempt",
					evidence: {
						entryGroupId: leg.entryGroupId,
						sourceType: leg.sourceType,
						sourceId: leg.sourceId,
						amount: leg.amount,
						currency: leg.currency,
					},
				});
			}
		}
		return violations;
	},
};

export const sliceCurrencyMatchesInvoice: Invariant = {
	id: "I21_SLICE_CURRENCY_MATCHES_INVOICE",
	severity: "CRITICAL",
	check: (snapshot) => {
		const slices = snapshot.revenueRecognitionSlices;
		const invoices = snapshot.invoices;
		if (!slices || !invoices) return [];
		const invoiceById = new Map(
			invoices.map((invoice) => [invoice.id, invoice]),
		);
		const violations: Violation[] = [];
		for (const slice of slices) {
			const invoice = invoiceById.get(slice.invoiceId);
			if (!invoice) {
				violations.push({
					invariant: "I21_SLICE_CURRENCY_MATCHES_INVOICE",
					severity: "CRITICAL",
					detail: "revenue recognition slice references a missing invoice",
					evidence: {
						sliceId: slice.id,
						invoiceId: slice.invoiceId,
						sliceCurrency: slice.currency,
					},
				});
				continue;
			}
			if (invoice.currency !== slice.currency) {
				violations.push({
					invariant: "I21_SLICE_CURRENCY_MATCHES_INVOICE",
					severity: "CRITICAL",
					detail:
						"revenue recognition slice currency does not match its invoice currency",
					evidence: {
						sliceId: slice.id,
						invoiceId: slice.invoiceId,
						sliceCurrency: slice.currency,
						invoiceCurrency: invoice.currency ?? null,
					},
				});
			}
		}
		return violations;
	},
};

export const perCurrencyConservation: Invariant = {
	id: "PER_CURRENCY_CONSERVATION",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const violations: Violation[] = [...conservation.check(snapshot)];
		const totals = new Map<string, { debit: number; credit: number }>();
		for (const leg of legs) {
			const bucket = totals.get(leg.currency) ?? { debit: 0, credit: 0 };
			if (leg.direction === "DEBIT") bucket.debit += leg.amount;
			else bucket.credit += leg.amount;
			totals.set(leg.currency, bucket);
		}
		for (const [currency, { debit, credit }] of totals) {
			if (debit !== credit) {
				violations.push({
					invariant: "PER_CURRENCY_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger debits and credits do not balance for currency",
					evidence: { currency, debitTotal: debit, creditTotal: credit },
				});
			}
		}
		return violations;
	},
};

export const ALL_INVARIANTS: readonly Invariant[] = [
	conservation,
	oneToOneSettlement,
	terminalMonotonicity,
	idempotency,
	integerMoney,
	invoiceArithmetic,
	benefitNonDoubleIssue,
	taxLiability,
	feesAndFloatNeedPayoutPort,
	clearingDebitHasReceipt,
	sliceCurrencyMatchesInvoice,
];

export const checkInvariants = (
	snapshot: Snapshot,
	invariants: readonly Invariant[] = ALL_INVARIANTS,
): Violation[] => invariants.flatMap((invariant) => invariant.check(snapshot));

export const assertInvariants = (
	snapshot: Snapshot,
	invariants: readonly Invariant[] = ALL_INVARIANTS,
): void => {
	const violations = checkInvariants(snapshot, invariants);
	if (violations.length > 0) {
		const summary = violations
			.map(
				(v) =>
					`  - [${v.severity}] ${v.invariant}: ${v.detail} ${JSON.stringify(v.evidence)}`,
			)
			.join("\n");
		throw new Error(`Invariant violation(s):\n${summary}`);
	}
};
