import type { QueryFn } from "@senly/schema/engine";
import {
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	PayoutStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";

import { isBalanceFundingIntent } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	CustomerBalancePosting,
	CustomerBalanceRow,
	InvoiceRow,
	LedgerLeg,
	PaymentReceiptAllocationRow,
	PaymentReceiptRow,
	RefundRow,
	Violation,
} from "@/core/invariants";
import {
	balanceRederivation,
	checkInvariants,
	clearingDebitHasReceipt,
	conservation,
	integerMoney,
	oneCapturePerSource,
	receiptAllocationsMatch,
	taxLiability,
	vatBasisStamped,
	vatConservationAccrual,
	vatConservationCash,
} from "@/core/invariants";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { DbRefund } from "@/core/types/db/schema/db";

import { PAYOUT_FEE_SOURCE, PAYOUT_SOURCE } from "./postings";
import { parseVatBasis, type VatBasis } from "./tax-allocation";

const findSuspectGroups = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Set<string>> => {
	const { countBy, sumBy } = getAdapterOperations(adapter);
	const legCounts = await countBy("ledger_entries", "entryGroupId");
	const sumByGroup = async (direction: LedgerDirection) =>
		new Map(
			(
				await sumBy("ledger_entries", "entryGroupId", "amount", [
					{ field: "direction", value: direction },
				])
			).map(({ key, sum }) => [String(key), sum]),
		);
	const debits = await sumByGroup(LedgerDirection.DEBIT);
	const credits = await sumByGroup(LedgerDirection.CREDIT);

	const suspects = new Set<string>();
	for (const { key, count } of legCounts) {
		const group = String(key);
		if (count < 2 || (debits.get(group) ?? 0) !== (credits.get(group) ?? 0)) {
			suspects.add(group);
		}
	}

	const nonPositive = await countBy("ledger_entries", "entryGroupId", [
		{ field: "amount", value: 0, operator: "lte" },
	]);
	for (const { key } of nonPositive) suspects.add(String(key));

	const currencies = await countBy("ledger_entries", "currency");
	if (currencies.length > 1) {
		const seen = new Set<string>();
		for (const { key: currency } of currencies) {
			const groups = await countBy("ledger_entries", "entryGroupId", [
				{ field: "currency", value: currency },
			]);
			for (const { key } of groups) {
				const group = String(key);
				if (seen.has(group)) suspects.add(group);
				seen.add(group);
			}
		}
	}
	return suspects;
};

const readGroupLegs = async (
	adapter: DBAdapter | DBTransactionAdapter,
	entryGroupId: string,
): Promise<LedgerLeg[]> => {
	const { count, findMany } = getAdapterOperations(adapter);
	const where = [{ field: "entryGroupId", value: entryGroupId }];
	const rows = await findMany("ledger_entries", where, {
		limit: await count("ledger_entries", where),
	});
	return rows.map((row) => ({
		entryGroupId: row.entryGroupId,
		account: row.account,
		direction: row.direction,
		amount: row.amount,
		currency: row.currency,
		sourceType: row.sourceType,
		sourceId: row.sourceId,
	}));
};

export interface VatTotalByCurrencyAndBasis {
	readonly currency: string;
	readonly basis: VatBasis;
	readonly credited: number;
	readonly debited: number;
	readonly balance: number;
}

const DIRECT_VAT_INVOICE_SOURCES: ReadonlySet<string> = new Set([
	"invoice",
	"invoice_tax_point",
	"invoice_void",
	"vat_bad_debt_relief",
]);

const ACCRUAL_ONLY_VAT_SOURCES: ReadonlySet<string> = new Set([
	"invoice_tax_point",
	"vat_bad_debt_relief",
]);

const refundInvoiceOwners = async (
	adapter: DBAdapter | DBTransactionAdapter,
	refundIds: readonly string[],
): Promise<Map<string, string>> => {
	const { findMany } = getAdapterOperations(adapter);
	const lookups = [...new Set(refundIds)].filter((id) => UUID_PATTERN.test(id));
	const refundToIntent = new Map<string, string>();
	for (let start = 0; start < lookups.length; start += PAYMENT_LOOKUP_BATCH) {
		const batch = lookups.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const rows = await findMany(
			"refunds",
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length },
		);
		for (const row of rows) {
			if (row.payment_intent_id) {
				refundToIntent.set(String(row.id), String(row.payment_intent_id));
			}
		}
	}
	const intentToInvoice = await invoiceOwners(adapter, "payment_intents", [
		...refundToIntent.values(),
	]);
	const owners = new Map<string, string>();
	for (const [refundId, intentId] of refundToIntent) {
		const invoiceId = intentToInvoice.get(intentId);
		if (invoiceId) owners.set(refundId, invoiceId);
	}
	return owners;
};

const balanceTransactionDetails = async (
	adapter: DBAdapter | DBTransactionAdapter,
	ids: readonly string[],
): Promise<Map<string, { invoiceId: string | null; type: string }>> => {
	const { findMany } = getAdapterOperations(adapter);
	const lookups = [...new Set(ids)].filter((id) => UUID_PATTERN.test(id));
	const details = new Map<string, { invoiceId: string | null; type: string }>();
	for (let start = 0; start < lookups.length; start += PAYMENT_LOOKUP_BATCH) {
		const batch = lookups.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const rows = await findMany(
			"customer_balance_transactions",
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length },
		);
		for (const row of rows) {
			details.set(String(row.id), {
				invoiceId: row.invoice_id ? String(row.invoice_id) : null,
				type: String(row.type),
			});
		}
	}
	return details;
};

const readVatReconciliationSnapshot = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<{ ledgerLegs: LedgerLeg[]; invoices: InvoiceRow[] }> => {
	const { findAll } = getAdapterOperations(adapter);
	const [entries, invoices, reliefs] = await Promise.all([
		findAll("ledger_entries", [
			{ field: "account", value: LedgerAccount.VAT_PAYABLE },
		]),
		findAll("invoices"),
		findAll("vat_bad_debt_reliefs"),
	]);
	const reliefByInvoice = new Map<string, number>();
	for (const relief of reliefs) {
		const id = String(relief.invoice_id);
		reliefByInvoice.set(
			id,
			(reliefByInvoice.get(id) ?? 0) + Number(relief.amount),
		);
	}

	const intentIds: string[] = [];
	const balanceIds: string[] = [];
	const creditNoteIds: string[] = [];
	const refundIds: string[] = [];
	for (const entry of entries) {
		const sourceType = String(entry.source_type);
		const sourceId = String(entry.source_id);
		if (sourceType === "payment_intent") intentIds.push(sourceId);
		else if (sourceType === "customer_balance_transaction") {
			balanceIds.push(sourceId);
		} else if (sourceType === "credit_note") {
			creditNoteIds.push(
				sourceId.endsWith(CREDIT_NOTE_VOID_SUFFIX)
					? sourceId.slice(0, -CREDIT_NOTE_VOID_SUFFIX.length)
					: sourceId,
			);
		} else if (sourceType === "refund") {
			refundIds.push(sourceId);
		}
	}

	const [intentOwners, balanceDetails, creditNoteOwners, refundOwners] =
		await Promise.all([
			invoiceOwners(adapter, "payment_intents", intentIds),
			balanceTransactionDetails(adapter, balanceIds),
			invoiceOwners(adapter, "credit_notes", creditNoteIds),
			refundInvoiceOwners(adapter, refundIds),
		]);

	const invoiceById = new Map(
		invoices.map((invoice) => [String(invoice.id), invoice]),
	);

	const ledgerLegs: LedgerLeg[] = entries.map((entry) => {
		const sourceType = String(entry.source_type);
		const sourceId = String(entry.source_id);
		let invoiceId: string | null = null;
		let balanceMovementType: string | null = null;
		if (DIRECT_VAT_INVOICE_SOURCES.has(sourceType)) {
			invoiceId = UUID_PATTERN.test(sourceId) ? sourceId : null;
		} else if (sourceType === "payment_intent") {
			invoiceId = intentOwners.get(sourceId) ?? null;
		} else if (sourceType === "customer_balance_transaction") {
			const detail = balanceDetails.get(sourceId);
			invoiceId = detail?.invoiceId ?? null;
			balanceMovementType = detail?.type ?? null;
		} else if (sourceType === "credit_note") {
			const noteId = sourceId.endsWith(CREDIT_NOTE_VOID_SUFFIX)
				? sourceId.slice(0, -CREDIT_NOTE_VOID_SUFFIX.length)
				: sourceId;
			invoiceId = creditNoteOwners.get(noteId) ?? null;
		} else if (sourceType === "refund") {
			invoiceId = refundOwners.get(sourceId) ?? null;
		}
		const invoice = invoiceId ? invoiceById.get(invoiceId) : undefined;
		const vatBasis: VatBasis =
			parseVatBasis(invoice?.vat_basis) ??
			(ACCRUAL_ONLY_VAT_SOURCES.has(sourceType) ? "accrual" : "cash");
		return {
			entryGroupId: String(entry.entry_group_id),
			account: LedgerAccount.VAT_PAYABLE,
			direction: entry.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
			amount: Number(entry.amount),
			currency: String(entry.currency),
			sourceType,
			sourceId,
			invoiceId,
			vatBasis,
			balanceMovementType,
		};
	});

	const invoiceRows: InvoiceRow[] = invoices.map((row) => ({
		id: String(row.id),
		subtotal: Number(row.subtotal),
		tax: Number(row.tax),
		discount: Number(row.discount),
		total: Number(row.total),
		amountPaid: Number(row.amount_paid),
		amountCredited: Number(row.amount_credited ?? 0),
		taxCredited: Number(row.tax_credited ?? 0),
		amountDue: Number(row.amount_due),
		status: String(row.status),
		currency: String(row.currency),
		finalizedAt: row.finalized_at ?? null,
		vatBasis: row.vat_basis ?? null,
		vatBadDebtRelief: reliefByInvoice.get(String(row.id)) ?? 0,
	}));

	return { ledgerLegs, invoices: invoiceRows };
};

