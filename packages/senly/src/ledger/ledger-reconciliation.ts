import type { Dialect, QueryFn } from "@senly/schema/engine";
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
import { getAdapterOperations, type ModelMap } from "@/core/db/hooks";
import {
	joinSql,
	rawSql,
	type SqlCell,
	type SqlQuery,
	type SqlRow,
	type SqlValue,
	sqlQuery,
} from "@/core/db/sql-query";
import { stripPrefix } from "@/core/db/utils";
import type {
	InvoiceRow,
	LedgerLeg,
	PaymentReceiptAllocationRow,
	PaymentReceiptRow,
	RefundRow,
	Violation,
} from "@/core/invariants";
import {
	ACCRUAL_ONLY_VAT_SOURCE_TYPES,
	ALLOWED_ACCRUAL_VAT_DEBIT_SOURCE_TYPES,
	ALLOWED_VAT_DEBIT_SOURCE_TYPES,
	balanceRederivation,
	checkInvariants,
	clearingDebitHasReceipt,
	conservation,
	INVOICE_DIRECT_VAT_SOURCE_TYPES,
	integerMoney,
	oneCapturePerSource,
	receiptAllocationsMatch,
	taxLiability,
	vatBasisStamped,
	vatConservationAccrual,
	vatConservationCash,
} from "@/core/invariants";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

import { PAYOUT_FEE_SOURCE, PAYOUT_SOURCE } from "./postings";
import type { VatBasis } from "./tax-allocation";

const toInteger = (value: InflowQueryResult["rows"][number][string]) =>
	exactInteger(value ?? 0);

const nullableText = (value: SqlCell | undefined): string | null =>
	value === null || value === undefined ? null : String(value);

const legDirection = (value: SqlCell | undefined): "DEBIT" | "CREDIT" =>
	value === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT";

const PREFIXED_ID =
	"^[^_]+_([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[1-9][0-9]*)$";

const matchesPattern = (
	dialect: Dialect,
	expression: SqlQuery,
	pattern: string,
): SqlQuery =>
	dialect === "postgres"
		? sqlQuery`${expression} ~ ${pattern}`
		: sqlQuery`REGEXP_LIKE(${expression}, ${pattern}, 'c')`;

const asText = (dialect: Dialect, column: string): SqlQuery =>
	rawSql(dialect === "postgres" ? `CAST(${column} AS text)` : column);

const idEquals = (
	dialect: Dialect,
	idColumn: string,
	reference: SqlQuery,
	{ anyCase = false } = {},
): SqlQuery =>
	dialect === "postgres"
		? sqlQuery`${asText(dialect, idColumn)} = ${anyCase ? sqlQuery`LOWER(${reference})` : reference}`
		: sqlQuery`${rawSql(idColumn)} = ${reference}`;

const valueList = (values: Iterable<SqlValue>): SqlQuery =>
	joinSql(
		[...values].map((value) => sqlQuery`${value}`),
		", ",
	);

const LEG_SOURCE_ID = rawSql("le.source_id");

const CREDIT_NOTE_VOID_SUFFIX = ":void";

const LEG_CREDIT_NOTE_ID = rawSql(
	`CASE WHEN le.source_id LIKE '%${CREDIT_NOTE_VOID_SUFFIX}' THEN SUBSTRING(le.source_id, 1, CHAR_LENGTH(le.source_id) - ${CREDIT_NOTE_VOID_SUFFIX.length}) ELSE le.source_id END`,
);

const SIGNED_LEG_AMOUNT = sqlQuery`CASE WHEN direction = ${LedgerDirection.DEBIT} THEN amount ELSE -amount END`;

const readSuspectLegs = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<LedgerLeg[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		() => sqlQuery`
SELECT entry_group_id, account, direction, amount, currency, source_type, source_id
FROM ledger_entries
WHERE entry_group_id IN (
	SELECT entry_group_id FROM (
		SELECT entry_group_id, currency,
			CASE WHEN COUNT(*) < 2 OR MIN(amount) <= 0 OR SUM(${SIGNED_LEG_AMOUNT}) <> 0
				THEN 1 ELSE 0 END AS invalid_group
		FROM ledger_entries
		GROUP BY entry_group_id, currency
	) AS currency_groups
	GROUP BY entry_group_id
	HAVING COUNT(*) > 1 OR MAX(invalid_group) = 1
)
ORDER BY entry_group_id, id`,
	);
	return rows.map((row) => ({
		entryGroupId: String(row.entry_group_id),
		account: String(row.account),
		direction: legDirection(row.direction),
		amount: toInteger(row.amount),
		currency: String(row.currency),
		sourceType: String(row.source_type),
		sourceId: String(row.source_id),
	}));
};

export interface VatTotalByCurrencyAndBasis {
	readonly currency: string;
	readonly basis: VatBasis;
	readonly credited: number;
	readonly debited: number;
	readonly balance: number;
}

const VAT_BASES: readonly VatBasis[] = ["cash", "accrual"];

