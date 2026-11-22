import { isDeepStrictEqual } from "node:util";

import type {
	Invariant,
	LedgerLeg,
	PaymentAttemptParityRow,
	PaymentIntentAttemptsRow,
	Snapshot,
	StatusTransition,
	StkSendPhase,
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
	id: "I9_BENEFIT_NON_DOUBLE_ISSUE",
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
					invariant: "I9_BENEFIT_NON_DOUBLE_ISSUE",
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

const LIVE_ATTEMPT_STATUSES: Readonly<Record<string, true>> = {
	STARTED: true,
	PENDING: true,
	OUTCOME_UNKNOWN: true,
};

const SUCCESS_ATTEMPT_STATUSES: Readonly<Record<string, true>> = {
	SUCCEEDED: true,
	SUCCEEDED_LATE: true,
};

const LIVE_INTENT_STATUSES: Readonly<Record<string, true>> = {
	PROCESSING: true,
	REQUIRES_ACTION: true,
};

const isLiveAttempt = (attempt: PaymentAttemptParityRow) =>
	LIVE_ATTEMPT_STATUSES[attempt.status] === true;

const SEND_PHASE_ATTEMPT_STATUS: Readonly<Record<StkSendPhase, string>> = {
	not_sent: "STARTED",
	sent_without_prompt: "STARTED",
	outcome_unknown: "OUTCOME_UNKNOWN",
	prompt_stored: "PENDING",
	superseded: "SUPERSEDED",
};

type ParityColumn =
	| "latest_attempt_id"
	| "status"
	| "payment_provider"
	| "phone_number"
	| "provider_transaction_id"
	| "last_error"
	| "dunning_attempt"
	| "status_checked_at"
	| "reconciliation_required_at"
	| "provider_metadata";

type ParityMismatch = {
	readonly column: ParityColumn;
	readonly attemptId: string | null;
	readonly intentValue: unknown;
	readonly attemptValue: unknown;
};

const attemptReference = (attempt: PaymentAttemptParityRow) =>
	attempt.providerReference ?? attempt.heldProviderReference;

const intentParityMismatches = (
	intent: PaymentIntentAttemptsRow,
): ParityMismatch[] => {
	const mismatches: ParityMismatch[] = [];
	const differ = (
		column: ParityColumn,
		attemptId: string | null,
		intentValue: unknown,
		attemptValue: unknown,
	) => {
		if (!isDeepStrictEqual(intentValue ?? null, attemptValue ?? null)) {
			mismatches.push({ column, attemptId, intentValue, attemptValue });
		}
	};
	const latest = intent.attempts.find(
		(attempt) => attempt.id === intent.latestAttemptId,
	);
	differ("latest_attempt_id", null, intent.latestAttemptId, latest?.id ?? null);
	for (const attempt of intent.attempts) {
		if (isLiveAttempt(attempt) && attempt !== latest) {
			differ(
				"latest_attempt_id",
				attempt.id,
				intent.latestAttemptId,
				attempt.id,
			);
		}
	}

	const succeeded = intent.attempts.find(
		(attempt) => SUCCESS_ATTEMPT_STATUSES[attempt.status] === true,
	);
	if (succeeded && intent.status !== "SUCCEEDED") {
		differ("status", succeeded.id, intent.status, succeeded.status);
	}

	if (latest && isLiveAttempt(latest)) {
		if (LIVE_INTENT_STATUSES[intent.status] !== true) {
			differ("status", latest.id, intent.status, latest.status);
		}
		differ(
			"payment_provider",
			latest.id,
			intent.paymentProvider,
			latest.provider,
		);
		const latestReference = attemptReference(latest);
		if (
			latestReference === null ||
			intent.promptPhoneNumbers[latestReference] === undefined
		) {
			differ(
				"phone_number",
				latest.id,
				intent.phoneNumber,
				latest.payerIdentifier,
			);
		}
		if (latest.status === "PENDING" || latest.providerReference !== null) {
			differ(
				"provider_transaction_id",
				latest.id,
				intent.providerTransactionId,
				latest.providerReference,
			);
		}
		differ("last_error", latest.id, intent.lastError, latest.lastError);
		differ(
			"dunning_attempt",
			latest.id,
			intent.dunningAttempt,
			latest.dunningAttempt,
		);
		differ(
			"status_checked_at",
			latest.id,
			intent.statusCheckedAt,
			latest.checkedAt,
		);
		differ(
			"reconciliation_required_at",
			latest.id,
			intent.reconciliationRequiredAt,
			latest.reconciliationRequiredAt,
		);
		if (intent.sendPhase !== null) {
			differ(
				"provider_metadata",
				latest.id,
				SEND_PHASE_ATTEMPT_STATUS[intent.sendPhase],
				latest.status,
			);
		}
	} else if (
		LIVE_INTENT_STATUSES[intent.status] === true &&
		intent.sendPhase !== null
	) {
		differ(
			"status",
			latest?.id ?? null,
			SEND_PHASE_ATTEMPT_STATUS[intent.sendPhase],
			latest?.status ?? null,
		);
	} else if (intent.status === "SUCCEEDED") {
		const successes = intent.attempts.filter(
			(attempt) => SUCCESS_ATTEMPT_STATUSES[attempt.status] === true,
		);
		if (successes.length === 0) {
			differ(
				"status",
				latest?.id ?? null,
				intent.status,
				latest?.status ?? null,
			);
		} else if (
			intent.providerTransactionId !== null &&
			!successes.some(
				(attempt) => attemptReference(attempt) === intent.providerTransactionId,
			)
		) {
			differ(
				"provider_transaction_id",
				successes[0]!.id,
				intent.providerTransactionId,
				attemptReference(successes[0]!),
			);
		}
	}

	for (const reference of intent.earlierCheckoutRequestIds) {
		const holder = intent.attempts.find(
			(attempt) => attemptReference(attempt) === reference,
		);
		if (!holder || isLiveAttempt(holder)) {
			differ(
				"provider_metadata",
				holder?.id ?? null,
				{ earlier_checkout_request_id: reference },
				holder ? { status: holder.status } : null,
			);
		}
	}
	for (const attempt of intent.attempts) {
		const reference = attemptReference(attempt);
		const phone =
			reference === null ? undefined : intent.promptPhoneNumbers[reference];
		if (phone !== undefined) {
			differ(
				"provider_metadata",
				attempt.id,
				{ prompt_phone_number: phone },
				{ prompt_phone_number: attempt.payerIdentifier },
			);
		}
	}
	return mismatches;
};

export const attemptIntentParity: Invariant = {
	id: "I11_ATTEMPT_INTENT_PARITY",
	severity: "HIGH",
	check: (snapshot) => {
		const intents = snapshot.paymentIntentAttempts;
		if (!intents) return [];
		const violations: Violation[] = [];
		for (const intent of [...intents].sort((a, b) =>
			a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		)) {
			if (intent.attempts.length === 0) continue;
			const reported = new Set<ParityColumn>();
			for (const mismatch of intentParityMismatches(intent)) {
				if (reported.has(mismatch.column)) continue;
				reported.add(mismatch.column);
				violations.push({
					invariant: "I11_ATTEMPT_INTENT_PARITY",
					severity: "HIGH",
					detail: `payment intent ${intent.id} column ${mismatch.column} differs from its payment attempts`,
					evidence: { paymentIntentId: intent.id, ...mismatch },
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
	attemptIntentParity,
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