export const readVatTotalsByCurrencyAndBasis = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<VatTotalByCurrencyAndBasis[]> => {
	const { ledgerLegs } = await readVatReconciliationSnapshot(adapter);
	const totals = new Map<
		string,
		{ currency: string; basis: VatBasis; credited: number; debited: number }
	>();
	for (const leg of ledgerLegs) {
		const basis: VatBasis = leg.vatBasis ?? "cash";
		const key = `${leg.currency}:${basis}`;
		const bucket = totals.get(key) ?? {
			currency: leg.currency,
			basis,
			credited: 0,
			debited: 0,
		};
		totals.set(key, bucket);
		if (leg.direction === "CREDIT") bucket.credited += leg.amount;
		else bucket.debited += leg.amount;
	}
	return [...totals.values()]
		.sort(
			(a, b) =>
				a.currency.localeCompare(b.currency) || a.basis.localeCompare(b.basis),
		)
		.map(({ currency, basis, credited, debited }) => ({
			currency,
			basis,
			credited,
			debited,
			balance: credited - debited,
		}));
};

type CurrencyTotals = ReadonlyMap<string, number>;

const toCurrencyTotals = (
	groups: Array<{ key: string | number; sum: number }>,
): CurrencyTotals =>
	new Map(groups.map(({ key, sum }) => [String(key), Number(sum)]));

const sameCurrencyTotals = (first: CurrencyTotals, second: CurrencyTotals) =>
	mismatchedCurrencies(first, second).length === 0;

const mismatchedCurrencies = (
	operational: CurrencyTotals,
	posted: CurrencyTotals,
) =>
	[...new Set([...operational.keys(), ...posted.keys()])]
		.sort()
		.map((currency) => ({
			currency,
			operational: operational.get(currency) ?? 0,
			posted: posted.get(currency) ?? 0,
		}))
		.filter(({ operational, posted }) => operational !== posted);

const sumLedger = async (
	adapter: DBAdapter | DBTransactionAdapter,
	where: { field: string; value: string | string[]; operator?: "in" }[],
): Promise<CurrencyTotals> =>
	toCurrencyTotals(
		await getAdapterOperations(adapter).sumBy(
			"ledger_entries",
			"currency",
			"amount",
			where,
		),
	);

const STABLE_READ_ATTEMPTS = 3;

const readBetweenEqualReads = async <O, T>(
	readOperational: () => Promise<O>,
	readPosted: () => Promise<T>,
	same: (first: O, second: O) => boolean = Object.is,
): Promise<{ operational: O; posted: T } | null> => {
	for (let attempt = 0; attempt < STABLE_READ_ATTEMPTS; attempt += 1) {
		const operational = await readOperational();
		const posted = await readPosted();
		if (same(await readOperational(), operational)) {
			return { operational, posted };
		}
	}
	return null;
};

const unstableReads = (check: string): Violation => ({
	invariant: "RECONCILIATION_UNSTABLE",
	severity: "WARNING",
	detail: "totals changed on every re-read; the check did not run",
	evidence: { check, attempts: STABLE_READ_ATTEMPTS },
});

const refundedX402Liability = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<CurrencyTotals> => {
	const { findAll, sumBy } = getAdapterOperations(adapter);
	const held = await findAll("x402_payments", [
		{ field: "status", value: "UNDELIVERED" },
		{ field: "kept_at", value: null },
	]);
	const refunds: DbRefund[] = [];
	for (const batch of chunkIds(
		held.map((payment) => payment.payment_intent_id),
	)) {
		refunds.push(
			...(await findAll("refunds", [
				{ field: "payment_intent_id", value: batch, operator: "in" },
				{ field: "status", value: RefundStatus.SUCCEEDED },
			])),
		);
	}
	const totals = new Map<string, number>();
	if (refunds.length === 0) return totals;
	const sumBySource = async (
		sourceType: string,
		ids: readonly string[],
		account: LedgerAccount,
		direction: LedgerDirection,
	) => {
		const sums = new Map<string, number>();
		for (const batch of chunkIds(
			ids.flatMap((id) => [
				id,
				addPrefix(sourceType === "refund" ? "refunds" : "payment_intents", id),
			]),
		)) {
			for (const { key, sum } of await sumBy(
				"ledger_entries",
				"source_id",
				"amount",
				[
					{ field: "source_type", value: sourceType },
					{ field: "source_id", value: batch, operator: "in" },
					{ field: "account", value: account },
					{ field: "direction", value: direction },
				],
			)) {
				const id = stripPrefix(String(key));
				sums.set(id, (sums.get(id) ?? 0) + Number(sum));
			}
		}
		return sums;
	};
	const refundIds = refunds.map((refund) => String(refund.id));
	const intentIds = [
		...new Set(refunds.map((refund) => String(refund.payment_intent_id))),
	];
	const liabilityDebits = await sumBySource(
		"refund",
		refundIds,
		LedgerAccount.CREDITS_LIABILITY,
		LedgerDirection.DEBIT,
	);
	const clearingCredits = await sumBySource(
		"refund",
		refundIds,
		LedgerAccount.PROVIDER_CLEARING,
		LedgerDirection.CREDIT,
	);
	const capturedClearing = await sumBySource(
		"payment_intent",
		intentIds,
		LedgerAccount.PROVIDER_CLEARING,
		LedgerDirection.DEBIT,
	);
	const intentAmounts = new Map<string, number>();
	for (const batch of chunkIds(intentIds)) {
		for (const intent of await findAll("payment_intents", [
			{ field: "id", value: batch, operator: "in" },
		])) {
			intentAmounts.set(String(intent.id), Number(intent.amount));
		}
	}
	const byIntent = new Map<
		string,
		{ currency: string; amount: number; debited: number; cleared: number }
	>();
	for (const refund of refunds) {
		const intentId = String(refund.payment_intent_id);
		const id = String(refund.id);
		const entry = byIntent.get(intentId) ?? {
			currency: String(refund.currency),
			amount: 0,
			debited: 0,
			cleared: 0,
		};
		entry.amount += Number(refund.amount);
		entry.debited += liabilityDebits.get(id) ?? 0;
		entry.cleared += clearingCredits.get(id) ?? 0;
		byIntent.set(intentId, entry);
	}
	for (const [intentId, entry] of byIntent) {
		const capturedExcess = Math.max(
			0,
			(capturedClearing.get(intentId) ?? 0) -
				(intentAmounts.get(intentId) ?? 0),
		);
		const returnedExcess = Math.max(
			0,
			Math.min(capturedExcess, entry.cleared - entry.amount),
		);
		totals.set(
			entry.currency,
			(totals.get(entry.currency) ?? 0) + entry.debited - returnedExcess,
		);
	}
	return totals;
};

const checkSourcePostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { sumBy } = getAdapterOperations(adapter);
	const violations: Violation[] = [];
	const clearing = (direction: LedgerDirection) =>
		sumLedger(adapter, [
			{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
			{ field: "direction", value: direction },
		]);
	const captured = await clearing(LedgerDirection.DEBIT);
	const released = await clearing(LedgerDirection.CREDIT);
	for (const currency of new Set([...captured.keys(), ...released.keys()])) {
		const clearingBalance =
			(captured.get(currency) ?? 0) - (released.get(currency) ?? 0);
		if (clearingBalance < 0) {
			violations.push({
				invariant: "I8_CLEARING_NON_NEGATIVE",
				severity: "CRITICAL",
				detail: "more money left provider clearing than was captured into it",
				evidence: { currency, clearingBalance },
			});
		}
	}

	const refunds = await readBetweenEqualReads(
		async () =>
			toCurrencyTotals(
				await sumBy("refunds", "currency", "amount", [
					{ field: "status", value: RefundStatus.SUCCEEDED },
				]),
			),
		async () => {
			const debited = await sumLedger(adapter, [
				{ field: "sourceType", value: "refund" },
				{ field: "direction", value: LedgerDirection.DEBIT },
				{
					field: "account",
					value: [
						LedgerAccount.REVENUE,
						LedgerAccount.DEFERRED_REVENUE,
						LedgerAccount.REFUNDS_PAYABLE,
						LedgerAccount.VAT_PAYABLE,
						LedgerAccount.CUSTOMER_BALANCE,
						LedgerAccount.ROUNDING_DIFFERENCES,
					],
					operator: "in",
				},
			]);
			const roundingCredited = await sumLedger(adapter, [
				{ field: "sourceType", value: "refund" },
				{ field: "direction", value: LedgerDirection.CREDIT },
				{ field: "account", value: LedgerAccount.ROUNDING_DIFFERENCES },
			]);
			const liabilityDebited = await refundedX402Liability(adapter);
			return new Map(
				[...new Set([...debited.keys(), ...liabilityDebited.keys()])].map(
					(currency) => [
						currency,
						(debited.get(currency) ?? 0) +
							(liabilityDebited.get(currency) ?? 0) -
							(roundingCredited.get(currency) ?? 0),
					],
				),
			);
		},
		sameCurrencyTotals,
	);
	if (!refunds) {
		violations.push(unstableReads("I9_REFUNDS_POSTED"));
	} else {
		for (const mismatch of mismatchedCurrencies(
			refunds.operational,
			refunds.posted,
		)) {
			violations.push({
				invariant: "I9_REFUNDS_POSTED",
				severity: "CRITICAL",
				detail:
					"succeeded refunds and refund postings disagree: a refund is posted twice, posted without succeeding, or succeeded without a posting",
				evidence: {
					currency: mismatch.currency,
					refundedOperational: mismatch.operational,
					refundedPosted: mismatch.posted,
				},
			});
		}
	}
	return violations;
};

const customerOwners = async (
	adapter: DBAdapter | DBTransactionAdapter,
	model:
		| "customer_balance_transactions"
		| "payment_intents"
		| "refunds"
		| "payouts",
	ids: readonly string[],
): Promise<Map<string, string>> => {
	const { findMany } = getAdapterOperations(adapter);
	const owners = new Map<string, string>();
	const lookups = [...new Set(ids)].filter((id) => UUID_PATTERN.test(id));
	for (let start = 0; start < lookups.length; start += PAYMENT_LOOKUP_BATCH) {
		const batch = lookups.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const rows = await findMany(
			model,
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length },
		);
		for (const row of rows) {
			if (row.customer_id) owners.set(String(row.id), String(row.customer_id));
		}
	}
	return owners;
};

const readAllCustomerBalances = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<CustomerBalanceRow[]> => {
	const { count, findMany } = getAdapterOperations(adapter);
	const total = await count("customer_balances");
	if (total === 0) return [];
	const rows = await findMany("customer_balances", [], { limit: total });
	return rows.map((row) => ({
		customerId: String(row.customer_id),
		currency: String(row.currency),
		balance: Number(row.balance),
	}));
};

const checkCustomerBalancePostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { findAll } = getAdapterOperations(adapter);
	const readState = async () => {
		const customerBalances = await readAllCustomerBalances(adapter);
		const balanceLegs = await findAll("ledger_entries", [
			{ field: "account", value: LedgerAccount.CUSTOMER_BALANCE },
		]);
		const sourceModels = [
			["customer_balance_transaction", "customer_balance_transactions"],
			["payment_intent", "payment_intents"],
			["refund", "refunds"],
			["payout", "payouts"],
		] as const;
		const ownersBySourceType = new Map<string, Map<string, string>>();
		for (const [sourceType, model] of sourceModels) {
			const ids = balanceLegs
				.filter((leg) => leg.sourceType === sourceType)
				.map((leg) => leg.sourceId);
			ownersBySourceType.set(
				sourceType,
				ids.length > 0 ? await customerOwners(adapter, model, ids) : new Map(),
			);
		}
		const customerBalancePostings: CustomerBalancePosting[] = [];
		const unresolved: Violation[] = [];
		for (const leg of balanceLegs) {
			const customerId = ownersBySourceType
				.get(leg.sourceType)
				?.get(leg.sourceId);
			if (!customerId) {
				unresolved.push({
					invariant: "I25_BALANCE_REDERIVATION",
					severity: "CRITICAL",
					detail:
						"CUSTOMER_BALANCE ledger entry does not resolve to a customer",
					evidence: {
						entryGroupId: leg.entryGroupId,
						sourceType: leg.sourceType,
						sourceId: leg.sourceId,
						currency: leg.currency,
						amount: Number(leg.amount),
					},
				});
				continue;
			}
			customerBalancePostings.push({
				customerId,
				currency: leg.currency,
				direction: leg.direction,
				amount: Number(leg.amount),
			});
		}
		const inFlightRefunds = await findAll("refunds", [
			{ field: "from_balance", value: true },
			{
				field: "status",
				value: [
					RefundStatus.PENDING,
					RefundStatus.PROCESSING,
					RefundStatus.FAILED,
				],
				operator: "in",
			},
		]);
		const inFlightPayouts = await findAll("payouts", [
			{ field: "from_balance", value: true },
			{
				field: "status",
				value: [PayoutStatus.PENDING, PayoutStatus.PROCESSING],
				operator: "in",
			},
		]);
		const customerBalanceHolds: CustomerBalanceRow[] = [
			...inFlightRefunds.map((refund) => ({
				customerId: String(refund.customer_id),
				currency: String(refund.currency),
				balance: Number(refund.amount),
			})),
			...inFlightPayouts.map((payout) => ({
				customerId: String(payout.customer_id),
				currency: String(payout.currency),
				balance: Number(payout.amount),
			})),
		];
		return {
			customerBalances,
			customerBalancePostings,
			customerBalanceHolds,
			unresolved,
		};
	};

	const signature = (rows: readonly CustomerBalanceRow[]) =>
		rows
			.map((row) => `${row.customerId}:${row.currency}:${row.balance}`)
			.sort()
			.join(",");

	const readBalanceMarker = async () => {
		const [balances, inFlightRefunds, inFlightPayouts] = await Promise.all([
			readAllCustomerBalances(adapter),
			findAll("refunds", [
				{ field: "from_balance", value: true },
				{
					field: "status",
					value: [
						RefundStatus.PENDING,
						RefundStatus.PROCESSING,
						RefundStatus.FAILED,
					],
					operator: "in",
				},
			]),
			findAll("payouts", [
				{ field: "from_balance", value: true },
				{
					field: "status",
					value: [PayoutStatus.PENDING, PayoutStatus.PROCESSING],
					operator: "in",
				},
			]),
		]);
		return [
			signature(balances),
			signature(
				inFlightRefunds.map((refund) => ({
					customerId: String(refund.customer_id),
					currency: String(refund.currency),
					balance: Number(refund.amount),
				})),
			),
			signature(
				inFlightPayouts.map((payout) => ({
					customerId: String(payout.customer_id),
					currency: String(payout.currency),
					balance: Number(payout.amount),
				})),
			),
		].join("|");
	};

	const first = await readState();
	const firstViolations = [
		...first.unresolved,
		...balanceRederivation.check(first),
	];
	if (firstViolations.length === 0) return [];

	const stable = await readBetweenEqualReads(
		() => readBalanceMarker(),
		() => readState(),
	);
	if (!stable) return [unstableReads("I25_BALANCE_REDERIVATION")];
	return [
		...stable.posted.unresolved,
		...balanceRederivation.check(stable.posted),
	];
};