const vatLegCtes = (dialect: Dialect): SqlQuery => sqlQuery`
vat_legs AS (
	SELECT le.id AS leg_id, le.entry_group_id AS entry_group_id,
		le.direction AS direction, le.amount AS amount, le.currency AS currency,
		le.source_type AS source_type, le.source_id AS source_id,
		CASE
			WHEN le.source_type IN (${valueList(INVOICE_DIRECT_VAT_SOURCE_TYPES)}) THEN le.source_id
			WHEN le.source_type = ${"payment_intent"} THEN ${asText(dialect, "pi.invoice_id")}
			WHEN le.source_type = ${"customer_balance_transaction"} THEN ${asText(dialect, "cbt.invoice_id")}
			WHEN le.source_type = ${"credit_note"} THEN ${asText(dialect, "cn.invoice_id")}
			WHEN le.source_type = ${"refund"} THEN ${asText(dialect, "rpi.invoice_id")}
		END AS invoice_id,
		CASE WHEN le.source_type = ${"customer_balance_transaction"} THEN ${asText(dialect, "cbt.type")} END AS movement_type
	FROM ledger_entries le
	LEFT JOIN payment_intents pi
		ON le.source_type = ${"payment_intent"} AND ${idEquals(dialect, "pi.id", LEG_SOURCE_ID)}
	LEFT JOIN customer_balance_transactions cbt
		ON le.source_type = ${"customer_balance_transaction"} AND ${idEquals(dialect, "cbt.id", LEG_SOURCE_ID)}
	LEFT JOIN credit_notes cn
		ON le.source_type = ${"credit_note"} AND ${idEquals(dialect, "cn.id", LEG_CREDIT_NOTE_ID)}
	LEFT JOIN refunds r
		ON le.source_type = ${"refund"} AND ${idEquals(dialect, "r.id", LEG_SOURCE_ID)}
	LEFT JOIN payment_intents rpi ON rpi.id = r.payment_intent_id
	WHERE le.account = ${LedgerAccount.VAT_PAYABLE}
),
owned_vat_legs AS (
	SELECT v.leg_id AS leg_id, v.entry_group_id AS entry_group_id,
		v.direction AS direction, v.amount AS amount, v.currency AS currency,
		v.source_type AS source_type, v.source_id AS source_id,
		v.invoice_id AS invoice_id, v.movement_type AS movement_type,
		${asText(dialect, "i.id")} AS owner_id, i.vat_basis AS owner_basis,
		i.currency AS owner_currency,
		CASE
			WHEN i.vat_basis IN (${valueList(VAT_BASES)}) THEN i.vat_basis
			WHEN v.source_type IN (${valueList(ACCRUAL_ONLY_VAT_SOURCE_TYPES)}) THEN ${"accrual"}
			ELSE ${"cash"}
		END AS basis
	FROM vat_legs v
	LEFT JOIN invoices i ON ${idEquals(dialect, "i.id", rawSql("v.invoice_id"))}
)`;

const DISALLOWED_VAT_DEBIT = sqlQuery`(o.direction = ${LedgerDirection.DEBIT} AND (
	(o.basis = ${"accrual"} AND o.source_type NOT IN (${valueList(ALLOWED_ACCRUAL_VAT_DEBIT_SOURCE_TYPES)}))
	OR (o.basis = ${"cash"} AND o.source_type NOT IN (${valueList(ALLOWED_VAT_DEBIT_SOURCE_TYPES)}))))`;

const VAT_COLLECTION_CREDIT = sqlQuery`(o.direction = ${LedgerDirection.CREDIT} AND (
	o.source_type = ${"payment_intent"}
	OR (o.source_type = ${"customer_balance_transaction"}
		AND (o.movement_type IS NULL OR o.movement_type = ${"INVOICE_APPLIED"}))))`;

const VAT_INVOICE_BREAKS_RULE = sqlQuery`(net < 0 OR net > tax_target
	OR (vat_basis = ${"cash"} AND (
		(amount_paid = 0 AND net <> 0)
		OR (status = ${InvoiceStatus.VOID} AND net <> 0)
		OR (status = ${InvoiceStatus.PAID} AND debited = 0 AND credited <> tax_target)))
	OR (vat_basis = ${"accrual"} AND (
		(relief_debited = 0 AND recorded_relief = 0 AND collection_legs > 0)
		OR (status = ${InvoiceStatus.VOID} AND net <> 0)
		OR (status IN (${InvoiceStatus.OPEN}, ${InvoiceStatus.PAID})
			AND balance_credit_note_debited = 0
			AND NOT (status = ${InvoiceStatus.PAID} AND credit_note_debited > tax_credited)
			AND net <> tax_target)
		OR (status = ${InvoiceStatus.UNCOLLECTIBLE} AND (
			relief_debited <> recorded_relief
			OR ((relief_debited > 0 OR recorded_relief > 0) AND collection_credited > relief_debited)
			OR (balance_credit_note_debited = 0
				AND net <> tax_target - relief_debited
					+ CASE WHEN relief_debited > 0 OR recorded_relief > 0 THEN collection_credited ELSE 0 END))))))`;

const vatLegFromRow = (row: SqlRow): LedgerLeg => ({
	entryGroupId: String(row.entry_group_id),
	account: LedgerAccount.VAT_PAYABLE,
	direction: legDirection(row.direction),
	amount: toInteger(row.amount),
	currency: String(row.currency),
	sourceType: String(row.source_type),
	sourceId: String(row.source_id),
	invoiceId: nullableText(row.leg_invoice_id),
	vatBasis: row.basis === "accrual" ? "accrual" : "cash",
	balanceMovementType: nullableText(row.movement_type),
});

const vatInvoiceFromRow = (row: SqlRow): InvoiceRow => ({
	id: String(row.invoice_id),
	subtotal: toInteger(row.invoice_subtotal),
	tax: toInteger(row.invoice_tax),
	discount: toInteger(row.invoice_discount),
	total: toInteger(row.invoice_total),
	amountPaid: toInteger(row.invoice_amount_paid),
	amountCredited: toInteger(row.invoice_amount_credited),
	taxCredited: toInteger(row.invoice_tax_credited),
	amountDue: toInteger(row.invoice_amount_due),
	status: String(row.invoice_status),
	currency: String(row.invoice_currency),
	vatBasis: nullableText(row.invoice_vat_basis),
	vatBadDebtRelief: toInteger(row.invoice_relief),
});

// Folding the legs SQL cleared into one leg per currency, basis and direction keeps the invariants' per-currency totals exact without reading those legs; the fold carries an allowed debit source so it raises no leg finding.
const FOLDED_VAT_SOURCE = "vat_remittance";

