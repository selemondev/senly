import type {
	CreditNoteRow,
	CustomerBalanceTransactionRow,
	Invariant,
	InvoiceRow,
	LedgerLeg,
	PaymentIntentRow,
	PaymentReceiptRow,
	PayoutRow,
	RefundRow,
	Snapshot,
	StatusTransition,
	SubscriptionRow,
	Violation,
	ViolationEvidence,
} from "./types";
import { TERMINAL_STATES } from "./types";

const isNonNegativeInteger = (value: number): boolean =>
	Number.isSafeInteger(value) && value >= 0;

const isPositiveInteger = (value: number): boolean =>
	Number.isSafeInteger(value) && value > 0;

const evidenceInteger = (value: bigint) =>
	value > Number.MAX_SAFE_INTEGER || value < Number.MIN_SAFE_INTEGER
		? String(value)
		: Number(value);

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
			let debitTotal = 0n;
			let creditTotal = 0n;
			for (const leg of groupLegs) {
				if (!isPositiveInteger(leg.amount)) {
					violations.push({
						invariant: "I1_CONSERVATION",
						severity: "CRITICAL",
						detail: "ledger leg amount is not a positive integer",
						evidence: { entryGroupId, amount: leg.amount },
					});
					continue;
				}
				if (currencies.size > 1) continue;
				if (leg.direction === "DEBIT") debitTotal += BigInt(leg.amount);
				else creditTotal += BigInt(leg.amount);
			}
			if (debitTotal !== creditTotal) {
				violations.push({
					invariant: "I1_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group does not balance (debits !== credits)",
					evidence: {
						entryGroupId,
						debitTotal: evidenceInteger(debitTotal),
						creditTotal: evidenceInteger(creditTotal),
					},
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
		const flag = (context: ViolationEvidence, value: number) => {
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
			const expectedTotal = [inv.subtotal, inv.tax, inv.discount].every(
				Number.isSafeInteger,
			)
				? evidenceInteger(
						BigInt(inv.subtotal) + BigInt(inv.tax) - BigInt(inv.discount),
					)
				: "invalid invoice amounts";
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
export const ALLOWED_VAT_DEBIT_SOURCE_TYPES: ReadonlySet<string> = new Set([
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
		const { resolveInvoiceId, resolveBasis } = buildVatLookup(snapshot);
		const violations: Violation[] = [];
		const byCurrency = new Map<string, { credited: bigint; debited: bigint }>();
		for (const leg of legs) {
			if (
				leg.account !== VAT_PAYABLE_ACCOUNT ||
				!Number.isSafeInteger(leg.amount)
			)
				continue;
			const totals = byCurrency.get(leg.currency) ?? {
				credited: 0n,
				debited: 0n,
			};
			byCurrency.set(leg.currency, totals);
			if (leg.direction === "CREDIT") {
				totals.credited += BigInt(leg.amount);
			} else {
				totals.debited += BigInt(leg.amount);
				const basis = resolveBasis(leg, resolveInvoiceId(leg));
				const allowed =
					basis === "accrual"
						? ALLOWED_ACCRUAL_VAT_DEBIT_SOURCE_TYPES
						: ALLOWED_VAT_DEBIT_SOURCE_TYPES;
				if (!allowed.has(leg.sourceType)) {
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
				evidence: {
					currency,
					credited: evidenceInteger(credited),
					debited: evidenceInteger(debited),
					balance: evidenceInteger(credited - debited),
				},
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

const allocationKey = (intentId: string, currency: string) =>
	JSON.stringify([intentId, currency]);

const resolveCorrectionCreditsByIntent = (
	snapshot: Snapshot,
): Map<string, bigint> => {
	const totals = new Map<string, bigint>();
	const add = (intentId: string, currency: string, amount: number) => {
		if (!Number.isSafeInteger(amount)) return;
		const key = allocationKey(intentId, currency);
		totals.set(key, (totals.get(key) ?? 0n) + BigInt(amount));
	};
	if (snapshot.correctionCredits !== undefined) {
		for (const credit of snapshot.correctionCredits) {
			add(credit.paymentIntentId, credit.currency, credit.amount);
		}
		return totals;
	}
	const correctionRefunds = (snapshot.refunds ?? []).filter(
		(refund) =>
			refund.status === "SUCCEEDED" &&
			refund.reason === "RESOLUTION_CORRECTION",
	);
	if (correctionRefunds.length === 0) return totals;
	if (snapshot.ledgerLegs !== undefined) {
		const refundToIntent = new Map(
			correctionRefunds.map((refund) => [refund.id, refund.paymentIntentId]),
		);
		for (const leg of snapshot.ledgerLegs) {
			if (
				leg.sourceType !== "refund" ||
				leg.account !== "PROVIDER_CLEARING" ||
				leg.direction !== "CREDIT"
			) {
				continue;
			}
			const intentId = refundToIntent.get(leg.sourceId);
			if (!intentId) continue;
			add(intentId, leg.currency, leg.amount);
		}
		return totals;
	}
	for (const refund of correctionRefunds) {
		add(refund.paymentIntentId, refund.currency, refund.amount ?? 0);
	}
	return totals;
};

export const clearingDebitHasReceipt: Invariant = {
	id: "I20_CLEARING_DEBIT_HAS_RECEIPT",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		const receipts = snapshot.paymentReceipts;
		if (!legs || !receipts) return [];
		const receiptById = new Map(
			receipts.map((receipt) => [receipt.id, receipt]),
		);
		const allocations = snapshot.paymentReceiptAllocations;
		if (allocations !== undefined) {
			const settledIntents = new Set<string>();
			for (const allocation of allocations) {
				if (receiptById.get(allocation.receiptId)?.status === "SETTLED") {
					settledIntents.add(allocation.paymentIntentId);
				}
			}
			const violations: Violation[] = [];
			for (const leg of legs) {
				if (leg.account !== "PROVIDER_CLEARING" || leg.direction !== "DEBIT") {
					continue;
				}
				if (leg.sourceType === "customer_balance_transaction") {
					continue;
				}
				if (
					leg.sourceType !== "payment_intent" ||
					!settledIntents.has(leg.sourceId)
				) {
					violations.push({
						invariant: "I20_CLEARING_DEBIT_HAS_RECEIPT",
						severity: "CRITICAL",
						detail:
							"PROVIDER_CLEARING debit does not resolve to a SETTLED receipt through an allocation row",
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
		}
		const attempts = snapshot.paymentAttempts;
		if (!attempts) return [];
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

const apportionCorrectionCredits = (
	allocations: readonly NonNullable<
		Snapshot["paymentReceiptAllocations"]
	>[number][],
	correctionsByIntent: ReadonlyMap<string, bigint>,
): Map<NonNullable<Snapshot["paymentReceiptAllocations"]>[number], bigint> => {
	const byIntent = new Map<
		string,
		NonNullable<Snapshot["paymentReceiptAllocations"]>[number][]
	>();
	for (const allocation of allocations) {
		const key = allocationKey(allocation.paymentIntentId, allocation.currency);
		const bucket = byIntent.get(key);
		if (bucket) bucket.push(allocation);
		else byIntent.set(key, [allocation]);
	}
	const shares = new Map<
		NonNullable<Snapshot["paymentReceiptAllocations"]>[number],
		bigint
	>();
	for (const [key, rows] of byIntent) {
		const ordered = [...rows].sort((left, right) =>
			left.receiptId.localeCompare(right.receiptId),
		);
		let remaining = correctionsByIntent.get(key) ?? 0n;
		for (let index = 0; index < ordered.length; index += 1) {
			const row = ordered[index]!;
			if (!Number.isSafeInteger(row.amount)) continue;
			const amount = BigInt(row.amount);
			const share =
				index === ordered.length - 1 || remaining <= amount
					? remaining
					: amount;
			remaining -= share;
			shares.set(row, share);
		}
	}
	return shares;
};

export const receiptAllocationsMatch: Invariant = {
	id: "I27_RECEIPT_ALLOCATIONS_MATCH",
	severity: "CRITICAL",
	check: (snapshot) => {
		const receipts = snapshot.paymentReceipts;
		const allocations = snapshot.paymentReceiptAllocations;
		if (!receipts || !allocations) return [];
		const corrections = resolveCorrectionCreditsByIntent(snapshot);
		const correctionShares = apportionCorrectionCredits(
			allocations,
			corrections,
		);
		const byReceipt = new Map<
			string,
			NonNullable<Snapshot["paymentReceiptAllocations"]>[number][]
		>();
		for (const allocation of allocations) {
			const bucket = byReceipt.get(allocation.receiptId);
			if (bucket) bucket.push(allocation);
			else byReceipt.set(allocation.receiptId, [allocation]);
		}
		const violations: Violation[] = [];
		for (const receipt of receipts) {
			const rows = byReceipt.get(receipt.id) ?? [];
			const currency = receipt.settledCurrency || rows[0]?.currency;
			let allocatedTotal = 0n;
			let correctionTotal = 0n;
			for (const row of rows) {
				if (!Number.isSafeInteger(row.amount)) {
					violations.push({
						invariant: "I27_RECEIPT_ALLOCATIONS_MATCH",
						severity: "CRITICAL",
						detail: "receipt allocation amount is not a safe integer",
						evidence: { receiptId: receipt.id, amount: row.amount },
					});
					continue;
				}
				if (row.currency !== currency) {
					violations.push({
						invariant: "I27_RECEIPT_ALLOCATIONS_MATCH",
						severity: "CRITICAL",
						detail:
							"receipt allocation currency does not match receipt settled_currency",
						evidence: {
							receiptId: receipt.id,
							paymentIntentId: row.paymentIntentId,
							allocationCurrency: row.currency,
							settledCurrency: receipt.settledCurrency,
						},
					});
					continue;
				}
				allocatedTotal += BigInt(row.amount);
				correctionTotal += correctionShares.get(row) ?? 0n;
			}
			const netAllocated = allocatedTotal - correctionTotal;
			if (receipt.status === "SETTLED") {
				if (
					receipt.settledAmount === null ||
					receipt.settledAmount === undefined ||
					receipt.settledCurrency === null ||
					receipt.settledCurrency === undefined ||
					receipt.settledCurrency === ""
				) {
					violations.push({
						invariant: "I27_RECEIPT_ALLOCATIONS_MATCH",
						severity: "CRITICAL",
						detail:
							"settled receipt is missing settled_amount or settled_currency",
						evidence: {
							receiptId: receipt.id,
							settledAmount: receipt.settledAmount ?? null,
							settledCurrency: receipt.settledCurrency ?? null,
							netAllocated: evidenceInteger(netAllocated),
						},
					});
				} else if (evidenceInteger(netAllocated) !== receipt.settledAmount) {
					violations.push({
						invariant: "I27_RECEIPT_ALLOCATIONS_MATCH",
						severity: "CRITICAL",
						detail:
							"receipt settled_amount disagrees with allocations net of correction credits",
						evidence: {
							receiptId: receipt.id,
							settledAmount: receipt.settledAmount,
							netAllocated: evidenceInteger(netAllocated),
							allocatedTotal: evidenceInteger(allocatedTotal),
							correctionTotal: evidenceInteger(correctionTotal),
						},
					});
				}
			} else if (netAllocated !== 0n) {
				violations.push({
					invariant: "I27_RECEIPT_ALLOCATIONS_MATCH",
					severity: "CRITICAL",
					detail: "non-settled receipt has non-zero net allocations",
					evidence: {
						receiptId: receipt.id,
						status: receipt.status,
						netAllocated: evidenceInteger(netAllocated),
					},
				});
			}
		}
		return violations;
	},
};

export const oneCapturePerSource: Invariant = {
	id: "I28_ONE_CAPTURE_PER_SOURCE",
	severity: "CRITICAL",
	check: (snapshot) => {
		const violations: Violation[] = [];
		if (snapshot.ledgerLegs) {
			const counts = new Map<string, number>();
			for (const leg of snapshot.ledgerLegs) {
				if (leg.account !== "PROVIDER_CLEARING" || leg.direction !== "DEBIT") {
					continue;
				}
				const key = `${leg.sourceType}:${leg.sourceId}`;
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			for (const [source, count] of counts) {
				if (count > 1) {
					violations.push({
						invariant: "I28_ONE_CAPTURE_PER_SOURCE",
						severity: "CRITICAL",
						detail:
							"source posted more than one PROVIDER_CLEARING debit capture",
						evidence: { source, captureCount: count },
					});
				}
			}
		}
		const allocations = snapshot.paymentReceiptAllocations;
		if (!allocations) return violations;
		const corrections = resolveCorrectionCreditsByIntent(snapshot);
		const correctionShares = apportionCorrectionCredits(
			allocations,
			corrections,
		);
		const receiptById = new Map(
			(snapshot.paymentReceipts ?? []).map((receipt) => [receipt.id, receipt]),
		);
		const intentKindById = new Map(
			(snapshot.paymentIntents ?? []).map((intent) => [
				intent.id,
				intent.kind ?? null,
			]),
		);
		const byReceipt = new Map<
			string,
			NonNullable<Snapshot["paymentReceiptAllocations"]>[number][]
		>();
		for (const allocation of allocations) {
			const bucket = byReceipt.get(allocation.receiptId);
			if (bucket) bucket.push(allocation);
			else byReceipt.set(allocation.receiptId, [allocation]);
		}
		for (const [receiptId, rows] of byReceipt) {
			const uncanceled = rows.filter(
				(row) => (correctionShares.get(row) ?? 0) < row.amount,
			);
			if (uncanceled.length <= 1) continue;
			const settledAmount = receiptById.get(receiptId)?.settledAmount ?? null;
			const currency =
				receiptById.get(receiptId)?.settledCurrency ?? uncanceled[0]?.currency;
			const uncanceledTotal = uncanceled.every(
				(row) => row.currency === currency && Number.isSafeInteger(row.amount),
			)
				? uncanceled.reduce((sum, row) => sum + BigInt(row.amount), 0n)
				: null;
			const knownKinds = uncanceled.every((row) =>
				intentKindById.has(row.paymentIntentId),
			);
			if (knownKinds) {
				const balanceFundingCount = uncanceled.filter(
					(row) =>
						intentKindById.get(row.paymentIntentId) === "balance_funding",
				).length;
				const captureCount = uncanceled.length - balanceFundingCount;
				const validExcessSplit =
					captureCount === 1 &&
					balanceFundingCount === 1 &&
					uncanceledTotal !== null &&
					(settledAmount === null ||
						evidenceInteger(uncanceledTotal) === settledAmount);
				if (validExcessSplit) continue;
			} else if (
				uncanceled.length === 2 &&
				settledAmount !== null &&
				uncanceledTotal !== null &&
				evidenceInteger(uncanceledTotal) === settledAmount
			) {
				continue;
			}
			violations.push({
				invariant: "I28_ONE_CAPTURE_PER_SOURCE",
				severity: "CRITICAL",
				detail:
					"receipt has more than one uncanceled capture allocation net of correction credits",
				evidence: {
					receiptId,
					uncanceledCount: uncanceled.length,
					uncanceledIntents: uncanceled.map((row) => row.paymentIntentId),
					uncanceledTotal:
						uncanceledTotal === null ? null : evidenceInteger(uncanceledTotal),
					settledAmount,
				},
			});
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

export const balanceRederivation: Invariant = {
	id: "I25_BALANCE_REDERIVATION",
	severity: "CRITICAL",
	check: (snapshot) => {
		const balances = snapshot.customerBalances;
		const postings = snapshot.customerBalancePostings;
		if (!balances || !postings) return [];
		const violations: Violation[] = [];
		const checked = (amount: number, customerId: string, currency: string) => {
			if (Number.isSafeInteger(amount)) return BigInt(amount);
			violations.push({
				invariant: "I25_BALANCE_REDERIVATION",
				severity: "CRITICAL",
				detail: "customer balance or posting is not a safe integer",
				evidence: { customerId, currency, amount },
			});
			return 0n;
		};
		const pairs = new Map<string, { customerId: string; currency: string }>();
		const cached = new Map<string, bigint>();
		const posted = new Map<string, bigint>();
		const held = new Map<string, bigint>();
		const keyOf = (customerId: string, currency: string): string => {
			const key = `${customerId}\0${currency}`;
			if (!pairs.has(key)) pairs.set(key, { customerId, currency });
			return key;
		};
		for (const row of balances) {
			const key = keyOf(row.customerId, row.currency);
			cached.set(
				key,
				(cached.get(key) ?? 0n) +
					checked(row.balance, row.customerId, row.currency),
			);
		}
		for (const posting of postings) {
			const key = keyOf(posting.customerId, posting.currency);
			const signed =
				posting.direction === "CREDIT" ? posting.amount : -posting.amount;
			posted.set(
				key,
				(posted.get(key) ?? 0n) +
					checked(signed, posting.customerId, posting.currency),
			);
		}
		for (const hold of snapshot.customerBalanceHolds ?? []) {
			const key = keyOf(hold.customerId, hold.currency);
			held.set(
				key,
				(held.get(key) ?? 0n) +
					checked(hold.balance, hold.customerId, hold.currency),
			);
		}
		const ordered = [...pairs.entries()].sort(([, left], [, right]) =>
			left.customerId === right.customerId
				? left.currency.localeCompare(right.currency)
				: left.customerId.localeCompare(right.customerId),
		);
		for (const [key, { customerId, currency }] of ordered) {
			const cachedBalance = cached.get(key) ?? 0n;
			const derivedBalance = (posted.get(key) ?? 0n) - (held.get(key) ?? 0n);
			if (cachedBalance !== derivedBalance) {
				violations.push({
					invariant: "I25_BALANCE_REDERIVATION",
					severity: "CRITICAL",
					detail: `customer ${customerId} ${currency} balance (${cachedBalance}) disagrees with ledger postings (${derivedBalance})`,
					evidence: {
						customerId,
						currency,
						cachedBalance: evidenceInteger(cachedBalance),
						derivedBalance: evidenceInteger(derivedBalance),
						difference: evidenceInteger(cachedBalance - derivedBalance),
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
		const violations: Violation[] = [];
		const totals = new Map<string, { debit: bigint; credit: bigint }>();
		const groupTotals = new Map<
			string,
			{
				entryGroupId: string;
				currency: string;
				debit: bigint;
				credit: bigint;
			}
		>();
		for (const leg of legs) {
			if (!Number.isSafeInteger(leg.amount)) {
				violations.push({
					invariant: "PER_CURRENCY_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger amount is not a safe integer",
					evidence: {
						entryGroupId: leg.entryGroupId,
						currency: leg.currency,
						amount: leg.amount,
					},
				});
				continue;
			}
			const bucket = totals.get(leg.currency) ?? { debit: 0n, credit: 0n };
			if (leg.direction === "DEBIT") bucket.debit += BigInt(leg.amount);
			else bucket.credit += BigInt(leg.amount);
			totals.set(leg.currency, bucket);

			const groupKey = `${leg.entryGroupId}\0${leg.currency}`;
			const groupBucket = groupTotals.get(groupKey) ?? {
				entryGroupId: leg.entryGroupId,
				currency: leg.currency,
				debit: 0n,
				credit: 0n,
			};
			if (leg.direction === "DEBIT") groupBucket.debit += BigInt(leg.amount);
			else groupBucket.credit += BigInt(leg.amount);
			groupTotals.set(groupKey, groupBucket);
		}
		for (const {
			entryGroupId,
			currency,
			debit,
			credit,
		} of groupTotals.values()) {
			if (debit !== credit) {
				violations.push({
					invariant: "PER_CURRENCY_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger entry group does not balance for currency",
					evidence: {
						entryGroupId,
						currency,
						debitTotal: evidenceInteger(debit),
						creditTotal: evidenceInteger(credit),
					},
				});
			}
		}
		for (const [currency, { debit, credit }] of totals) {
			if (debit !== credit) {
				violations.push({
					invariant: "PER_CURRENCY_CONSERVATION",
					severity: "CRITICAL",
					detail: "ledger debits and credits do not balance for currency",
					evidence: {
						currency,
						debitTotal: evidenceInteger(debit),
						creditTotal: evidenceInteger(credit),
					},
				});
			}
		}
		return violations;
	},
};

type VatDebitEvidence = {
	entryGroupId: string;
	currency: string;
	basis: "cash" | "accrual";
	sourceType: string;
	amount: number;
	invoiceId?: string;
};

const vatDebitEvidence = (
	leg: LedgerLeg,
	basis: "cash" | "accrual",
	invoiceId: string | null,
): VatDebitEvidence => {
	const evidence: VatDebitEvidence = {
		entryGroupId: leg.entryGroupId,
		currency: leg.currency,
		basis,
		sourceType: leg.sourceType,
		amount: leg.amount,
	};
	if (invoiceId) evidence.invoiceId = invoiceId;
	return evidence;
};

const VALID_VAT_BASES: ReadonlySet<string> = new Set(["cash", "accrual"]);

const FINALIZED_INVOICE_STATUSES: ReadonlySet<string> = new Set([
	"OPEN",
	"PAID",
	"UNCOLLECTIBLE",
]);

export const INVOICE_DIRECT_VAT_SOURCE_TYPES: ReadonlySet<string> = new Set([
	"invoice",
	"invoice_tax_point",
	"invoice_void",
	"vat_bad_debt_relief",
]);

export const ACCRUAL_ONLY_VAT_SOURCE_TYPES: ReadonlySet<string> = new Set([
	"invoice_tax_point",
	"vat_bad_debt_relief",
]);

export const ALLOWED_ACCRUAL_VAT_DEBIT_SOURCE_TYPES: ReadonlySet<string> =
	new Set([
		"invoice_void",
		"credit_note",
		"customer_balance_transaction",
		"vat_bad_debt_relief",
		"vat_remittance",
	]);

const buildVatLookup = (snapshot: Snapshot) => {
	const invoiceById = new Map<string, InvoiceRow>();
	for (const invoice of snapshot.invoices ?? []) {
		invoiceById.set(invoice.id, invoice);
	}
	const intentInvoiceById = new Map<string, string>();
	for (const intent of snapshot.paymentIntents ?? []) {
		if (intent.invoiceId) {
			intentInvoiceById.set(intent.id, intent.invoiceId);
		}
	}
	const resolveInvoiceId = (leg: LedgerLeg): string | null => {
		if (leg.invoiceId !== undefined && leg.invoiceId !== null) {
			return leg.invoiceId;
		}
		if (INVOICE_DIRECT_VAT_SOURCE_TYPES.has(leg.sourceType)) {
			return leg.sourceId;
		}
		if (leg.sourceType === "payment_intent") {
			return intentInvoiceById.get(leg.sourceId) ?? null;
		}
		return null;
	};
	const resolveBasis = (
		leg: LedgerLeg,
		invoiceId: string | null,
	): "cash" | "accrual" => {
		if (leg.vatBasis === "cash" || leg.vatBasis === "accrual") {
			return leg.vatBasis;
		}
		const stamped = invoiceId ? invoiceById.get(invoiceId)?.vatBasis : null;
		if (stamped === "cash" || stamped === "accrual") {
			return stamped;
		}
		if (ACCRUAL_ONLY_VAT_SOURCE_TYPES.has(leg.sourceType)) {
			return "accrual";
		}
		return "cash";
	};
	return { invoiceById, resolveInvoiceId, resolveBasis };
};

export const vatBasisStamped: Invariant = {
	id: "I22_VAT_BASIS_STAMPED",
	severity: "CRITICAL",
	check: (snapshot) => {
		const invoices = snapshot.invoices;
		if (!invoices) return [];
		const violations: Violation[] = [];
		for (const inv of invoices) {
			if (inv.vatBasis === undefined && inv.finalizedAt === undefined) {
				continue;
			}
			const hasBasis = inv.vatBasis !== null && inv.vatBasis !== undefined;
			if (hasBasis && !VALID_VAT_BASES.has(inv.vatBasis!)) {
				violations.push({
					invariant: "I22_VAT_BASIS_STAMPED",
					severity: "CRITICAL",
					detail: "invoice vat_basis is neither 'cash' nor 'accrual'",
					evidence: {
						invoiceId: inv.id,
						status: inv.status,
						vatBasis: inv.vatBasis,
					},
				});
				continue;
			}
			const isFinalized =
				inv.finalizedAt !== undefined
					? inv.finalizedAt !== null
					: FINALIZED_INVOICE_STATUSES.has(inv.status);
			const isUnfinalized =
				inv.finalizedAt !== undefined
					? inv.finalizedAt === null
					: inv.status === "DRAFT";
			if (isFinalized && !hasBasis) {
				violations.push({
					invariant: "I22_VAT_BASIS_STAMPED",
					severity: "CRITICAL",
					detail: "finalized invoice is missing a stamped vat_basis",
					evidence: {
						invoiceId: inv.id,
						status: inv.status,
						vatBasis: inv.vatBasis ?? null,
					},
				});
			}
			if ((isUnfinalized || inv.status === "DRAFT") && hasBasis) {
				violations.push({
					invariant: "I22_VAT_BASIS_STAMPED",
					severity: "CRITICAL",
					detail: "unfinalized invoice must have a null vat_basis",
					evidence: {
						invoiceId: inv.id,
						status: inv.status,
						vatBasis: inv.vatBasis,
					},
				});
			}
		}
		return violations;
	},
};

export const vatConservationCash: Invariant = {
	id: "I23_VAT_CONSERVATION_CASH",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const { invoiceById, resolveInvoiceId, resolveBasis } =
			buildVatLookup(snapshot);
		const violations: Violation[] = [];
		const byCurrency = new Map<string, { credited: bigint; debited: bigint }>();
		const byInvoice = new Map<
			string,
			{ credited: bigint; debited: bigint; legs: LedgerLeg[] }
		>();

		for (const leg of legs) {
			if (
				leg.account !== VAT_PAYABLE_ACCOUNT ||
				!Number.isSafeInteger(leg.amount)
			)
				continue;
			const invoiceId = resolveInvoiceId(leg);
			if (resolveBasis(leg, invoiceId) !== "cash") continue;

			const currencyTotals = byCurrency.get(leg.currency) ?? {
				credited: 0n,
				debited: 0n,
			};
			byCurrency.set(leg.currency, currencyTotals);
			if (leg.direction === "CREDIT") {
				currencyTotals.credited += BigInt(leg.amount);
			} else {
				currencyTotals.debited += BigInt(leg.amount);
				if (!ALLOWED_VAT_DEBIT_SOURCE_TYPES.has(leg.sourceType)) {
					violations.push({
						invariant: "I23_VAT_CONSERVATION_CASH",
						severity: "CRITICAL",
						detail:
							"cash-basis VAT_PAYABLE debited by a disallowed source type",
						evidence: vatDebitEvidence(leg, "cash", invoiceId),
					});
				}
			}

			const owner = invoiceId ? invoiceById.get(invoiceId) : undefined;
			if (invoiceId && owner?.vatBasis === "cash") {
				if (owner.currency && leg.currency !== owner.currency) {
					violations.push({
						invariant: "I23_VAT_CONSERVATION_CASH",
						severity: "CRITICAL",
						detail:
							"cash-basis VAT_PAYABLE leg currency does not match its invoice currency",
						evidence: {
							invoiceId,
							entryGroupId: leg.entryGroupId,
							currency: leg.currency,
							invoiceCurrency: owner.currency,
							basis: "cash",
							sourceType: leg.sourceType,
							amount: leg.amount,
						},
					});
					continue;
				}
				const invoiceTotals = byInvoice.get(invoiceId) ?? {
					credited: 0n,
					debited: 0n,
					legs: [],
				};
				byInvoice.set(invoiceId, invoiceTotals);
				invoiceTotals.legs.push(leg);
				if (leg.direction === "CREDIT")
					invoiceTotals.credited += BigInt(leg.amount);
				else invoiceTotals.debited += BigInt(leg.amount);
				if (ACCRUAL_ONLY_VAT_SOURCE_TYPES.has(leg.sourceType)) {
					violations.push({
						invariant: "I23_VAT_CONSERVATION_CASH",
						severity: "CRITICAL",
						detail: "cash-basis invoice has an accrual-only VAT_PAYABLE leg",
						evidence: {
							invoiceId,
							entryGroupId: leg.entryGroupId,
							currency: leg.currency,
							basis: "cash",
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
				invariant: "I23_VAT_CONSERVATION_CASH",
				severity: "CRITICAL",
				detail: "cash-basis VAT_PAYABLE balance is negative for currency",
				evidence: {
					currency,
					basis: "cash",
					credited: evidenceInteger(credited),
					debited: evidenceInteger(debited),
					balance: evidenceInteger(credited - debited),
				},
			});
		}

		for (const inv of snapshot.invoices ?? []) {
			if (inv.vatBasis !== "cash") continue;
			const totals = byInvoice.get(inv.id) ?? {
				credited: 0n,
				debited: 0n,
				legs: [],
			};
			const net = totals.credited - totals.debited;
			if (
				!Number.isSafeInteger(inv.tax) ||
				!Number.isSafeInteger(inv.taxCredited ?? 0)
			)
				continue;
			const taxTarget = BigInt(inv.tax) - BigInt(inv.taxCredited ?? 0);
			if (net < 0) {
				violations.push({
					invariant: "I23_VAT_CONSERVATION_CASH",
					severity: "CRITICAL",
					detail: "cash-basis invoice has a negative VAT_PAYABLE balance",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "cash",
						credited: evidenceInteger(totals.credited),
						debited: evidenceInteger(totals.debited),
						balance: evidenceInteger(net),
					},
				});
			}
			if (net > taxTarget) {
				violations.push({
					invariant: "I23_VAT_CONSERVATION_CASH",
					severity: "CRITICAL",
					detail: "cash-basis invoice VAT_PAYABLE exceeds invoice tax",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "cash",
						balance: evidenceInteger(net),
						taxTarget: evidenceInteger(taxTarget),
					},
				});
			}
			if (inv.amountPaid === 0 && net !== 0n) {
				violations.push({
					invariant: "I23_VAT_CONSERVATION_CASH",
					severity: "CRITICAL",
					detail: "unpaid cash-basis invoice holds non-zero VAT_PAYABLE",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "cash",
						balance: evidenceInteger(net),
					},
				});
			}
			if (inv.status === "VOID" && net !== 0n) {
				violations.push({
					invariant: "I23_VAT_CONSERVATION_CASH",
					severity: "CRITICAL",
					detail: "voided cash-basis invoice holds non-zero VAT_PAYABLE",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "cash",
						balance: evidenceInteger(net),
					},
				});
			}
			if (
				inv.status === "PAID" &&
				totals.debited === 0n &&
				totals.credited !== taxTarget
			) {
				violations.push({
					invariant: "I23_VAT_CONSERVATION_CASH",
					severity: "CRITICAL",
					detail:
						"paid cash-basis invoice VAT_PAYABLE does not match invoice tax",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "cash",
						credited: evidenceInteger(totals.credited),
						taxTarget: evidenceInteger(taxTarget),
					},
				});
			}
		}

		return violations;
	},
};

export const vatConservationAccrual: Invariant = {
	id: "I24_VAT_CONSERVATION_ACCRUAL",
	severity: "CRITICAL",
	check: (snapshot) => {
		const legs = snapshot.ledgerLegs;
		if (!legs) return [];
		const { invoiceById, resolveInvoiceId, resolveBasis } =
			buildVatLookup(snapshot);
		const violations: Violation[] = [];
		const byCurrency = new Map<string, { credited: bigint; debited: bigint }>();
		const byInvoice = new Map<
			string,
			{
				credited: bigint;
				debited: bigint;
				reliefDebited: bigint;
				balanceCreditNoteDebited: bigint;
				creditNoteDebited: bigint;
				collectionCredited: LedgerLeg[];
			}
		>();

		for (const leg of legs) {
			if (
				leg.account !== VAT_PAYABLE_ACCOUNT ||
				!Number.isSafeInteger(leg.amount)
			)
				continue;
			const invoiceId = resolveInvoiceId(leg);
			if (resolveBasis(leg, invoiceId) !== "accrual") continue;

			const currencyTotals = byCurrency.get(leg.currency) ?? {
				credited: 0n,
				debited: 0n,
			};
			byCurrency.set(leg.currency, currencyTotals);
			if (leg.direction === "CREDIT") {
				currencyTotals.credited += BigInt(leg.amount);
			} else {
				currencyTotals.debited += BigInt(leg.amount);
				if (!ALLOWED_ACCRUAL_VAT_DEBIT_SOURCE_TYPES.has(leg.sourceType)) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"accrual-basis VAT_PAYABLE debited by a disallowed source type",
						evidence: vatDebitEvidence(leg, "accrual", invoiceId),
					});
				}
			}

			const owner = invoiceId ? invoiceById.get(invoiceId) : undefined;
			if (invoiceId && owner?.vatBasis === "accrual") {
				if (owner.currency && leg.currency !== owner.currency) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"accrual-basis VAT_PAYABLE leg currency does not match its invoice currency",
						evidence: {
							invoiceId,
							entryGroupId: leg.entryGroupId,
							currency: leg.currency,
							invoiceCurrency: owner.currency,
							basis: "accrual",
							sourceType: leg.sourceType,
							amount: leg.amount,
						},
					});
					continue;
				}
				const invoiceTotals = byInvoice.get(invoiceId) ?? {
					credited: 0n,
					debited: 0n,
					reliefDebited: 0n,
					balanceCreditNoteDebited: 0n,
					creditNoteDebited: 0n,
					collectionCredited: [],
				};
				byInvoice.set(invoiceId, invoiceTotals);
				if (leg.direction === "CREDIT") {
					invoiceTotals.credited += BigInt(leg.amount);
					const isCollectionCredit =
						leg.sourceType === "payment_intent" ||
						(leg.sourceType === "customer_balance_transaction" &&
							(leg.balanceMovementType === undefined ||
							leg.balanceMovementType === null
								? true
								: leg.balanceMovementType === "INVOICE_APPLIED"));
					if (isCollectionCredit) {
						invoiceTotals.collectionCredited.push(leg);
					}
				} else {
					invoiceTotals.debited += BigInt(leg.amount);
					if (leg.sourceType === "vat_bad_debt_relief") {
						invoiceTotals.reliefDebited += BigInt(leg.amount);
					}
					if (leg.sourceType === "customer_balance_transaction") {
						invoiceTotals.balanceCreditNoteDebited += BigInt(leg.amount);
					}
					if (leg.sourceType === "credit_note") {
						invoiceTotals.creditNoteDebited += BigInt(leg.amount);
					}
				}
			}
		}

		for (const [currency, { credited, debited }] of byCurrency) {
			if (credited - debited >= 0) continue;
			violations.push({
				invariant: "I24_VAT_CONSERVATION_ACCRUAL",
				severity: "CRITICAL",
				detail: "accrual-basis VAT_PAYABLE balance is negative for currency",
				evidence: {
					currency,
					basis: "accrual",
					credited: evidenceInteger(credited),
					debited: evidenceInteger(debited),
					balance: evidenceInteger(credited - debited),
				},
			});
		}

		for (const inv of snapshot.invoices ?? []) {
			if (inv.vatBasis !== "accrual") continue;
			const totals = byInvoice.get(inv.id) ?? {
				credited: 0n,
				debited: 0n,
				reliefDebited: 0n,
				balanceCreditNoteDebited: 0n,
				creditNoteDebited: 0n,
				collectionCredited: [],
			};
			const net = totals.credited - totals.debited;
			if (
				!Number.isSafeInteger(inv.tax) ||
				!Number.isSafeInteger(inv.taxCredited ?? 0)
			)
				continue;
			const taxTarget = BigInt(inv.tax) - BigInt(inv.taxCredited ?? 0);
			const hasRelief =
				totals.reliefDebited > 0 || (inv.vatBadDebtRelief ?? 0) > 0;

			if (!hasRelief) {
				for (const leg of totals.collectionCredited) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"accrual-basis invoice collection without bad-debt relief credited VAT_PAYABLE instead of CUSTOMER_RECEIVABLE",
						evidence: {
							invoiceId: inv.id,
							entryGroupId: leg.entryGroupId,
							currency: leg.currency,
							basis: "accrual",
							sourceType: leg.sourceType,
							amount: leg.amount,
						},
					});
				}
			}
			if (net < 0) {
				violations.push({
					invariant: "I24_VAT_CONSERVATION_ACCRUAL",
					severity: "CRITICAL",
					detail: "accrual-basis invoice has a negative VAT_PAYABLE balance",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "accrual",
						credited: evidenceInteger(totals.credited),
						debited: evidenceInteger(totals.debited),
						balance: evidenceInteger(net),
					},
				});
			}
			if (net > taxTarget) {
				violations.push({
					invariant: "I24_VAT_CONSERVATION_ACCRUAL",
					severity: "CRITICAL",
					detail: "accrual-basis invoice VAT_PAYABLE exceeds invoice tax",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "accrual",
						balance: evidenceInteger(net),
						taxTarget: evidenceInteger(taxTarget),
					},
				});
			}
			if (inv.status === "VOID" && net !== 0n) {
				violations.push({
					invariant: "I24_VAT_CONSERVATION_ACCRUAL",
					severity: "CRITICAL",
					detail: "voided accrual-basis invoice holds non-zero VAT_PAYABLE",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "accrual",
						balance: evidenceInteger(net),
					},
				});
			}
			const hasPostPaymentCreditNoteDebit =
				totals.balanceCreditNoteDebited > 0 ||
				(inv.status === "PAID" &&
					totals.creditNoteDebited > (inv.taxCredited ?? 0));
			if (
				(inv.status === "OPEN" || inv.status === "PAID") &&
				!hasPostPaymentCreditNoteDebit &&
				net !== taxTarget
			) {
				violations.push({
					invariant: "I24_VAT_CONSERVATION_ACCRUAL",
					severity: "CRITICAL",
					detail:
						"accrual-basis invoice VAT_PAYABLE does not match invoice tax",
					evidence: {
						invoiceId: inv.id,
						currency: inv.currency ?? null,
						basis: "accrual",
						balance: evidenceInteger(net),
						taxTarget: evidenceInteger(taxTarget),
					},
				});
			}
			if (inv.status === "UNCOLLECTIBLE") {
				if (
					inv.vatBadDebtRelief !== undefined &&
					evidenceInteger(totals.reliefDebited) !== inv.vatBadDebtRelief
				) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"accrual-basis invoice bad-debt relief debit does not match recorded relief",
						evidence: {
							invoiceId: inv.id,
							currency: inv.currency ?? null,
							basis: "accrual",
							reliefDebited: evidenceInteger(totals.reliefDebited),
							vatBadDebtRelief: inv.vatBadDebtRelief,
						},
					});
				}
				const recoveryCredited = hasRelief
					? totals.collectionCredited.reduce(
							(sum, leg) => sum + BigInt(leg.amount),
							0n,
						)
					: 0n;
				if (hasRelief && recoveryCredited > totals.reliefDebited) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"uncollectible accrual-basis invoice post-relief VAT recovery exceeds bad-debt relief",
						evidence: {
							invoiceId: inv.id,
							currency: inv.currency ?? null,
							basis: "accrual",
							recoveryCredited: evidenceInteger(recoveryCredited),
							reliefDebited: evidenceInteger(totals.reliefDebited),
						},
					});
				}
				const expectedBalance =
					taxTarget - totals.reliefDebited + recoveryCredited;
				if (totals.balanceCreditNoteDebited === 0n && net !== expectedBalance) {
					violations.push({
						invariant: "I24_VAT_CONSERVATION_ACCRUAL",
						severity: "CRITICAL",
						detail:
							"uncollectible accrual-basis invoice VAT_PAYABLE does not match tax less bad-debt relief",
						evidence: {
							invoiceId: inv.id,
							currency: inv.currency ?? null,
							basis: "accrual",
							balance: evidenceInteger(net),
							expectedBalance: evidenceInteger(expectedBalance),
						},
					});
				}
			}
		}

		return violations;
	},
};

const NO_CROSS_CURRENCY_ID = "I26_NO_CROSS_CURRENCY_APPLICATION";

export const noCrossCurrencyApplication: Invariant = {
	id: NO_CROSS_CURRENCY_ID,
	severity: "CRITICAL",
	check: (snapshot) => {
		const violations: Violation[] = [];
		const invoiceById = new Map<string, InvoiceRow>();
		for (const invoice of snapshot.invoices ?? []) {
			invoiceById.set(invoice.id, invoice);
		}
		const intentById = new Map<string, PaymentIntentRow>();
		for (const intent of snapshot.paymentIntents ?? []) {
			intentById.set(intent.id, intent);
		}
		const receiptById = new Map<string, PaymentReceiptRow>();
		for (const receipt of snapshot.paymentReceipts ?? []) {
			receiptById.set(receipt.id, receipt);
		}
		const refundById = new Map<string, RefundRow>();
		for (const refund of snapshot.refunds ?? []) {
			refundById.set(refund.id, refund);
		}
		const creditNoteById = new Map<string, CreditNoteRow>();
		for (const creditNote of snapshot.creditNotes ?? []) {
			creditNoteById.set(creditNote.id, creditNote);
		}
		const cbtById = new Map<string, CustomerBalanceTransactionRow>();
		for (const cbt of snapshot.customerBalanceTransactions ?? []) {
			cbtById.set(cbt.id, cbt);
		}
		const payoutById = new Map<string, PayoutRow>();
		for (const payout of snapshot.payouts ?? []) {
			payoutById.set(payout.id, payout);
		}
		const subscriptionById = new Map<string, SubscriptionRow>();
		for (const subscription of snapshot.subscriptions ?? []) {
			subscriptionById.set(subscription.id, subscription);
		}

		const checkedInvoiceIntentPairs = new Set<string>();
		for (const intent of snapshot.paymentIntents ?? []) {
			if (!intent.invoiceId || !intent.currency) continue;
			const invoice = invoiceById.get(intent.invoiceId);
			if (!invoice?.currency) continue;
			checkedInvoiceIntentPairs.add(`${invoice.id}\0${intent.id}`);
			if (intent.currency !== invoice.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail: "payment intent currency does not match its invoice currency",
					evidence: {
						paymentIntentId: intent.id,
						invoiceId: invoice.id,
						paymentIntentCurrency: intent.currency,
						invoiceCurrency: invoice.currency,
					},
				});
			}
		}

		for (const invoice of snapshot.invoices ?? []) {
			if (!invoice.paymentIntentId || !invoice.currency) continue;
			const intent = intentById.get(invoice.paymentIntentId);
			if (!intent?.currency) continue;
			if (checkedInvoiceIntentPairs.has(`${invoice.id}\0${intent.id}`)) {
				continue;
			}
			if (invoice.currency !== intent.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail:
						"invoice payment intent currency does not match invoice currency",
					evidence: {
						invoiceId: invoice.id,
						paymentIntentId: intent.id,
						invoiceCurrency: invoice.currency,
						paymentIntentCurrency: intent.currency,
					},
				});
			}
		}

		for (const item of snapshot.invoiceLineItems ?? []) {
			if (!item.currency) continue;
			const invoice = invoiceById.get(item.invoiceId);
			if (!invoice?.currency) continue;
			if (item.currency !== invoice.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail:
						"invoice line item currency does not match its invoice currency",
					evidence: {
						lineItemId: item.id,
						invoiceId: invoice.id,
						lineItemCurrency: item.currency,
						invoiceCurrency: invoice.currency,
					},
				});
			}
		}

		for (const creditNote of snapshot.creditNotes ?? []) {
			const invoice = invoiceById.get(creditNote.invoiceId);
			if (invoice?.currency && creditNote.currency !== invoice.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail: "credit note currency does not match its invoice currency",
					evidence: {
						creditNoteId: creditNote.id,
						invoiceId: invoice.id,
						creditNoteCurrency: creditNote.currency,
						invoiceCurrency: invoice.currency,
					},
				});
			}
			if (creditNote.refundId) {
				const refund = refundById.get(creditNote.refundId);
				if (refund && creditNote.currency !== refund.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail: "credit note currency does not match its refund currency",
						evidence: {
							creditNoteId: creditNote.id,
							refundId: refund.id,
							creditNoteCurrency: creditNote.currency,
							refundCurrency: refund.currency,
						},
					});
				}
			}
		}

		for (const attempt of snapshot.paymentAttempts ?? []) {
			if (!attempt.currency) continue;
			const intent = intentById.get(attempt.paymentIntentId);
			if (intent?.currency && attempt.currency !== intent.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail:
						"payment attempt currency does not match its payment intent currency",
					evidence: {
						paymentAttemptId: attempt.id,
						paymentIntentId: intent.id,
						paymentAttemptCurrency: attempt.currency,
						paymentIntentCurrency: intent.currency,
					},
				});
			}
			if (attempt.receiptId) {
				const receipt = receiptById.get(attempt.receiptId);
				if (receipt?.currency && attempt.currency !== receipt.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"payment attempt currency does not match its payment receipt currency",
						evidence: {
							paymentAttemptId: attempt.id,
							paymentReceiptId: receipt.id,
							paymentAttemptCurrency: attempt.currency,
							paymentReceiptCurrency: receipt.currency,
						},
					});
				}
			}
		}

		for (const receipt of snapshot.paymentReceipts ?? []) {
			if (!receipt.currency) continue;
			if (receipt.paymentIntentId) {
				const intent = intentById.get(receipt.paymentIntentId);
				if (intent?.currency && receipt.currency !== intent.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"payment receipt currency does not match its payment intent currency",
						evidence: {
							paymentReceiptId: receipt.id,
							paymentIntentId: intent.id,
							paymentReceiptCurrency: receipt.currency,
							paymentIntentCurrency: intent.currency,
						},
					});
				}
			}
			if (receipt.matchedInvoiceId) {
				const invoice = invoiceById.get(receipt.matchedInvoiceId);
				if (invoice?.currency && receipt.currency !== invoice.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"payment receipt currency does not match its matched invoice currency",
						evidence: {
							paymentReceiptId: receipt.id,
							invoiceId: invoice.id,
							paymentReceiptCurrency: receipt.currency,
							invoiceCurrency: invoice.currency,
						},
					});
				}
			}
		}

		for (const refund of snapshot.refunds ?? []) {
			const intent = intentById.get(refund.paymentIntentId);
			if (intent?.currency && refund.currency !== intent.currency) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail: "refund currency does not match its payment intent currency",
					evidence: {
						refundId: refund.id,
						paymentIntentId: intent.id,
						refundCurrency: refund.currency,
						paymentIntentCurrency: intent.currency,
					},
				});
			}
		}

		for (const cbt of snapshot.customerBalanceTransactions ?? []) {
			if (cbt.invoiceId) {
				const invoice = invoiceById.get(cbt.invoiceId);
				if (invoice?.currency && cbt.currency !== invoice.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its invoice currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							invoiceId: invoice.id,
							transactionCurrency: cbt.currency,
							invoiceCurrency: invoice.currency,
						},
					});
				}
			}
			if (cbt.paymentIntentId) {
				const intent = intentById.get(cbt.paymentIntentId);
				if (intent?.currency && cbt.currency !== intent.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its payment intent currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							paymentIntentId: intent.id,
							transactionCurrency: cbt.currency,
							paymentIntentCurrency: intent.currency,
						},
					});
				}
			}
			if (cbt.refundId) {
				const refund = refundById.get(cbt.refundId);
				if (refund && cbt.currency !== refund.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its refund currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							refundId: refund.id,
							transactionCurrency: cbt.currency,
							refundCurrency: refund.currency,
						},
					});
				}
			}
			if (cbt.paymentReceiptId) {
				const receipt = receiptById.get(cbt.paymentReceiptId);
				if (receipt?.currency && cbt.currency !== receipt.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its payment receipt currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							paymentReceiptId: receipt.id,
							transactionCurrency: cbt.currency,
							paymentReceiptCurrency: receipt.currency,
						},
					});
				}
			}
			if (cbt.payoutId) {
				const payout = payoutById.get(cbt.payoutId);
				if (payout && cbt.currency !== payout.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its payout currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							payoutId: payout.id,
							transactionCurrency: cbt.currency,
							payoutCurrency: payout.currency,
						},
					});
				}
			}
			if (cbt.subscriptionId) {
				const subscription = subscriptionById.get(cbt.subscriptionId);
				if (subscription && cbt.currency !== subscription.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"customer balance transaction currency does not match its subscription currency",
						evidence: {
							customerBalanceTransactionId: cbt.id,
							subscriptionId: subscription.id,
							transactionCurrency: cbt.currency,
							subscriptionCurrency: subscription.currency,
						},
					});
				}
			}
		}

		const currenciesByGroup = new Map<string, Set<string>>();
		for (const leg of snapshot.ledgerLegs ?? []) {
			const currencies = currenciesByGroup.get(leg.entryGroupId);
			if (currencies) currencies.add(leg.currency);
			else currenciesByGroup.set(leg.entryGroupId, new Set([leg.currency]));

			let checkedInvoiceSource = false;
			if (leg.invoiceId) {
				const invoice = invoiceById.get(leg.invoiceId);
				if (invoice?.currency && leg.currency !== invoice.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail: "ledger leg currency does not match its invoice currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							invoiceId: invoice.id,
							ledgerCurrency: leg.currency,
							invoiceCurrency: invoice.currency,
						},
					});
				}
				checkedInvoiceSource = leg.invoiceId === leg.sourceId;
			}

			if (leg.sourceType === "payment_intent") {
				const intent = intentById.get(leg.sourceId);
				if (intent?.currency && leg.currency !== intent.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"ledger leg currency does not match its payment intent currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							paymentIntentId: intent.id,
							ledgerCurrency: leg.currency,
							paymentIntentCurrency: intent.currency,
						},
					});
				}
			} else if (leg.sourceType === "refund") {
				const refund = refundById.get(leg.sourceId);
				if (refund && leg.currency !== refund.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail: "ledger leg currency does not match its refund currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							refundId: refund.id,
							ledgerCurrency: leg.currency,
							refundCurrency: refund.currency,
						},
					});
				}
			} else if (leg.sourceType === "credit_note") {
				const creditNote = creditNoteById.get(leg.sourceId);
				if (creditNote && leg.currency !== creditNote.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"ledger leg currency does not match its credit note currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							creditNoteId: creditNote.id,
							ledgerCurrency: leg.currency,
							creditNoteCurrency: creditNote.currency,
						},
					});
				}
			} else if (leg.sourceType === "customer_balance_transaction") {
				const cbt = cbtById.get(leg.sourceId);
				if (cbt && leg.currency !== cbt.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail:
							"ledger leg currency does not match its customer balance transaction currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							customerBalanceTransactionId: cbt.id,
							ledgerCurrency: leg.currency,
							transactionCurrency: cbt.currency,
						},
					});
				}
			} else if (
				leg.sourceType === "payout" ||
				leg.sourceType === "payout_fee"
			) {
				const payout = payoutById.get(leg.sourceId);
				if (payout && leg.currency !== payout.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail: "ledger leg currency does not match its payout currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							payoutId: payout.id,
							ledgerCurrency: leg.currency,
							payoutCurrency: payout.currency,
						},
					});
				}
			} else if (
				!checkedInvoiceSource &&
				INVOICE_DIRECT_VAT_SOURCE_TYPES.has(leg.sourceType)
			) {
				const invoice = invoiceById.get(leg.sourceId);
				if (invoice?.currency && leg.currency !== invoice.currency) {
					violations.push({
						invariant: NO_CROSS_CURRENCY_ID,
						severity: "CRITICAL",
						detail: "ledger leg currency does not match its invoice currency",
						evidence: {
							entryGroupId: leg.entryGroupId,
							invoiceId: invoice.id,
							ledgerCurrency: leg.currency,
							invoiceCurrency: invoice.currency,
						},
					});
				}
			}
		}
		for (const [entryGroupId, currencies] of currenciesByGroup) {
			if (currencies.size > 1) {
				violations.push({
					invariant: NO_CROSS_CURRENCY_ID,
					severity: "CRITICAL",
					detail: "ledger entry group mixes currencies",
					evidence: {
						entryGroupId,
						currencies: [...currencies].sort(),
					},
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
	vatBasisStamped,
	vatConservationCash,
	vatConservationAccrual,
	balanceRederivation,
	perCurrencyConservation,
	noCrossCurrencyApplication,
	receiptAllocationsMatch,
	oneCapturePerSource,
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