const PAYMENT_LOOKUP_BATCH = 100;
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const checkPaymentPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { count, findMany, sumBy } = getAdapterOperations(adapter);
	const violations: Violation[] = [];
	const captures = await readBetweenEqualReads(
		() =>
			count("payment_intents", [
				{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
			]),
		() =>
			count("ledger_entries", [
				{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
				{ field: "source_type", value: "payment_intent" },
			]),
	);
	if (!captures) {
		violations.push(unstableReads("I11_CAPTURES_POSTED"));
	} else if (captures.posted < captures.operational) {
		violations.push({
			invariant: "I11_CAPTURES_POSTED",
			severity: "CRITICAL",
			detail: "a succeeded payment has no capture posting",
			evidence: {
				succeededPayments: captures.operational,
				capturePostings: captures.posted,
			},
		});
	}

	const captured = await sumBy("ledger_entries", "source_id", "amount", [
		{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
		{ field: "source_type", value: "payment_intent" },
	]);
	const capturedKeys = captured.map(({ key }) => String(key));
	const capturedIds = capturedKeys.filter((id) => UUID_PATTERN.test(id));
	for (const key of capturedKeys) {
		const intentId = stripPrefix(key);
		if (intentId !== key) {
			violations.push({
				invariant: "I11_CAPTURES_POSTED",
				severity: "CRITICAL",
				detail:
					"a payment has a second capture posting under its prefixed id and needs review",
				evidence: { paymentIntentId: intentId, sourceId: key },
			});
		}
	}
	for (
		let start = 0;
		start < capturedIds.length;
		start += PAYMENT_LOOKUP_BATCH
	) {
		const batch = capturedIds.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const unsucceeded = await findMany(
			"payment_intents",
			[
				{
					field: "id",
					value: batch,
					operator: "in",
				},
				{
					field: "status",
					value: PaymentIntentStatus.SUCCEEDED,
					operator: "ne",
				},
			],
			{ limit: batch.length },
		);
		for (const payment of unsucceeded) {
			violations.push({
				invariant: "I11_CAPTURES_POSTED",
				severity: "CRITICAL",
				detail: "a capture posting exists for a payment that did not succeed",
				evidence: { paymentIntentId: payment.id, status: payment.status },
			});
		}
	}

	const refunded = await sumBy("refunds", "payment_intent_id", "amount", [
		{ field: "status", value: RefundStatus.SUCCEEDED },
	]);
	for (let start = 0; start < refunded.length; start += PAYMENT_LOOKUP_BATCH) {
		const batch = refunded.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const payments = new Map(
			(
				await findMany(
					"payment_intents",
					[
						{
							field: "id",
							value: batch.map(({ key }) => String(key)),
							operator: "in",
						},
					],
					{ limit: batch.length },
				)
			).map((payment) => [payment.id, payment]),
		);
		for (const { key, sum } of batch) {
			const payment = payments.get(String(key));
			const captured =
				payment?.status === PaymentIntentStatus.SUCCEEDED
					? Number(payment.amount)
					: 0;
			if (Number(sum) > captured) {
				violations.push({
					invariant: "I12_REFUNDS_WITHIN_CAPTURE",
					severity: "CRITICAL",
					detail: "a payment was refunded more than it captured",
					evidence: {
						paymentIntentId: String(key),
						refunded: Number(sum),
						captured,
					},
				});
			}
		}
	}
	return violations;
};

const checkDeferredRevenue = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { sumBy } = getAdapterOperations(adapter);
	const deferred = await readBetweenEqualReads(
		async () =>
			toCurrencyTotals(
				await sumBy("revenue_recognition_slices", "currency", "amount", [
					{ field: "recognized_at", value: null },
				]),
			),
		async () => {
			const credited = await sumLedger(adapter, [
				{ field: "account", value: LedgerAccount.DEFERRED_REVENUE },
				{ field: "direction", value: LedgerDirection.CREDIT },
			]);
			const debited = await sumLedger(adapter, [
				{ field: "account", value: LedgerAccount.DEFERRED_REVENUE },
				{ field: "direction", value: LedgerDirection.DEBIT },
			]);
			return new Map(
				[...new Set([...credited.keys(), ...debited.keys()])].map(
					(currency) => [
						currency,
						(credited.get(currency) ?? 0) - (debited.get(currency) ?? 0),
					],
				),
			);
		},
		sameCurrencyTotals,
	);
	if (!deferred) return [unstableReads("I14_DEFERRED_REVENUE_SCHEDULED")];
	return mismatchedCurrencies(deferred.operational, deferred.posted).map(
		(mismatch) => ({
			invariant: "I14_DEFERRED_REVENUE_SCHEDULED",
			severity: "CRITICAL",
			detail:
				"the DEFERRED_REVENUE ledger account disagrees with the revenue still scheduled for recognition",
			evidence: {
				currency: mismatch.currency,
				scheduledForRecognition: mismatch.operational,
				deferredRevenuePosted: mismatch.posted,
			},
		}),
	);
};

const sumPaidPayouts = async (
	adapter: DBAdapter | DBTransactionAdapter,
	field: "amount" | "fee",
): Promise<CurrencyTotals> =>
	toCurrencyTotals(
		await getAdapterOperations(adapter).sumBy("payouts", "currency", field, [
			{
				field: field === "fee" ? "fee" : "succeeded_at",
				value: null,
				operator: "ne",
			},
		]),
	);

const checkPayoutPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const violations: Violation[] = [];
	const payouts = await readBetweenEqualReads(
		() => sumPaidPayouts(adapter, "amount"),
		() =>
			sumLedger(adapter, [
				{ field: "sourceType", value: PAYOUT_SOURCE },
				{ field: "direction", value: LedgerDirection.DEBIT },
				{
					field: "account",
					value: [
						LedgerAccount.PAYOUTS_PAYABLE,
						LedgerAccount.CUSTOMER_BALANCE,
					],
					operator: "in",
				},
			]),
		sameCurrencyTotals,
	);
	if (!payouts) {
		violations.push(unstableReads("I15_PAYOUTS_POSTED"));
	} else {
		for (const mismatch of mismatchedCurrencies(
			payouts.operational,
			payouts.posted,
		)) {
			violations.push({
				invariant: "I15_PAYOUTS_POSTED",
				severity: "CRITICAL",
				detail:
					"paid payouts and payout postings disagree: a payout is posted twice, posted without being paid, or paid without a posting",
				evidence: {
					currency: mismatch.currency,
					paidOperational: mismatch.operational,
					paidPosted: mismatch.posted,
				},
			});
		}
	}

	const fees = await readBetweenEqualReads(
		() => sumPaidPayouts(adapter, "fee"),
		() =>
			sumLedger(adapter, [
				{ field: "sourceType", value: PAYOUT_FEE_SOURCE },
				{ field: "direction", value: LedgerDirection.DEBIT },
				{ field: "account", value: LedgerAccount.PROVIDER_FEES },
			]),
		sameCurrencyTotals,
	);
	if (!fees) {
		violations.push(unstableReads("I16_PAYOUT_FEES_POSTED"));
	} else {
		for (const mismatch of mismatchedCurrencies(
			fees.operational,
			fees.posted,
		)) {
			violations.push({
				invariant: "I16_PAYOUT_FEES_POSTED",
				severity: "CRITICAL",
				detail:
					"payout fees and fee postings disagree: a fee is posted twice, posted without a payout, or recorded without a posting",
				evidence: {
					currency: mismatch.currency,
					feesOperational: mismatch.operational,
					feesPosted: mismatch.posted,
				},
			});
		}
	}
	return violations;
};

const receivableBySource = async (
	adapter: DBAdapter | DBTransactionAdapter,
	sourceType: string,
): Promise<Map<string, number>> => {
	const { sumBy } = getAdapterOperations(adapter);
	const net = new Map<string, number>();
	for (const direction of [LedgerDirection.DEBIT, LedgerDirection.CREDIT]) {
		const sums = await sumBy("ledger_entries", "source_id", "amount", [
			{ field: "account", value: LedgerAccount.CUSTOMER_RECEIVABLE },
			{ field: "source_type", value: sourceType },
			{ field: "direction", value: direction },
		]);
		for (const { key, sum } of sums) {
			const id = String(key);
			const signed =
				direction === LedgerDirection.DEBIT ? Number(sum) : -Number(sum);
			net.set(id, (net.get(id) ?? 0) + signed);
		}
	}
	return net;
};