const foldClearedVatLegs = (
	loaded: readonly LedgerLeg[],
	totals: readonly SqlRow[],
): LedgerLeg[] => {
	const keyOf = (
		currency: string,
		basis: SqlCell | undefined,
		direction: string,
	) => `${currency}\0${String(basis)}\0${direction}`;
	const loadedTotals = new Map<string, number>();
	for (const leg of loaded) {
		const key = keyOf(leg.currency, leg.vatBasis, leg.direction);
		loadedTotals.set(key, toInteger((loadedTotals.get(key) ?? 0) + leg.amount));
	}
	return totals.flatMap((row) => {
		const currency = String(row.currency);
		const direction = legDirection(row.direction);
		const amount =
			toInteger(row.amount) -
			(loadedTotals.get(keyOf(currency, row.basis, direction)) ?? 0);
		return amount === 0
			? []
			: [
					{
						entryGroupId: "",
						account: LedgerAccount.VAT_PAYABLE,
						direction,
						amount,
						currency,
						sourceType: FOLDED_VAT_SOURCE,
						sourceId: "",
						invoiceId: null,
						vatBasis: row.basis === "accrual" ? "accrual" : "cash",
						balanceMovementType: null,
					},
				];
	});
};

const checkVatPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { selectRows } = getAdapterOperations(adapter);
	const unstamped = await selectRows(
		(dialect) => sqlQuery`
SELECT ${asText(dialect, "id")} AS id, status, vat_basis, finalized_at,
	subtotal, tax, discount, total, amount_paid, amount_due
FROM invoices
WHERE (vat_basis IS NOT NULL AND vat_basis NOT IN (${valueList(VAT_BASES)}))
	OR (finalized_at IS NOT NULL AND vat_basis IS NULL)
	OR ((finalized_at IS NULL OR status = ${InvoiceStatus.DRAFT}) AND vat_basis IS NOT NULL)
ORDER BY id`,
	);
	const rows = await selectRows(
		(dialect) => sqlQuery`
WITH ${vatLegCtes(dialect)},
invoice_vat AS (
	SELECT o.owner_id AS owner_id,
		SUM(CASE WHEN o.direction = ${LedgerDirection.CREDIT} THEN o.amount ELSE 0 END) AS credited,
		SUM(CASE WHEN o.direction = ${LedgerDirection.DEBIT} THEN o.amount ELSE 0 END) AS debited,
		SUM(CASE WHEN o.direction = ${LedgerDirection.DEBIT} AND o.source_type = ${"vat_bad_debt_relief"} THEN o.amount ELSE 0 END) AS relief_debited,
		SUM(CASE WHEN o.direction = ${LedgerDirection.DEBIT} AND o.source_type = ${"customer_balance_transaction"} THEN o.amount ELSE 0 END) AS balance_credit_note_debited,
		SUM(CASE WHEN o.direction = ${LedgerDirection.DEBIT} AND o.source_type = ${"credit_note"} THEN o.amount ELSE 0 END) AS credit_note_debited,
		SUM(CASE WHEN ${VAT_COLLECTION_CREDIT} THEN o.amount ELSE 0 END) AS collection_credited,
		SUM(CASE WHEN ${VAT_COLLECTION_CREDIT} THEN 1 ELSE 0 END) AS collection_legs
	FROM owned_vat_legs o
	WHERE o.owner_basis IN (${valueList(VAT_BASES)}) AND o.owner_currency = o.currency
	GROUP BY o.owner_id
),
recorded_relief AS (
	SELECT invoice_id, currency, SUM(amount) AS recorded
	FROM vat_bad_debt_reliefs
	GROUP BY invoice_id, currency
),
vat_invoices AS (
	SELECT ${asText(dialect, "i.id")} AS id, i.vat_basis AS vat_basis,
		i.status AS status, i.currency AS currency, i.subtotal AS subtotal,
		i.tax AS tax, i.discount AS discount, i.total AS total,
		i.amount_paid AS amount_paid,
		COALESCE(i.amount_credited, 0) AS amount_credited,
		COALESCE(i.tax_credited, 0) AS tax_credited, i.amount_due AS amount_due,
		i.tax - COALESCE(i.tax_credited, 0) AS tax_target,
		COALESCE(t.credited, 0) AS credited, COALESCE(t.debited, 0) AS debited,
		COALESCE(t.credited, 0) - COALESCE(t.debited, 0) AS net,
		COALESCE(t.relief_debited, 0) AS relief_debited,
		COALESCE(t.balance_credit_note_debited, 0) AS balance_credit_note_debited,
		COALESCE(t.credit_note_debited, 0) AS credit_note_debited,
		COALESCE(t.collection_credited, 0) AS collection_credited,
		COALESCE(t.collection_legs, 0) AS collection_legs,
		COALESCE(rr.recorded, 0) AS recorded_relief
	FROM invoices i
	LEFT JOIN invoice_vat t ON t.owner_id = ${asText(dialect, "i.id")}
	LEFT JOIN recorded_relief rr ON rr.invoice_id = i.id AND rr.currency = i.currency
	WHERE i.vat_basis IN (${valueList(VAT_BASES)})
),
flagged_owners AS (
	SELECT o.owner_id AS id FROM owned_vat_legs o
	WHERE o.owner_basis IN (${valueList(VAT_BASES)}) AND (
		${DISALLOWED_VAT_DEBIT}
		OR o.owner_currency <> o.currency
		OR (o.owner_basis = ${"cash"} AND o.source_type IN (${valueList(ACCRUAL_ONLY_VAT_SOURCE_TYPES)})))
),
suspect_invoices AS (
	SELECT * FROM vat_invoices
	WHERE ${VAT_INVOICE_BREAKS_RULE} OR id IN (SELECT id FROM flagged_owners)
)
SELECT 'invoice' AS row_kind, vi.id AS invoice_id, vi.status AS invoice_status,
	vi.currency AS invoice_currency, vi.vat_basis AS invoice_vat_basis,
	vi.subtotal AS invoice_subtotal, vi.tax AS invoice_tax,
	vi.discount AS invoice_discount, vi.total AS invoice_total,
	vi.amount_paid AS invoice_amount_paid,
	vi.amount_credited AS invoice_amount_credited,
	vi.tax_credited AS invoice_tax_credited, vi.amount_due AS invoice_amount_due,
	vi.recorded_relief AS invoice_relief,
	o.entry_group_id AS entry_group_id, o.direction AS direction,
	o.amount AS amount, o.currency AS currency, o.source_type AS source_type,
	o.source_id AS source_id, o.invoice_id AS leg_invoice_id, o.basis AS basis,
	o.movement_type AS movement_type
FROM suspect_invoices vi
LEFT JOIN owned_vat_legs o ON 1 = 0
UNION ALL
SELECT 'leg', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
	o.entry_group_id, o.direction, o.amount, o.currency, o.source_type,
	o.source_id, o.invoice_id, o.basis, o.movement_type
FROM owned_vat_legs o
WHERE ((o.owner_basis IS NULL OR o.owner_basis NOT IN (${valueList(VAT_BASES)}))
		AND ${DISALLOWED_VAT_DEBIT})
	OR o.invoice_id IN (SELECT id FROM suspect_invoices)
UNION ALL
SELECT 'total', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
	NULL, o.direction, SUM(o.amount), o.currency, NULL, NULL, NULL, o.basis, NULL
FROM owned_vat_legs o
GROUP BY o.currency, o.basis, o.direction
ORDER BY row_kind, invoice_id, entry_group_id, source_id`,
	);

	const invoices = new Map<string, InvoiceRow>();
	const legs: LedgerLeg[] = [];
	const totals: SqlRow[] = [];
	for (const row of rows) {
		if (row.row_kind === "total") {
			totals.push(row);
			continue;
		}
		if (row.row_kind === "invoice" && !invoices.has(String(row.invoice_id))) {
			invoices.set(String(row.invoice_id), vatInvoiceFromRow(row));
		}
		if (row.entry_group_id !== null && row.entry_group_id !== undefined) {
			legs.push(vatLegFromRow(row));
		}
	}
	const snapshot = {
		ledgerLegs: [...legs, ...foldClearedVatLegs(legs, totals)],
		invoices: [...invoices.values()],
	};
	return [
		...taxLiability.check(snapshot),
		...vatBasisStamped.check({
			invoices: unstamped.map((row) => ({
				id: String(row.id),
				subtotal: toInteger(row.subtotal),
				tax: toInteger(row.tax),
				discount: toInteger(row.discount),
				total: toInteger(row.total),
				amountPaid: toInteger(row.amount_paid),
				amountDue: toInteger(row.amount_due),
				status: String(row.status),
				finalizedAt: row.finalized_at ? String(row.finalized_at) : null,
				vatBasis: nullableText(row.vat_basis),
			})),
		}),
		...vatConservationCash.check(snapshot),
		...vatConservationAccrual.check(snapshot),
	];
};

export const readVatTotalsByCurrencyAndBasis = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<VatTotalByCurrencyAndBasis[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		(dialect) => sqlQuery`
WITH ${vatLegCtes(dialect)}
SELECT o.currency AS currency, o.basis AS basis,
	SUM(CASE WHEN o.direction = ${LedgerDirection.CREDIT} THEN o.amount ELSE 0 END) AS credited,
	SUM(CASE WHEN o.direction = ${LedgerDirection.DEBIT} THEN o.amount ELSE 0 END) AS debited
FROM owned_vat_legs o
GROUP BY o.currency, o.basis`,
	);
	return rows
		.map((row) => {
			const credited = toInteger(row.credited);
			const debited = toInteger(row.debited);
			const basis: VatBasis = row.basis === "accrual" ? "accrual" : "cash";
			return {
				currency: String(row.currency),
				basis,
				credited,
				debited,
				balance: credited - debited,
			};
		})
		.sort(
			(a, b) =>
				a.currency.localeCompare(b.currency) || a.basis.localeCompare(b.basis),
		);
};

const checkClearingBalance = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		() => sqlQuery`
SELECT currency, SUM(${SIGNED_LEG_AMOUNT}) AS balance
FROM ledger_entries
WHERE account = ${LedgerAccount.PROVIDER_CLEARING}
GROUP BY currency
HAVING SUM(${SIGNED_LEG_AMOUNT}) < 0
ORDER BY currency`,
	);
	return rows.map((row) => ({
		invariant: "I8_CLEARING_NON_NEGATIVE",
		severity: "CRITICAL",
		detail: "more money left provider clearing than was captured into it",
		evidence: {
			currency: String(row.currency),
			clearingBalance: toInteger(row.balance),
		},
	}));
};

const REFUND_POSTED_ACCOUNTS = [
	LedgerAccount.REVENUE,
	LedgerAccount.DEFERRED_REVENUE,
	LedgerAccount.REFUNDS_PAYABLE,
	LedgerAccount.VAT_PAYABLE,
	LedgerAccount.CUSTOMER_BALANCE,
	LedgerAccount.ROUNDING_DIFFERENCES,
];

const checkRefundPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		(dialect) => sqlQuery`
WITH held_refunds AS (
	SELECT r.id AS refund_id, r.payment_intent_id AS payment_intent_id,
		r.currency AS currency, r.amount AS amount
	FROM refunds r
	WHERE r.status = ${RefundStatus.SUCCEEDED}
		AND r.payment_intent_id IN (
			SELECT x.payment_intent_id FROM x402_payments x
			WHERE x.status = ${"UNDELIVERED"} AND x.kept_at IS NULL)
),
held_refund_legs AS (
	SELECT h.refund_id AS refund_id,
		SUM(CASE WHEN le.account = ${LedgerAccount.CREDITS_LIABILITY} AND le.direction = ${LedgerDirection.DEBIT} THEN le.amount ELSE 0 END) AS debited,
		SUM(CASE WHEN le.account = ${LedgerAccount.PROVIDER_CLEARING} AND le.direction = ${LedgerDirection.CREDIT} THEN le.amount ELSE 0 END) AS cleared
	FROM held_refunds h
	JOIN ledger_entries le ON le.source_type = ${"refund"}
		AND le.source_id = ${asText(dialect, "h.refund_id")}
		AND le.currency = h.currency
	GROUP BY h.refund_id
),
held_intents AS (
	SELECT h.payment_intent_id AS payment_intent_id, h.currency AS currency,
		SUM(h.amount) AS amount, SUM(COALESCE(l.debited, 0)) AS debited,
		SUM(COALESCE(l.cleared, 0)) AS cleared
	FROM held_refunds h
	LEFT JOIN held_refund_legs l ON l.refund_id = h.refund_id
	GROUP BY h.payment_intent_id, h.currency
),
held_captures AS (
	SELECT hi.payment_intent_id AS payment_intent_id, hi.currency AS currency,
		SUM(le.amount) AS captured
	FROM (SELECT DISTINCT payment_intent_id, currency FROM held_refunds) hi
	JOIN ledger_entries le ON le.source_type = ${"payment_intent"}
		AND le.account = ${LedgerAccount.PROVIDER_CLEARING}
		AND le.direction = ${LedgerDirection.DEBIT}
		AND le.source_id = ${asText(dialect, "hi.payment_intent_id")}
		AND le.currency = hi.currency
	GROUP BY hi.payment_intent_id, hi.currency
),
held_liability AS (
	SELECT hi.currency AS currency,
		SUM(hi.debited - GREATEST(0, LEAST(
			GREATEST(0, COALESCE(c.captured, 0) - COALESCE(pi.amount, 0)),
			hi.cleared - hi.amount))) AS amount
	FROM held_intents hi
	LEFT JOIN held_captures c
		ON c.payment_intent_id = hi.payment_intent_id AND c.currency = hi.currency
	LEFT JOIN payment_intents pi
		ON pi.id = hi.payment_intent_id AND pi.currency = hi.currency
	GROUP BY hi.currency
)
SELECT currency, SUM(operational) AS operational,
	CASE WHEN MAX(is_posted) = 1 THEN SUM(posted) ELSE 0 END AS posted
FROM (
	SELECT currency, amount AS operational, 0 AS posted, 0 AS is_posted
	FROM refunds WHERE status = ${RefundStatus.SUCCEEDED}
	UNION ALL
	SELECT currency, 0, amount, 1 FROM ledger_entries
	WHERE source_type = ${"refund"} AND direction = ${LedgerDirection.DEBIT}
		AND account IN (${valueList(REFUND_POSTED_ACCOUNTS)})
	UNION ALL
	SELECT currency, 0, -amount, 0 FROM ledger_entries
	WHERE source_type = ${"refund"} AND direction = ${LedgerDirection.CREDIT}
		AND account = ${LedgerAccount.ROUNDING_DIFFERENCES}
	UNION ALL
	SELECT currency, 0, amount, 1 FROM held_liability
) refunded
GROUP BY currency
HAVING SUM(operational) <> CASE WHEN MAX(is_posted) = 1 THEN SUM(posted) ELSE 0 END
ORDER BY currency`,
	);
	return rows.map((row) => ({
		invariant: "I9_REFUNDS_POSTED",
		severity: "CRITICAL",
		detail:
			"succeeded refunds and refund postings disagree: a refund is posted twice, posted without succeeding, or succeeded without a posting",
		evidence: {
			currency: String(row.currency),
			refundedOperational: toInteger(row.operational),
			refundedPosted: toInteger(row.posted),
		},
	}));
};

const checkPaymentPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { selectRows } = getAdapterOperations(adapter);
	const violations: Violation[] = [];
	const [counts] = await selectRows(
		() => sqlQuery`
SELECT
	(SELECT COUNT(*) FROM payment_intents WHERE status = ${PaymentIntentStatus.SUCCEEDED}) AS succeeded,
	(SELECT COUNT(*) FROM ledger_entries
		WHERE account = ${LedgerAccount.PROVIDER_CLEARING} AND source_type = ${"payment_intent"}) AS postings`,
	);
	const succeededPayments = toInteger(counts?.succeeded);
	const capturePostings = toInteger(counts?.postings);
	if (capturePostings < succeededPayments) {
		violations.push({
			invariant: "I11_CAPTURES_POSTED",
			severity: "CRITICAL",
			detail: "a succeeded payment has no capture posting",
			evidence: { succeededPayments, capturePostings },
		});
	}

	const prefixed = await selectRows(
		(dialect) => sqlQuery`
SELECT DISTINCT source_id FROM ledger_entries
WHERE account = ${LedgerAccount.PROVIDER_CLEARING} AND source_type = ${"payment_intent"}
	AND ${matchesPattern(dialect, rawSql("source_id"), PREFIXED_ID)}
ORDER BY source_id`,
	);
	for (const row of prefixed) {
		const sourceId = String(row.source_id);
		const paymentIntentId = stripPrefix(sourceId);
		if (paymentIntentId !== sourceId) {
			violations.push({
				invariant: "I11_CAPTURES_POSTED",
				severity: "CRITICAL",
				detail:
					"a payment has a second capture posting under its prefixed id and needs review",
				evidence: { paymentIntentId, sourceId },
			});
		}
	}

	const unsucceeded = await selectRows(
		(dialect) => sqlQuery`
SELECT DISTINCT ${asText(dialect, "pi.id")} AS id, pi.status AS status
FROM ledger_entries le
JOIN payment_intents pi ON ${idEquals(dialect, "pi.id", LEG_SOURCE_ID, { anyCase: true })}
WHERE le.account = ${LedgerAccount.PROVIDER_CLEARING} AND le.source_type = ${"payment_intent"}
	AND pi.status <> ${PaymentIntentStatus.SUCCEEDED}
ORDER BY id`,
	);
	for (const payment of unsucceeded) {
		violations.push({
			invariant: "I11_CAPTURES_POSTED",
			severity: "CRITICAL",
			detail: "a capture posting exists for a payment that did not succeed",
			evidence: { paymentIntentId: String(payment.id), status: payment.status },
		});
	}

	const overRefunded = await selectRows(
		(dialect) => sqlQuery`
SELECT ${asText(dialect, "r.payment_intent_id")} AS payment_intent_id,
	r.currency AS currency, SUM(r.amount) AS refunded,
	MAX(CASE WHEN pi.status = ${PaymentIntentStatus.SUCCEEDED} AND pi.currency = r.currency THEN pi.amount ELSE 0 END) AS captured
FROM refunds r
LEFT JOIN payment_intents pi ON pi.id = r.payment_intent_id
WHERE r.status = ${RefundStatus.SUCCEEDED}
GROUP BY r.payment_intent_id, r.currency
HAVING SUM(r.amount) > MAX(CASE WHEN pi.status = ${PaymentIntentStatus.SUCCEEDED} AND pi.currency = r.currency THEN pi.amount ELSE 0 END)
ORDER BY payment_intent_id, currency`,
	);
	for (const row of overRefunded) {
		violations.push({
			invariant: "I12_REFUNDS_WITHIN_CAPTURE",
			severity: "CRITICAL",
			detail: "a payment was refunded more than it captured",
			evidence: {
				paymentIntentId: String(row.payment_intent_id),
				currency: String(row.currency),
				refunded: toInteger(row.refunded),
				captured: toInteger(row.captured),
			},
		});
	}
	return violations;
};