const invoiceOwners = async (
	adapter: DBAdapter | DBTransactionAdapter,
	model: "payment_intents" | "customer_balance_transactions" | "credit_notes",
	ids: readonly string[],
): Promise<Map<string, string>> => {
	const { findMany } = getAdapterOperations(adapter);
	const owners = new Map<string, string>();
	const lookups = [...new Set(ids)].filter((id) => UUID_PATTERN.test(id));
	for (let start = 0; start < lookups.length; start += PAYMENT_LOOKUP_BATCH) {
		const batch = lookups.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const rows = await findMany(
			model,
			[{ field: "id", value: batch, operator: "in" }],
			{ limit: batch.length },
		);
		for (const row of rows) {
			if (row.invoice_id) owners.set(String(row.id), String(row.invoice_id));
		}
	}
	return owners;
};

const CREDIT_NOTE_VOID_SUFFIX = ":void";

const checkInvoiceReceivables = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const receivable = await receivableBySource(adapter, "invoice");
	const reliefReceivable = await receivableBySource(
		adapter,
		"vat_bad_debt_relief",
	);
	for (const [invoiceId, amount] of reliefReceivable) {
		if (receivable.has(invoiceId)) {
			receivable.set(invoiceId, (receivable.get(invoiceId) ?? 0) + amount);
		}
	}
	const addToInvoices = async (
		sourceType: string,
		model: "payment_intents" | "customer_balance_transactions" | "credit_notes",
		ownerIdOf: (sourceId: string) => string,
	) => {
		const bySource = await receivableBySource(adapter, sourceType);
		const owners = await invoiceOwners(
			adapter,
			model,
			[...bySource.keys()].map(ownerIdOf),
		);
		for (const [sourceId, amount] of bySource) {
			const invoiceId = owners.get(ownerIdOf(sourceId));
			if (invoiceId && receivable.has(invoiceId)) {
				receivable.set(invoiceId, (receivable.get(invoiceId) ?? 0) + amount);
			}
		}
	};
	await addToInvoices("payment_intent", "payment_intents", (id) => id);
	await addToInvoices(
		"customer_balance_transaction",
		"customer_balance_transactions",
		(id) => id,
	);
	await addToInvoices("credit_note", "credit_notes", (id) =>
		id.endsWith(CREDIT_NOTE_VOID_SUFFIX)
			? id.slice(0, -CREDIT_NOTE_VOID_SUFFIX.length)
			: id,
	);

	const { findMany } = getAdapterOperations(adapter);
	const violations: Violation[] = [];
	const invoiceIds = [...receivable.keys()].filter((id) =>
		UUID_PATTERN.test(id),
	);
	for (
		let start = 0;
		start < invoiceIds.length;
		start += PAYMENT_LOOKUP_BATCH
	) {
		const batch = invoiceIds.slice(start, start + PAYMENT_LOOKUP_BATCH);
		const invoices = await findMany(
			"invoices",
			[
				{ field: "id", value: batch, operator: "in" },
				{
					field: "status",
					value: [InvoiceStatus.OPEN, InvoiceStatus.PAID],
					operator: "in",
				},
			],
			{ limit: batch.length },
		);
		for (const invoice of invoices) {
			const remaining = receivable.get(String(invoice.id)) ?? 0;
			const amountDue = Number(invoice.amount_due);
			if (remaining < 0 || (amountDue === 0) !== (remaining === 0)) {
				violations.push({
					invariant: "I17_INVOICE_RECEIVABLE_MATCHES",
					severity: "CRITICAL",
					detail:
						remaining < 0
							? "the ledger holds more payments for an invoice than it was finalized for"
							: amountDue === 0
								? "an invoice is marked paid but the ledger still holds part of it unpaid"
								: "the ledger holds an invoice as paid but the invoice still shows an amount due",
					evidence: {
						invoiceId: String(invoice.id),
						status: invoice.status,
						amountPaid: Number(invoice.amount_paid),
						amountDue,
						ledgerReceivable: remaining,
					},
				});
			}
			const payable =
				Number(invoice.total) - Number(invoice.amount_credited ?? 0);
			if (
				invoice.status === InvoiceStatus.PAID &&
				Number(invoice.amount_paid) !== payable
			) {
				violations.push({
					invariant: "I17_INVOICE_RECEIVABLE_MATCHES",
					severity: "CRITICAL",
					detail:
						"a paid invoice's amount paid differs from its total less credit notes",
					evidence: {
						invoiceId: String(invoice.id),
						status: invoice.status,
						amountPaid: Number(invoice.amount_paid),
						payable,
						ledgerReceivable: remaining,
					},
				});
			}
		}
	}
	return violations;
};

const checkMeterCreditBalances = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { findAll } = getAdapterOperations(adapter);
	const keyOf = (row: { customer_id?: unknown; meter_id?: unknown }) =>
		`${row.customer_id}:${row.meter_id}`;
	const remaining = new Map<
		string,
		{ customerId: string; meterId: string; left: number }
	>();
	for (const row of await findAll("customer_meter_credit_remainders", [
		{ field: "remaining", value: 0, operator: "gt" },
	])) {
		const key = keyOf(row);
		const entry = remaining.get(key) ?? {
			customerId: String(row.customer_id),
			meterId: String(row.meter_id),
			left: 0,
		};
		entry.left += Number(row.remaining);
		remaining.set(key, entry);
	}
	const candidates: { customerId: string; meterId: string }[] = [];
	for (const balance of await findAll("customer_meter_credit_balances")) {
		const key = keyOf(balance);
		if (Number(balance.available) !== (remaining.get(key)?.left ?? 0)) {
			candidates.push({
				customerId: String(balance.customer_id),
				meterId: String(balance.meter_id),
			});
		}
		remaining.delete(key);
	}
	for (const { customerId, meterId } of remaining.values()) {
		candidates.push({ customerId, meterId });
	}

	const violations: Violation[] = [];
	for (const { customerId, meterId } of candidates) {
		const owner = [
			{ field: "customer_id", value: customerId },
			{ field: "meter_id", value: meterId },
		];
		const confirmed = await readBetweenEqualReads(
			async () =>
				Number(
					(await findAll("customer_meter_credit_balances", owner))[0]
						?.available ?? 0,
				),
			async () =>
				(
					await findAll("customer_meter_credit_remainders", [
						...owner,
						{ field: "remaining", value: 0, operator: "gt" },
					])
				).reduce((sum, row) => sum + Number(row.remaining), 0),
		);
		if (!confirmed) {
			violations.push(unstableReads("I18_METER_CREDITS_MATCH_GRANTS"));
		} else if (confirmed.operational !== confirmed.posted) {
			violations.push({
				invariant: "I18_METER_CREDITS_MATCH_GRANTS",
				severity: "CRITICAL",
				detail:
					"a customer's meter credit total differs from what remains on their credit grants",
				evidence: {
					customerId,
					meterId,
					available: confirmed.operational,
					remaining: confirmed.posted,
				},
			});
		}
	}
	return violations;
};

export const checkLedgerConservation = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const suspectLegs: LedgerLeg[] = [];
	for (const group of await findSuspectGroups(adapter)) {
		suspectLegs.push(...(await readGroupLegs(adapter, group)));
	}
	const vatSnapshot = await readVatReconciliationSnapshot(adapter);
	return [
		...checkInvariants({ ledgerLegs: suspectLegs }, [
			conservation,
			integerMoney,
		]),
		...checkInvariants(vatSnapshot, [
			taxLiability,
			vatBasisStamped,
			vatConservationCash,
			vatConservationAccrual,
		]),
		...(await checkSourcePostings(adapter)),
		...(await checkPaymentPostings(adapter)),
		...(await checkCustomerBalancePostings(adapter)),
		...(await checkDeferredRevenue(adapter)),
		...(await checkPayoutPostings(adapter)),
		...(await checkInvoiceReceivables(adapter)),
		...(await checkMeterCreditBalances(adapter)),
	];
};

export interface InflowReconciliationRange {
	readonly from: Date;
	readonly to: Date;
}

export interface InflowGroupTotal {
	readonly count: number;
	readonly baseUnits: bigint;
}

export interface InflowSuspenseTotal extends InflowGroupTotal {
	readonly oldestOccurredAt: Date | null;
}

export interface InflowReconciliationRow {
	readonly provider: string;
	readonly network: string;
	readonly assetId: string;
	readonly currency: string;
	readonly day: string;
	readonly receipts: {
		readonly settled: InflowGroupTotal;
		readonly ignored: InflowGroupTotal;
		readonly dropped: InflowGroupTotal;
		readonly suspense: InflowSuspenseTotal;
	};
	readonly settled: number;
	readonly clearingDebits: number;
	readonly difference: number;
	readonly receiptIds: readonly string[];
	readonly entryIds: readonly string[];
}