const balanceLegCtes = (dialect: Dialect): SqlQuery => sqlQuery`
balance_legs AS (
	SELECT le.id AS leg_id, le.entry_group_id AS entry_group_id,
		le.source_type AS source_type, le.source_id AS source_id,
		le.currency AS currency, le.direction AS direction, le.amount AS amount,
		CASE le.source_type
			WHEN ${"customer_balance_transaction"} THEN ${asText(dialect, "cbt.customer_id")}
			WHEN ${"payment_intent"} THEN ${asText(dialect, "pi.customer_id")}
			WHEN ${"refund"} THEN ${asText(dialect, "r.customer_id")}
			WHEN ${"payout"} THEN ${asText(dialect, "po.customer_id")}
		END AS customer_id
	FROM ledger_entries le
	LEFT JOIN customer_balance_transactions cbt
		ON le.source_type = ${"customer_balance_transaction"} AND ${idEquals(dialect, "cbt.id", LEG_SOURCE_ID)}
	LEFT JOIN payment_intents pi
		ON le.source_type = ${"payment_intent"} AND ${idEquals(dialect, "pi.id", LEG_SOURCE_ID)}
	LEFT JOIN refunds r
		ON le.source_type = ${"refund"} AND ${idEquals(dialect, "r.id", LEG_SOURCE_ID)}
	LEFT JOIN payouts po
		ON le.source_type = ${"payout"} AND ${idEquals(dialect, "po.id", LEG_SOURCE_ID)}
	WHERE le.account = ${LedgerAccount.CUSTOMER_BALANCE}
)`;

const checkCustomerBalancePostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { selectRows } = getAdapterOperations(adapter);
	const unresolved = await selectRows(
		(dialect) => sqlQuery`
WITH ${balanceLegCtes(dialect)}
SELECT entry_group_id, source_type, source_id, currency, amount
FROM balance_legs
WHERE customer_id IS NULL
ORDER BY leg_id`,
	);
	const mismatched = await selectRows(
		(dialect) => sqlQuery`
WITH ${balanceLegCtes(dialect)}
SELECT customer_id, currency, SUM(cached) AS cached, SUM(posted) AS posted,
	SUM(held) AS held
FROM (
	SELECT ${asText(dialect, "customer_id")} AS customer_id, currency,
		balance AS cached, 0 AS posted, 0 AS held
	FROM customer_balances
	UNION ALL
	SELECT customer_id, currency, 0,
		CASE WHEN direction = ${LedgerDirection.CREDIT} THEN amount ELSE -amount END, 0
	FROM balance_legs WHERE customer_id IS NOT NULL
	UNION ALL
	SELECT ${asText(dialect, "customer_id")}, currency, 0, 0, amount FROM refunds
	WHERE from_balance = ${true}
		AND status IN (${valueList([RefundStatus.PENDING, RefundStatus.PROCESSING, RefundStatus.FAILED])})
	UNION ALL
	SELECT ${asText(dialect, "customer_id")}, currency, 0, 0, amount FROM payouts
	WHERE from_balance = ${true}
		AND status IN (${valueList([PayoutStatus.PENDING, PayoutStatus.PROCESSING])})
) balances
GROUP BY customer_id, currency
HAVING SUM(cached) <> SUM(posted) - SUM(held)
ORDER BY customer_id, currency`,
	);
	return [
		...unresolved.map((leg): Violation => ({
			invariant: "I25_BALANCE_REDERIVATION",
			severity: "CRITICAL",
			detail: "CUSTOMER_BALANCE ledger entry does not resolve to a customer",
			evidence: {
				entryGroupId: String(leg.entry_group_id),
				sourceType: String(leg.source_type),
				sourceId: String(leg.source_id),
				currency: String(leg.currency),
				amount: toInteger(leg.amount),
			},
		})),
		...balanceRederivation.check({
			customerBalances: mismatched.map((row) => ({
				customerId: String(row.customer_id),
				currency: String(row.currency),
				balance: toInteger(row.cached),
			})),
			customerBalancePostings: mismatched.map((row) => ({
				customerId: String(row.customer_id),
				currency: String(row.currency),
				direction: "CREDIT" as const,
				amount: toInteger(row.posted),
			})),
			customerBalanceHolds: mismatched.map((row) => ({
				customerId: String(row.customer_id),
				currency: String(row.currency),
				balance: toInteger(row.held),
			})),
		}),
	];
};

const checkDeferredRevenue = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		() => sqlQuery`
SELECT currency, SUM(scheduled) AS scheduled, SUM(posted) AS posted
FROM (
	SELECT currency, amount AS scheduled, 0 AS posted
	FROM revenue_recognition_slices WHERE recognized_at IS NULL
	UNION ALL
	SELECT currency, 0,
		CASE WHEN direction = ${LedgerDirection.CREDIT} THEN amount ELSE -amount END
	FROM ledger_entries WHERE account = ${LedgerAccount.DEFERRED_REVENUE}
) deferred
GROUP BY currency
HAVING SUM(scheduled) <> SUM(posted)
ORDER BY currency`,
	);
	return rows.map((row) => ({
		invariant: "I14_DEFERRED_REVENUE_SCHEDULED",
		severity: "CRITICAL",
		detail:
			"the DEFERRED_REVENUE ledger account disagrees with the revenue still scheduled for recognition",
		evidence: {
			currency: String(row.currency),
			scheduledForRecognition: toInteger(row.scheduled),
			deferredRevenuePosted: toInteger(row.posted),
		},
	}));
};