export interface InflowReceiptInput {
	readonly id: string;
	readonly provider: string;
	readonly network: string;
	readonly assetId: string;
	readonly assetAmount: string | bigint;
	readonly amount: number;
	readonly currency: string;
	readonly status: string;
	readonly occurredAt: Date;
	readonly settledAt: Date | null;
	readonly settledAmount: number | null;
	readonly settledCurrency: string | null;
}

export interface InflowAllocationInput {
	readonly receiptId: string;
	readonly paymentIntentId: string;
	readonly amount: number;
	readonly currency: string;
}

export interface InflowClearingEntryInput {
	readonly id: string;
	readonly direction: "DEBIT" | "CREDIT";
	readonly amount: number;
	readonly currency: string;
	readonly sourceType: string;
	readonly sourceId: string;
	readonly provider: string | null;
	readonly createdAt: Date;
}

export interface InflowCorrectionRefundInput {
	readonly id: string;
	readonly paymentIntentId: string;
}

export interface InflowAttemptFallbackInput {
	readonly paymentIntentId: string;
	readonly network: string;
	readonly assetId: string;
}

export interface InflowReconciliationSnapshot {
	readonly receipts: readonly InflowReceiptInput[];
	readonly allocations: readonly InflowAllocationInput[];
	readonly clearingEntries: readonly InflowClearingEntryInput[];
	readonly correctionRefunds: readonly InflowCorrectionRefundInput[];
	readonly attempts?: readonly InflowAttemptFallbackInput[];
}

const SUSPENSE_RECEIPT_STATUSES: ReadonlySet<string> = new Set([
	"DETECTED",
	"FINAL",
	"HELD",
	"UNMATCHED",
	"NEEDS_REVIEW",
]);

const utcDayKey = (date: Date): string => date.toISOString().slice(0, 10);

const inRange = (date: Date, range: InflowReconciliationRange): boolean =>
	date.getTime() >= range.from.getTime() && date.getTime() < range.to.getTime();

const parseUtcTimestamp = (raw: string): Date | null => {
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	const hasZone = /Z$|[+-]\d{2}:?\d{2}$/.test(trimmed);
	const normalized = hasZone ? trimmed : `${trimmed.replace(" ", "T")}Z`;
	const parsed = new Date(normalized);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
};

interface MutableInflowBucket {
	provider: string;
	network: string;
	assetId: string;
	currency: string;
	day: string;
	settledGroup: { count: number; baseUnits: bigint };
	ignoredGroup: { count: number; baseUnits: bigint };
	droppedGroup: { count: number; baseUnits: bigint };
	suspenseGroup: {
		count: number;
		baseUnits: bigint;
		oldestOccurredAt: Date | null;
	};
	settled: number;
	clearingDebits: number;
	receiptIds: Set<string>;
	entryIds: Set<string>;
}

export const computeInflowReconciliation = (
	snapshot: InflowReconciliationSnapshot,
	range: InflowReconciliationRange,
): InflowReconciliationRow[] => {
	const buckets = new Map<string, MutableInflowBucket>();
	const getBucket = (
		provider: string,
		network: string,
		assetId: string,
		currency: string,
		day: string,
	): MutableInflowBucket => {
		const key = `${provider}\0${network}\0${assetId}\0${currency}\0${day}`;
		const existing = buckets.get(key);
		if (existing) return existing;
		const created: MutableInflowBucket = {
			provider,
			network,
			assetId,
			currency,
			day,
			settledGroup: { count: 0, baseUnits: 0n },
			ignoredGroup: { count: 0, baseUnits: 0n },
			droppedGroup: { count: 0, baseUnits: 0n },
			suspenseGroup: { count: 0, baseUnits: 0n, oldestOccurredAt: null },
			settled: 0,
			clearingDebits: 0,
			receiptIds: new Set(),
			entryIds: new Set(),
		};
		buckets.set(key, created);
		return created;
	};

	const receiptById = new Map<string, InflowReceiptInput>();
	for (const receipt of snapshot.receipts) {
		receiptById.set(receipt.id, receipt);
		const currency = receipt.settledCurrency ?? receipt.currency;
		if (inRange(receipt.occurredAt, range)) {
			const bucket = getBucket(
				receipt.provider,
				receipt.network,
				receipt.assetId,
				currency,
				utcDayKey(receipt.occurredAt),
			);
			const baseUnits = BigInt(receipt.assetAmount);
			if (receipt.status === "SETTLED") {
				bucket.settledGroup.count += 1;
				bucket.settledGroup.baseUnits += baseUnits;
			} else if (receipt.status === "IGNORED") {
				bucket.ignoredGroup.count += 1;
				bucket.ignoredGroup.baseUnits += baseUnits;
			} else if (receipt.status === "DROPPED") {
				bucket.droppedGroup.count += 1;
				bucket.droppedGroup.baseUnits += baseUnits;
			} else if (SUSPENSE_RECEIPT_STATUSES.has(receipt.status)) {
				bucket.suspenseGroup.count += 1;
				bucket.suspenseGroup.baseUnits += baseUnits;
				if (
					bucket.suspenseGroup.oldestOccurredAt === null ||
					receipt.occurredAt.getTime() <
						bucket.suspenseGroup.oldestOccurredAt.getTime()
				) {
					bucket.suspenseGroup.oldestOccurredAt = receipt.occurredAt;
				}
			}
		}
		if (
			receipt.status === "SETTLED" &&
			receipt.settledAt !== null &&
			inRange(receipt.settledAt, range)
		) {
			const bucket = getBucket(
				receipt.provider,
				receipt.network,
				receipt.assetId,
				currency,
				utcDayKey(receipt.settledAt),
			);
			bucket.settled += receipt.settledAmount ?? receipt.amount;
			bucket.receiptIds.add(receipt.id);
		}
	}

	const allocationsByIntent = new Map<string, InflowAllocationInput[]>();
	for (const allocation of snapshot.allocations) {
		const list = allocationsByIntent.get(allocation.paymentIntentId);
		if (list) list.push(allocation);
		else allocationsByIntent.set(allocation.paymentIntentId, [allocation]);
	}

	const attemptByIntent = new Map<string, InflowAttemptFallbackInput>();
	for (const attempt of snapshot.attempts ?? []) {
		if (!attemptByIntent.has(attempt.paymentIntentId)) {
			attemptByIntent.set(attempt.paymentIntentId, attempt);
		}
	}

	const correctionRefundToIntent = new Map(
		snapshot.correctionRefunds.map((refund) => [
			refund.id,
			refund.paymentIntentId,
		]),
	);

	for (const entry of snapshot.clearingEntries) {
		if (!inRange(entry.createdAt, range)) continue;
		const day = utcDayKey(entry.createdAt);
		if (entry.direction === "DEBIT") {
			if (entry.sourceType === "customer_balance_transaction") continue;
			const linked =
				entry.sourceType === "payment_intent"
					? (allocationsByIntent.get(entry.sourceId) ?? [])
					: [];
			const resolvedReceipts = linked
				.map((allocation) => receiptById.get(allocation.receiptId))
				.filter((receipt): receipt is InflowReceiptInput => Boolean(receipt));
			const primary = resolvedReceipts[0];
			const attempt =
				entry.sourceType === "payment_intent"
					? attemptByIntent.get(entry.sourceId)
					: undefined;
			const bucket = getBucket(
				primary?.provider ?? entry.provider ?? "UNKNOWN",
				primary?.network ?? attempt?.network ?? "unknown",
				primary?.assetId ?? attempt?.assetId ?? entry.currency,
				entry.currency,
				day,
			);
			bucket.clearingDebits += entry.amount;
			bucket.entryIds.add(entry.id);
			for (const receipt of resolvedReceipts) {
				bucket.receiptIds.add(receipt.id);
			}
			continue;
		}
		if (entry.sourceType !== "refund") continue;
		const intentId = correctionRefundToIntent.get(entry.sourceId);
		if (!intentId) continue;
		const linked = allocationsByIntent.get(intentId) ?? [];
		const resolvedReceipts = linked
			.map((allocation) => receiptById.get(allocation.receiptId))
			.filter((receipt): receipt is InflowReceiptInput => Boolean(receipt));
		const primary = resolvedReceipts[0];
		const attempt = attemptByIntent.get(intentId);
		const bucket = getBucket(
			primary?.provider ?? entry.provider ?? "UNKNOWN",
			primary?.network ?? attempt?.network ?? "unknown",
			primary?.assetId ?? attempt?.assetId ?? entry.currency,
			entry.currency,
			day,
		);
		bucket.clearingDebits -= entry.amount;
		bucket.entryIds.add(entry.id);
		for (const receipt of resolvedReceipts) {
			bucket.receiptIds.add(receipt.id);
		}
	}

	return [...buckets.values()]
		.sort(
			(left, right) =>
				left.day.localeCompare(right.day) ||
				left.provider.localeCompare(right.provider) ||
				left.network.localeCompare(right.network) ||
				left.assetId.localeCompare(right.assetId) ||
				left.currency.localeCompare(right.currency),
		)
		.map((bucket) => ({
			provider: bucket.provider,
			network: bucket.network,
			assetId: bucket.assetId,
			currency: bucket.currency,
			day: bucket.day,
			receipts: {
				settled: bucket.settledGroup,
				ignored: bucket.ignoredGroup,
				dropped: bucket.droppedGroup,
				suspense: bucket.suspenseGroup,
			},
			settled: bucket.settled,
			clearingDebits: bucket.clearingDebits,
			difference: bucket.settled - bucket.clearingDebits,
			receiptIds: [...bucket.receiptIds].sort(),
			entryIds: [...bucket.entryIds].sort(),
		}));
};

const INFLOW_LOOKUP_BATCH = 500;

const chunkIds = (ids: readonly string[]): string[][] => {
	const unique = [...new Set(ids)];
	const chunks: string[][] = [];
	for (let index = 0; index < unique.length; index += INFLOW_LOOKUP_BATCH) {
		chunks.push(unique.slice(index, index + INFLOW_LOOKUP_BATCH));
	}
	return chunks;
};

const readDateCell = (
	value: Date | string | number | bigint | boolean | null | undefined,
): Date | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value;
	return parseUtcTimestamp(String(value));
};

export const reconcileInflows = async (
	adapter: DBAdapter | DBTransactionAdapter,
	range: InflowReconciliationRange,
): Promise<InflowReconciliationRow[]> => {
	const { findAll } = getAdapterOperations(adapter);
	const [clearingEntries, occurredReceipts, settledReceipts] =
		await Promise.all([
			findAll("ledger_entries", [
				{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
				{ field: "created_at", value: range.from, operator: "gte" },
				{ field: "created_at", value: range.to, operator: "lt" },
			]),
			findAll("payment_receipts", [
				{ field: "occurred_at", value: range.from, operator: "gte" },
				{ field: "occurred_at", value: range.to, operator: "lt" },
			]),
			findAll("payment_receipts", [
				{ field: "settled_at", value: range.from, operator: "gte" },
				{ field: "settled_at", value: range.to, operator: "lt" },
			]),
		]);

	const clearingIntentIds: string[] = [];
	const clearingRefundIds: string[] = [];
	for (const entry of clearingEntries) {
		if (
			entry.direction === LedgerDirection.DEBIT &&
			entry.source_type === "payment_intent"
		) {
			clearingIntentIds.push(String(entry.source_id));
		} else if (
			entry.direction === LedgerDirection.CREDIT &&
			entry.source_type === "refund"
		) {
			clearingRefundIds.push(String(entry.source_id));
		}
	}

	const correctionRefunds: Awaited<ReturnType<typeof findAll<"refunds">>> = [];
	for (const batch of chunkIds(clearingRefundIds)) {
		const rows = await findAll("refunds", [
			{ field: "id", value: batch, operator: "in" },
			{ field: "status", value: RefundStatus.SUCCEEDED },
			{ field: "reason", value: RefundReason.RESOLUTION_CORRECTION },
		]);
		correctionRefunds.push(...rows);
	}

	const relevantIntentIds = [
		...clearingIntentIds,
		...correctionRefunds.map((row) => String(row.payment_intent_id)),
	];
	const allocations: Awaited<
		ReturnType<typeof findAll<"payment_receipt_allocations">>
	> = [];
	const attempts: Awaited<ReturnType<typeof findAll<"payment_attempts">>> = [];
	for (const batch of chunkIds(relevantIntentIds)) {
		const [allocBatch, attemptBatch] = await Promise.all([
			findAll("payment_receipt_allocations", [
				{ field: "payment_intent_id", value: batch, operator: "in" },
			]),
			findAll("payment_attempts", [
				{ field: "payment_intent_id", value: batch, operator: "in" },
			]),
		]);
		allocations.push(...allocBatch);
		attempts.push(...attemptBatch);
	}

	const receiptsById = new Map<
		string,
		Awaited<ReturnType<typeof findAll<"payment_receipts">>>[number]
	>();
	for (const row of occurredReceipts) receiptsById.set(String(row.id), row);
	for (const row of settledReceipts) receiptsById.set(String(row.id), row);
	const missingReceiptIds = allocations
		.map((row) => String(row.receipt_id))
		.filter((id) => !receiptsById.has(id));
	for (const batch of chunkIds(missingReceiptIds)) {
		const extra = await findAll("payment_receipts", [
			{ field: "id", value: batch, operator: "in" },
		]);
		for (const row of extra) receiptsById.set(String(row.id), row);
	}

	const receipts = [...receiptsById.values()];
	return computeInflowReconciliation(
		{
			receipts: receipts.map((row) => ({
				id: String(row.id),
				provider: String(row.provider),
				network: String(row.network),
				assetId: String(row.asset_id),
				assetAmount: String(row.asset_amount),
				amount: Number(row.amount),
				currency: String(row.currency),
				status: String(row.status),
				occurredAt: readDateCell(row.occurred_at) ?? new Date(0),
				settledAt: readDateCell(row.settled_at),
				settledAmount:
					row.settled_amount === null || row.settled_amount === undefined
						? null
						: Number(row.settled_amount),
				settledCurrency: row.settled_currency
					? String(row.settled_currency)
					: null,
			})),
			allocations: allocations.map((row) => ({
				receiptId: String(row.receipt_id),
				paymentIntentId: String(row.payment_intent_id),
				amount: Number(row.amount),
				currency: String(row.currency),
			})),
			clearingEntries: clearingEntries.map((row) => ({
				id: String(row.id),
				direction: row.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
				amount: Number(row.amount),
				currency: String(row.currency),
				sourceType: String(row.source_type),
				sourceId: String(row.source_id),
				provider: row.provider ? String(row.provider) : null,
				createdAt: readDateCell(row.created_at) ?? new Date(0),
			})),
			correctionRefunds: correctionRefunds.map((row) => ({
				id: String(row.id),
				paymentIntentId: String(row.payment_intent_id),
			})),
			attempts: attempts.map((row) => ({
				paymentIntentId: String(row.payment_intent_id),
				network: String(row.network),
				assetId: String(row.asset_id),
			})),
		},
		range,
	);
};

export type InflowQueryResult = Awaited<ReturnType<QueryFn>>;

export type InflowQueryFn = QueryFn;

const formatSqlTimestamp = (
	date: Date,
	dialect: "postgres" | "mysql",
): string =>
	dialect === "postgres"
		? date.toISOString()
		: date.toISOString().slice(0, 23).replace("T", " ");

const utcSelectColumn = (
	dialect: "postgres" | "mysql",
	column: string,
	nullable = false,
): string => {
	if (dialect === "postgres") return column;
	const formatted = `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s.%fZ')`;
	return nullable
		? `CASE WHEN ${column} IS NULL THEN NULL ELSE ${formatted} END AS ${column}`
		: `${formatted} AS ${column}`;
};

const inPlaceholders = (
	dialect: "postgres" | "mysql",
	count: number,
	offset = 1,
): string =>
	Array.from({ length: count }, (_, index) =>
		dialect === "postgres" ? `$${offset + index}` : "?",
	).join(", ");

export const reconcileInflowsWithQuery = async (
	query: InflowQueryFn,
	dialect: "postgres" | "mysql",
	range: InflowReconciliationRange,
): Promise<InflowReconciliationRow[]> => {
	const p = (index: number) => (dialect === "postgres" ? `$${index}` : "?");
	const fromParam = formatSqlTimestamp(range.from, dialect);
	const toParam = formatSqlTimestamp(range.to, dialect);

	const clearingRows = (
		await query(
			`SELECT id, direction, amount, currency, source_type, source_id, provider, ${utcSelectColumn(dialect, "created_at")} FROM ledger_entries WHERE account = 'PROVIDER_CLEARING' AND created_at >= ${p(1)} AND created_at < ${p(2)}`,
			[fromParam, toParam],
		)
	).rows;

	const clearingIntentIds: string[] = [];
	const clearingRefundIds: string[] = [];
	for (const row of clearingRows) {
		const direction = String(row.direction);
		const sourceType = String(row.source_type);
		if (
			direction === LedgerDirection.DEBIT &&
			sourceType === "payment_intent"
		) {
			clearingIntentIds.push(String(row.source_id));
		} else if (
			direction === LedgerDirection.CREDIT &&
			sourceType === "refund"
		) {
			clearingRefundIds.push(String(row.source_id));
		}
	}

	const correctionRows: InflowQueryResult["rows"] = [];
	for (const batch of chunkIds(clearingRefundIds)) {
		const placeholders = inPlaceholders(dialect, batch.length);
		const result = await query(
			`SELECT id, payment_intent_id FROM refunds WHERE id IN (${placeholders}) AND status = 'SUCCEEDED' AND reason = 'RESOLUTION_CORRECTION'`,
			batch,
		);
		correctionRows.push(...result.rows);
	}

	const relevantIntentIds = [
		...clearingIntentIds,
		...correctionRows.map((row) => String(row.payment_intent_id)),
	];
	const allocationRows: InflowQueryResult["rows"] = [];
	const attemptRows: InflowQueryResult["rows"] = [];
	for (const batch of chunkIds(relevantIntentIds)) {
		const placeholders = inPlaceholders(dialect, batch.length);
		const allocResult = await query(
			`SELECT receipt_id, payment_intent_id, amount, currency FROM payment_receipt_allocations WHERE payment_intent_id IN (${placeholders})`,
			batch,
		);
		allocationRows.push(...allocResult.rows);
		const attemptResult = await query(
			`SELECT payment_intent_id, network, asset_id FROM payment_attempts WHERE payment_intent_id IN (${placeholders})`,
			batch,
		);
		attemptRows.push(...attemptResult.rows);
	}

	const receiptColumns = `id, provider, network, asset_id, asset_amount, amount, currency, status, ${utcSelectColumn(dialect, "occurred_at")}, ${utcSelectColumn(dialect, "settled_at", true)}, settled_amount, settled_currency`;
	const receiptById = new Map<string, InflowQueryResult["rows"][number]>();
	const windowReceiptRows = (
		await query(
			`SELECT ${receiptColumns} FROM payment_receipts WHERE (occurred_at >= ${p(1)} AND occurred_at < ${p(2)}) OR (settled_at >= ${p(3)} AND settled_at < ${p(4)})`,
			[fromParam, toParam, fromParam, toParam],
		)
	).rows;
	for (const row of windowReceiptRows) {
		receiptById.set(String(row.id), row);
	}
	const missingReceiptIds = allocationRows
		.map((row) => String(row.receipt_id))
		.filter((id) => !receiptById.has(id));
	for (const batch of chunkIds(missingReceiptIds)) {
		const placeholders = inPlaceholders(dialect, batch.length);
		const extra = await query(
			`SELECT ${receiptColumns} FROM payment_receipts WHERE id IN (${placeholders})`,
			batch,
		);
		for (const row of extra.rows) {
			receiptById.set(String(row.id), row);
		}
	}
	const receiptRows = [...receiptById.values()];

	return computeInflowReconciliation(
		{
			receipts: receiptRows.map((row) => ({
				id: String(row.id),
				provider: String(row.provider),
				network: String(row.network),
				assetId: String(row.asset_id),
				assetAmount: String(row.asset_amount),
				amount: Number(row.amount),
				currency: String(row.currency),
				status: String(row.status),
				occurredAt:
					(row.occurred_at instanceof Date
						? row.occurred_at
						: row.occurred_at === null || row.occurred_at === undefined
							? null
							: parseUtcTimestamp(String(row.occurred_at))) ?? new Date(0),
				settledAt:
					row.settled_at instanceof Date
						? row.settled_at
						: row.settled_at === null || row.settled_at === undefined
							? null
							: parseUtcTimestamp(String(row.settled_at)),
				settledAmount:
					row.settled_amount === null || row.settled_amount === undefined
						? null
						: Number(row.settled_amount),
				settledCurrency: row.settled_currency
					? String(row.settled_currency)
					: null,
			})),
			allocations: allocationRows.map((row) => ({
				receiptId: String(row.receipt_id),
				paymentIntentId: String(row.payment_intent_id),
				amount: Number(row.amount),
				currency: String(row.currency),
			})),
			clearingEntries: clearingRows.map((row) => ({
				id: String(row.id),
				direction:
					String(row.direction) === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
				amount: Number(row.amount),
				currency: String(row.currency),
				sourceType: String(row.source_type),
				sourceId: String(row.source_id),
				provider: row.provider ? String(row.provider) : null,
				createdAt:
					(row.created_at instanceof Date
						? row.created_at
						: row.created_at === null || row.created_at === undefined
							? null
							: parseUtcTimestamp(String(row.created_at))) ?? new Date(0),
			})),
			correctionRefunds: correctionRows.map((row) => ({
				id: String(row.id),
				paymentIntentId: String(row.payment_intent_id),
			})),
			attempts: attemptRows.map((row) => ({
				paymentIntentId: String(row.payment_intent_id),
				network: String(row.network),
				assetId: String(row.asset_id),
			})),
		},
		range,
	);
};

export const checkReceiptAllocationInvariants = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { findAll } = getAdapterOperations(adapter);
	const [
		clearingEntries,
		receipts,
		allocations,
		attempts,
		intents,
		correctionRefunds,
	] = await Promise.all([
		findAll("ledger_entries", [
			{ field: "account", value: LedgerAccount.PROVIDER_CLEARING },
		]),
		findAll("payment_receipts"),
		findAll("payment_receipt_allocations"),
		findAll("payment_attempts"),
		findAll("payment_intents"),
		findAll("refunds", [
			{ field: "status", value: RefundStatus.SUCCEEDED },
			{ field: "reason", value: RefundReason.RESOLUTION_CORRECTION },
		]),
	]);

	const ledgerLegs: LedgerLeg[] = clearingEntries.map((entry) => ({
		entryGroupId: String(entry.entry_group_id),
		account: LedgerAccount.PROVIDER_CLEARING,
		direction: entry.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
		amount: Number(entry.amount),
		currency: String(entry.currency),
		sourceType: String(entry.source_type),
		sourceId: String(entry.source_id),
		provider: entry.provider ? String(entry.provider) : null,
	}));

	const paymentReceipts: PaymentReceiptRow[] = receipts.map((row) => ({
		id: String(row.id),
		paymentIntentId: row.payment_intent_id
			? String(row.payment_intent_id)
			: null,
		status: String(row.status),
		settledAmount:
			row.settled_amount === null || row.settled_amount === undefined
				? null
				: Number(row.settled_amount),
		settledCurrency: row.settled_currency ? String(row.settled_currency) : null,
	}));

	const paymentReceiptAllocations: PaymentReceiptAllocationRow[] =
		allocations.map((row) => ({
			receiptId: String(row.receipt_id),
			paymentIntentId: String(row.payment_intent_id),
			attemptId: row.attempt_id ? String(row.attempt_id) : null,
			amount: Number(row.amount),
			currency: String(row.currency),
		}));

	const refunds: RefundRow[] = correctionRefunds.map((row) => ({
		id: String(row.id),
		paymentIntentId: String(row.payment_intent_id),
		status: String(row.status),
		reason: String(row.reason),
		amount: Number(row.amount),
		currency: String(row.currency),
	}));

	return checkInvariants(
		{
			ledgerLegs,
			paymentReceipts,
			paymentReceiptAllocations,
			paymentAttempts: attempts.map((row) => ({
				id: String(row.id),
				paymentIntentId: String(row.payment_intent_id),
				status: String(row.status),
				receiptId: row.receipt_id ? String(row.receipt_id) : null,
			})),
			paymentIntents: intents.map((row) => ({
				id: String(row.id),
				status: String(row.status),
				amount: Number(row.amount),
				invoiceId: row.invoice_id ? String(row.invoice_id) : null,
				kind: isBalanceFundingIntent({ metadata: row.metadata })
					? "balance_funding"
					: null,
			})),
			refunds,
		},
		[clearingDebitHasReceipt, receiptAllocationsMatch, oneCapturePerSource],
	);
};