const checkPayoutPostings = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const { selectRows } = getAdapterOperations(adapter);
	const payouts = await selectRows(
		() => sqlQuery`
SELECT currency, SUM(paid) AS paid, SUM(posted) AS posted
FROM (
	SELECT currency, amount AS paid, 0 AS posted
	FROM payouts WHERE succeeded_at IS NOT NULL
	UNION ALL
	SELECT currency, 0, amount FROM ledger_entries
	WHERE source_type = ${PAYOUT_SOURCE} AND direction = ${LedgerDirection.DEBIT}
		AND account IN (${valueList([LedgerAccount.PAYOUTS_PAYABLE, LedgerAccount.CUSTOMER_BALANCE])})
) paid_payouts
GROUP BY currency
HAVING SUM(paid) <> SUM(posted)
ORDER BY currency`,
	);
	const fees = await selectRows(
		() => sqlQuery`
SELECT currency, SUM(charged) AS charged, SUM(posted) AS posted
FROM (
	SELECT currency, fee AS charged, 0 AS posted
	FROM payouts WHERE fee IS NOT NULL
	UNION ALL
	SELECT currency, 0, amount FROM ledger_entries
	WHERE source_type = ${PAYOUT_FEE_SOURCE} AND direction = ${LedgerDirection.DEBIT}
		AND account = ${LedgerAccount.PROVIDER_FEES}
) payout_fees
GROUP BY currency
HAVING SUM(charged) <> SUM(posted)
ORDER BY currency`,
	);
	return [
		...payouts.map((row): Violation => ({
			invariant: "I15_PAYOUTS_POSTED",
			severity: "CRITICAL",
			detail:
				"paid payouts and payout postings disagree: a payout is posted twice, posted without being paid, or paid without a posting",
			evidence: {
				currency: String(row.currency),
				paidOperational: toInteger(row.paid),
				paidPosted: toInteger(row.posted),
			},
		})),
		...fees.map((row): Violation => ({
			invariant: "I16_PAYOUT_FEES_POSTED",
			severity: "CRITICAL",
			detail:
				"payout fees and fee postings disagree: a fee is posted twice, posted without a payout, or recorded without a posting",
			evidence: {
				currency: String(row.currency),
				feesOperational: toInteger(row.charged),
				feesPosted: toInteger(row.posted),
			},
		})),
	];
};

const checkInvoiceReceivables = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		(dialect) => sqlQuery`
WITH receivable_legs AS (
	SELECT source_type, source_id, currency, ${SIGNED_LEG_AMOUNT} AS signed
	FROM ledger_entries
	WHERE account = ${LedgerAccount.CUSTOMER_RECEIVABLE}
		AND source_type IN (${valueList(["invoice", "vat_bad_debt_relief", "payment_intent", "customer_balance_transaction", "credit_note"])})
),
invoice_receivable AS (
	SELECT source_id AS invoice_key, currency, SUM(signed) AS receivable
	FROM receivable_legs WHERE source_type = ${"invoice"}
	GROUP BY source_id, currency
),
settlements AS (
	SELECT source_id AS invoice_key, currency, signed
	FROM receivable_legs WHERE source_type = ${"vat_bad_debt_relief"}
	UNION ALL
	SELECT ${asText(dialect, "pi.invoice_id")}, le.currency, le.signed
	FROM receivable_legs le
	JOIN payment_intents pi ON ${idEquals(dialect, "pi.id", LEG_SOURCE_ID)}
	WHERE le.source_type = ${"payment_intent"} AND pi.invoice_id IS NOT NULL
	UNION ALL
	SELECT ${asText(dialect, "cbt.invoice_id")}, le.currency, le.signed
	FROM receivable_legs le
	JOIN customer_balance_transactions cbt ON ${idEquals(dialect, "cbt.id", LEG_SOURCE_ID)}
	WHERE le.source_type = ${"customer_balance_transaction"} AND cbt.invoice_id IS NOT NULL
	UNION ALL
	SELECT ${asText(dialect, "cn.invoice_id")}, le.currency, le.signed
	FROM receivable_legs le
	JOIN credit_notes cn ON ${idEquals(dialect, "cn.id", LEG_CREDIT_NOTE_ID)}
	WHERE le.source_type = ${"credit_note"} AND cn.invoice_id IS NOT NULL
),
invoice_settlements AS (
	SELECT invoice_key, currency, SUM(signed) AS settled
	FROM settlements GROUP BY invoice_key, currency
),
checked_invoices AS (
	SELECT ${asText(dialect, "i.id")} AS id, i.status AS status,
		i.amount_paid AS amount_paid, i.amount_due AS amount_due,
		i.total - COALESCE(i.amount_credited, 0) AS payable,
		CASE WHEN ir.invoice_key IS NULL THEN 0
			ELSE ir.receivable + COALESCE(s.settled, 0) END AS remaining
	FROM invoices i
	LEFT JOIN invoice_receivable ir
		ON ir.invoice_key = ${asText(dialect, "i.id")} AND ir.currency = i.currency
	LEFT JOIN invoice_settlements s
		ON s.invoice_key = ${asText(dialect, "i.id")} AND s.currency = i.currency
	WHERE i.status IN (${valueList([InvoiceStatus.OPEN, InvoiceStatus.PAID])})
		AND EXISTS (
			SELECT 1 FROM invoice_receivable k
			WHERE ${idEquals(dialect, "i.id", rawSql("k.invoice_key"), { anyCase: true })})
)
SELECT id, status, amount_paid, amount_due, payable, remaining
FROM checked_invoices
WHERE remaining < 0
	OR (amount_due = 0 AND remaining <> 0)
	OR (amount_due <> 0 AND remaining = 0)
	OR (status = ${InvoiceStatus.PAID} AND amount_paid <> payable)
ORDER BY id`,
	);
	const violations: Violation[] = [];
	for (const invoice of rows) {
		const invoiceId = String(invoice.id);
		const status = invoice.status;
		const amountPaid = toInteger(invoice.amount_paid);
		const amountDue = toInteger(invoice.amount_due);
		const remaining = toInteger(invoice.remaining);
		const payable = toInteger(invoice.payable);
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
					invoiceId,
					status,
					amountPaid,
					amountDue,
					ledgerReceivable: remaining,
				},
			});
		}
		if (status === InvoiceStatus.PAID && amountPaid !== payable) {
			violations.push({
				invariant: "I17_INVOICE_RECEIVABLE_MATCHES",
				severity: "CRITICAL",
				detail:
					"a paid invoice's amount paid differs from its total less credit notes",
				evidence: {
					invoiceId,
					status,
					amountPaid,
					payable,
					ledgerReceivable: remaining,
				},
			});
		}
	}
	return violations;
};

const checkMeterCreditBalances = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const rows = await getAdapterOperations(adapter).selectRows(
		(dialect) => sqlQuery`
SELECT ${asText(dialect, "customer_id")} AS customer_id,
	${asText(dialect, "meter_id")} AS meter_id,
	SUM(available) AS available, SUM(remaining) AS remaining
FROM (
	SELECT customer_id, meter_id, available, 0 AS remaining
	FROM customer_meter_credit_balances
	UNION ALL
	SELECT customer_id, meter_id, 0, remaining
	FROM customer_meter_credit_remainders WHERE remaining > 0
) credits
GROUP BY customer_id, meter_id
HAVING SUM(available) <> SUM(remaining)
ORDER BY customer_id, meter_id`,
	);
	return rows.map((row) => ({
		invariant: "I18_METER_CREDITS_MATCH_GRANTS",
		severity: "CRITICAL",
		detail:
			"a customer's meter credit total differs from what remains on their credit grants",
		evidence: {
			customerId: String(row.customer_id),
			meterId: String(row.meter_id),
			available: toInteger(row.available),
			remaining: toInteger(row.remaining),
		},
	}));
};

export const checkLedgerConservation = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => [
	...checkInvariants({ ledgerLegs: await readSuspectLegs(adapter) }, [
		conservation,
		integerMoney,
	]),
	...(await checkVatPostings(adapter)),
	...(await checkClearingBalance(adapter)),
	...(await checkRefundPostings(adapter)),
	...(await checkPaymentPostings(adapter)),
	...(await checkCustomerBalancePostings(adapter)),
	...(await checkDeferredRevenue(adapter)),
	...(await checkPayoutPostings(adapter)),
	...(await checkInvoiceReceivables(adapter)),
	...(await checkMeterCreditBalances(adapter)),
];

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
			bucket.settled = toInteger(
				bucket.settled + toInteger(receipt.settledAmount ?? receipt.amount),
			);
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
			bucket.clearingDebits = toInteger(
				bucket.clearingDebits + toInteger(entry.amount),
			);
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
		bucket.clearingDebits = toInteger(
			bucket.clearingDebits - toInteger(entry.amount),
		);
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
			difference: toInteger(bucket.settled - bucket.clearingDebits),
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

	const correctionRefunds: ModelMap["refunds"]["select"][] = [];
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
	const allocations: ModelMap["payment_receipt_allocations"]["select"][] = [];
	const attempts: ModelMap["payment_attempts"]["select"][] = [];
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
	const missingReceiptIds = allocations.flatMap((row) => {
		const id = String(row.receipt_id);
		return receiptsById.has(id) ? [] : [id];
	});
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
				amount: toInteger(row.amount),
				currency: String(row.currency),
				status: String(row.status),
				occurredAt: readDateCell(row.occurred_at) ?? new Date(0),
				settledAt: readDateCell(row.settled_at),
				settledAmount:
					row.settled_amount === null || row.settled_amount === undefined
						? null
						: toInteger(row.settled_amount),
				settledCurrency: row.settled_currency
					? String(row.settled_currency)
					: null,
			})),
			allocations: allocations.map((row) => ({
				receiptId: String(row.receipt_id),
				paymentIntentId: String(row.payment_intent_id),
				amount: toInteger(row.amount),
				currency: String(row.currency),
			})),
			clearingEntries: clearingEntries.map((row) => ({
				id: String(row.id),
				direction: row.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
				amount: toInteger(row.amount),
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

export const formatSqlTimestamp = (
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
				amount: toInteger(row.amount),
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
						: toInteger(row.settled_amount),
				settledCurrency: row.settled_currency
					? String(row.settled_currency)
					: null,
			})),
			allocations: allocationRows.map((row) => ({
				receiptId: String(row.receipt_id),
				paymentIntentId: String(row.payment_intent_id),
				amount: toInteger(row.amount),
				currency: String(row.currency),
			})),
			clearingEntries: clearingRows.map((row) => ({
				id: String(row.id),
				direction:
					String(row.direction) === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
				amount: toInteger(row.amount),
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
		amount: toInteger(entry.amount),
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
				: toInteger(row.settled_amount),
		settledCurrency: row.settled_currency ? String(row.settled_currency) : null,
	}));

	const paymentReceiptAllocations: PaymentReceiptAllocationRow[] =
		allocations.map((row) => ({
			receiptId: String(row.receipt_id),
			paymentIntentId: String(row.payment_intent_id),
			attemptId: row.attempt_id ? String(row.attempt_id) : null,
			amount: toInteger(row.amount),
			currency: String(row.currency),
		}));

	const refunds: RefundRow[] = correctionRefunds.map((row) => ({
		id: String(row.id),
		paymentIntentId: String(row.payment_intent_id),
		status: String(row.status),
		reason: String(row.reason),
		amount: toInteger(row.amount),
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
				amount: toInteger(row.amount),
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
