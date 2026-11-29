import { randomUUID } from "node:crypto";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CustomerBalanceTransactionType,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
} from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { SqlCell } from "@/core/db/sql-query";
import type { Violation } from "@/core/invariants";
import {
	checkLedgerConservation,
	readVatTotalsByCurrencyAndBasis,
} from "@/core/ledger/ledger-reconciliation";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import {
	checkLedgerConservationInNode,
	readVatTotalsInNode,
} from "@/test-support/ledger-conservation-oracle";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const skip = pgUnavailableReason() ?? mysqlUnavailableReason();

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

const NOW = new Date("2026-11-01T09:00:00.000Z");

const PROVIDER_ACCOUNTS: ReadonlySet<string> = new Set([
	LedgerAccount.PROVIDER_CLEARING,
	LedgerAccount.PROVIDER_PAYOUT_FLOAT,
	LedgerAccount.PROVIDER_FEES,
]);

interface Leg {
	account: LedgerAccount;
	direction: LedgerDirection;
	amount: number;
	currency: string;
	sourceType: string;
	sourceId: string;
}

const debit = (
	account: LedgerAccount,
	amount: number,
	currency: string,
	sourceType: string,
	sourceId: string,
): Leg => ({
	account,
	direction: LedgerDirection.DEBIT,
	amount,
	currency,
	sourceType,
	sourceId,
});

const credit = (
	account: LedgerAccount,
	amount: number,
	currency: string,
	sourceType: string,
	sourceId: string,
): Leg => ({
	...debit(account, amount, currency, sourceType, sourceId),
	direction: LedgerDirection.CREDIT,
});

const writer = (adapter: DBAdapter) => {
	let serial = 0;
	const next = () => {
		serial += 1;
		return serial;
	};
	const insert = async <M extends ModelName>(
		model: M,
		data: Record<string, SqlCell>,
	): Promise<string> => {
		const id = randomUUID();
		await adapter.create({
			model,
			// SAFETY: each fixture row lists the columns its table requires; the database rejects any it lacks.
			data: (model === "customer_balances"
				? data
				: { id, ...data }) as ModelMap[M]["insert"],
			forceAllowId: true,
		});
		return id;
	};

	const customer = () =>
		insert("customers", {
			first_name: "Wanjiru",
			email: `ledger-${next()}-${randomUUID()}@example.com`,
		});

	const invoice = (customerId: string, fields: Record<string, SqlCell> = {}) =>
		insert("invoices", {
			customer_id: customerId,
			currency: "KES",
			status: InvoiceStatus.OPEN,
			number: `INV-${next()}-${randomUUID().slice(0, 8)}`,
			finalized_at: NOW,
			vat_basis: "cash",
			...fields,
		});

	const payment = (
		customerId: string,
		fields: Record<string, SqlCell> = {},
	) => {
		const status = fields.status ?? PaymentIntentStatus.SUCCEEDED;
		return insert("payment_intents", {
			customer_id: customerId,
			amount: 1_000,
			currency: "KES",
			status,
			completed_at: status === PaymentIntentStatus.SUCCEEDED ? NOW : null,
			canceled_at: status === PaymentIntentStatus.CANCELED ? NOW : null,
			...fields,
		});
	};

	const refund = (
		customerId: string,
		paymentIntentId: string,
		fields: Record<string, SqlCell> = {},
	) => {
		const status = fields.status ?? RefundStatus.SUCCEEDED;
		return insert("refunds", {
			payment_intent_id: paymentIntentId,
			customer_id: customerId,
			amount: 1_000,
			currency: "KES",
			provider: "DARAJA",
			status,
			succeeded_at: status === RefundStatus.SUCCEEDED ? NOW : null,
			...fields,
		});
	};

	const payout = (customerId: string, fields: Record<string, SqlCell> = {}) =>
		insert("payouts", {
			customer_id: customerId,
			amount: 1_000,
			currency: "KES",
			provider: "DARAJA",
			recipient_identifier: "254700000000",
			originator_conversation_id: `oc-${next()}-${randomUUID()}`,
			status: PayoutStatus.PENDING,
			...fields,
		});

	const balanceMovement = (
		customerId: string,
		fields: Record<string, SqlCell> = {},
	) =>
		insert("customer_balance_transactions", {
			customer_id: customerId,
			amount: 100,
			ending_balance: 100,
			type: CustomerBalanceTransactionType.ADJUSTMENT,
			currency: "KES",
			...fields,
		});

	const creditNote = (
		customerId: string,
		invoiceId: string,
		fields: Record<string, SqlCell> = {},
	) =>
		insert("credit_notes", {
			number: `CN-${next()}-${randomUUID().slice(0, 8)}`,
			invoice_id: invoiceId,
			customer_id: customerId,
			outcome: "REDUCE_AMOUNT_DUE",
			amount: 100,
			currency: "KES",
			...fields,
		});

	const post = async (legs: readonly Leg[], { balance = true } = {}) => {
		const entryGroupId = randomUUID();
		const net = legs.reduce(
			(sum, leg) =>
				sum +
				(leg.direction === LedgerDirection.DEBIT ? leg.amount : -leg.amount),
			0,
		);
		const [first] = legs;
		const counter =
			balance && net !== 0 && first
				? [
						(net > 0 ? credit : debit)(
							LedgerAccount.REVENUE,
							Math.abs(net),
							first.currency,
							"manual",
							"counter",
						),
					]
				: [];
		for (const leg of [...legs, ...counter]) {
			await insert("ledger_entries", {
				entry_group_id: entryGroupId,
				account: leg.account,
				direction: leg.direction,
				amount: leg.amount,
				currency: leg.currency,
				source_type: leg.sourceType,
				source_id: leg.sourceId,
				provider: PROVIDER_ACCOUNTS.has(leg.account) ? "DARAJA" : null,
			});
		}
	};

	const meterCredit = async (
		customerId: string,
		meterId: string,
		{ available, remaining }: { available?: number; remaining?: number },
	) => {
		if (remaining !== undefined) {
			const creditId = await insert("customer_meter_credits", {
				customer_id: customerId,
				meter_id: meterId,
				amount: remaining,
			});
			await insert("customer_meter_credit_remainders", {
				customer_meter_credit_id: creditId,
				customer_id: customerId,
				meter_id: meterId,
				remaining,
				balance_sequence: next(),
			});
		}
		if (available !== undefined) {
			await insert("customer_meter_credit_balances", {
				customer_id: customerId,
				meter_id: meterId,
				available,
			});
		}
	};

	const meter = () => {
		const slug = `meter-${next()}-${randomUUID().slice(0, 8)}`;
		return insert("meters", {
			name: slug,
			slug,
			event_name: slug,
			aggregation: "COUNT",
		});
	};

	const heldX402 = async (customerId: string, paymentIntentId: string) => {
		const attemptId = await insert("payment_attempts", {
			payment_intent_id: paymentIntentId,
			provider: "DARAJA",
			network: "mpesa",
			account: "600000",
			flow: "PUSH_PROMPT",
			amount: 1_000,
			currency: "KES",
			asset_id: "KES",
			asset_symbol: "KES",
			asset_decimals: 2,
			asset_unit: "KES",
			asset_amount: "1000",
		});
		const key = `${next()}-${randomUUID()}`;
		await insert("x402_payments", {
			payment_intent_id: paymentIntentId,
			attempt_id: attemptId,
			customer_id: customerId,
			network: "mpesa",
			asset_id: "KES",
			payer: `payer-${key}`.slice(0, 120),
			nonce: `n${key}`.slice(0, 66),
			resource_url: `https://merchant.example.com/r/${key}`,
			resource_url_hash: randomUUID().replaceAll("-", ""),
			method: "GET",
			request_fingerprint: randomUUID().replaceAll("-", ""),
			status: "UNDELIVERED",
		});
	};

	return {
		insert,
		customer,
		invoice,
		payment,
		refund,
		payout,
		balanceMovement,
		creditNote,
		post,
		meter,
		meterCredit,
		heldX402,
	};
};

type Writer = ReturnType<typeof writer>;

const paidCashInvoice = async (w: Writer, customerId: string) => {
	const invoiceId = await w.invoice(customerId, {
		status: InvoiceStatus.PAID,
		subtotal: 1_000,
		tax: 160,
		total: 1_160,
		amount_paid: 1_160,
		amount_due: 0,
	});
	const paymentId = await w.payment(customerId, {
		amount: 1_160,
		invoice_id: invoiceId,
	});
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			1_160,
			"KES",
			"payment_intent",
			paymentId,
		),
		credit(LedgerAccount.REVENUE, 1_000, "KES", "payment_intent", paymentId),
		credit(LedgerAccount.VAT_PAYABLE, 160, "KES", "payment_intent", paymentId),
	]);
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_160,
			"KES",
			"invoice",
			invoiceId,
		),
	]);
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_160,
			"KES",
			"payment_intent",
			paymentId,
		),
	]);
	return { invoiceId, paymentId };
};

const seedCleanLedger = async (w: Writer) => {
	const customerId = await w.customer();
	const { paymentId } = await paidCashInvoice(w, customerId);

	const refundId = await w.refund(customerId, paymentId, { amount: 500 });
	await w.post([
		debit(LedgerAccount.REVENUE, 500, "KES", "refund", refundId),
		credit(LedgerAccount.PROVIDER_CLEARING, 500, "KES", "refund", refundId),
	]);

	const accrualOpen = await w.invoice(customerId, {
		vat_basis: "accrual",
		subtotal: 500,
		tax: 80,
		total: 580,
		amount_due: 580,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			80,
			"KES",
			"invoice_tax_point",
			accrualOpen,
		),
	]);
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			580,
			"KES",
			"invoice",
			accrualOpen,
		),
	]);

	const relieved = await w.invoice(customerId, {
		vat_basis: "accrual",
		status: InvoiceStatus.UNCOLLECTIBLE,
		tax: 100,
		total: 100,
		amount_due: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			relieved,
		),
	]);
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"vat_bad_debt_relief",
			relieved,
		),
	]);
	await w.insert("vat_bad_debt_reliefs", {
		invoice_id: relieved,
		currency: "KES",
		amount: 100,
		actor: "finance@example.com",
		note: "written off",
		idempotency_key: randomUUID(),
		recorded_at: NOW,
	});

	const movementId = await w.balanceMovement(customerId, {
		amount: 300,
		ending_balance: 300,
	});
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_BALANCE,
			300,
			"KES",
			"customer_balance_transaction",
			movementId,
		),
	]);
	await w.payout(customerId, { amount: 100, from_balance: true });
	await w.insert("customer_balances", {
		customer_id: customerId,
		currency: "KES",
		balance: 200,
	});

	const paidPayout = await w.payout(customerId, {
		status: PayoutStatus.SUCCEEDED,
		succeeded_at: NOW,
		fee: 30,
	});
	await w.post([
		debit(LedgerAccount.PAYOUTS_PAYABLE, 1_000, "KES", "payout", paidPayout),
		credit(
			LedgerAccount.PROVIDER_PAYOUT_FLOAT,
			1_000,
			"KES",
			"payout",
			paidPayout,
		),
	]);
	await w.post([
		debit(LedgerAccount.PROVIDER_FEES, 30, "KES", "payout_fee", paidPayout),
	]);

	await w.insert("revenue_recognition_slices", {
		invoice_id: accrualOpen,
		recognize_at: NOW,
		amount: 400,
		currency: "KES",
	});
	await w.post([
		credit(LedgerAccount.DEFERRED_REVENUE, 400, "KES", "invoice", "deferral"),
	]);

	const meterId = await w.meter();
	await w.meterCredit(customerId, meterId, { available: 60, remaining: 60 });

	const heldPayment = await w.payment(customerId);
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			1_000,
			"KES",
			"payment_intent",
			heldPayment,
		),
	]);
	await w.heldX402(customerId, heldPayment);
	const heldRefund = await w.refund(customerId, heldPayment);
	await w.post([
		debit(LedgerAccount.CREDITS_LIABILITY, 1_000, "KES", "refund", heldRefund),
		credit(LedgerAccount.PROVIDER_CLEARING, 1_000, "KES", "refund", heldRefund),
	]);
};

const seedTamperedLedger = async (w: Writer) => {
	const customerId = await w.customer();
	const other = await w.customer();
	const third = await w.customer();

	await w.post([debit(LedgerAccount.REVENUE, 700, "KES", "manual", "lone")], {
		balance: false,
	});
	await w.post(
		[
			debit(LedgerAccount.REVENUE, 1_000, "KES", "manual", "tamper"),
			credit(LedgerAccount.PROVIDER_CLEARING, 500, "KES", "manual", "tamper"),
		],
		{ balance: false },
	);
	await w.post(
		[
			debit(LedgerAccount.REVENUE, 100, "KES", "manual", "mixed"),
			credit(LedgerAccount.REVENUE, 100, "USD", "manual", "mixed"),
		],
		{ balance: false },
	);

	await w.invoice(customerId, { vat_basis: "weird" });
	await w.invoice(customerId, { vat_basis: null });
	await w.invoice(customerId, {
		status: InvoiceStatus.DRAFT,
		finalized_at: null,
		number: null,
	});

	await w.post([
		debit(LedgerAccount.VAT_PAYABLE, 500, "TZS", "vat_remittance", "remit-tzs"),
		credit(
			LedgerAccount.PROVIDER_CLEARING,
			500,
			"TZS",
			"vat_remittance",
			"remit-tzs",
		),
	]);
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			300,
			"UGX",
			"vat_bad_debt_relief",
			"relief-ugx",
		),
	]);
	await w.post([debit(LedgerAccount.VAT_PAYABLE, 40, "KES", "manual", "m1")]);
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			20,
			"KES",
			"invoice_tax_point",
			"tp-orphan",
		),
	]);

	const cashMismatch = await w.invoice(customerId, {
		tax: 50,
		total: 50,
		amount_paid: 50,
	});
	await w.post([
		credit(LedgerAccount.VAT_PAYABLE, 50, "USD", "invoice", cashMismatch),
	]);
	const cashAccrualOnly = await w.invoice(customerId, {
		tax: 100,
		total: 100,
		amount_paid: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			cashAccrualOnly,
		),
	]);
	const cashNegative = await w.invoice(customerId, {
		total: 10,
		amount_paid: 10,
	});
	await w.post([
		debit(LedgerAccount.VAT_PAYABLE, 50, "KES", "invoice_void", cashNegative),
	]);
	const cashExceeds = await w.invoice(customerId, {
		tax: 100,
		total: 100,
		amount_paid: 100,
	});
	await w.post([
		credit(LedgerAccount.VAT_PAYABLE, 150, "KES", "invoice", cashExceeds),
	]);
	const cashUnpaid = await w.invoice(customerId, {
		tax: 100,
		total: 100,
		amount_due: 100,
	});
	await w.post([
		credit(LedgerAccount.VAT_PAYABLE, 100, "KES", "invoice", cashUnpaid),
	]);
	const cashVoid = await w.invoice(customerId, {
		status: InvoiceStatus.VOID,
		tax: 100,
		total: 100,
		amount_paid: 100,
	});
	await w.post([
		credit(LedgerAccount.VAT_PAYABLE, 100, "KES", "invoice", cashVoid),
	]);
	const cashPaid = await w.invoice(customerId, {
		status: InvoiceStatus.PAID,
		tax: 100,
		total: 100,
		amount_paid: 100,
	});
	const cashPaidPayment = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
		invoice_id: cashPaid,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			60,
			"KES",
			"payment_intent",
			cashPaidPayment,
		),
	]);
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			5,
			"KES",
			"payment_intent",
			cashPaidPayment.toUpperCase(),
		),
	]);

	const accrualMismatch = await w.invoice(customerId, {
		vat_basis: "accrual",
		tax: 30,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			30,
			"USD",
			"invoice_tax_point",
			accrualMismatch,
		),
	]);
	const accrualCollected = await w.invoice(customerId, {
		vat_basis: "accrual",
		tax: 100,
		total: 100,
		amount_due: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			accrualCollected,
		),
	]);
	const collectedPayment = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
		invoice_id: accrualCollected,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			30,
			"KES",
			"payment_intent",
			collectedPayment,
		),
	]);
	const appliedBalance = await w.balanceMovement(customerId, {
		type: CustomerBalanceTransactionType.INVOICE_APPLIED,
		invoice_id: accrualCollected,
		amount: -10,
		ending_balance: 0,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			10,
			"KES",
			"customer_balance_transaction",
			appliedBalance,
		),
	]);
	const accrualNegative = await w.invoice(customerId, { vat_basis: "accrual" });
	const negativeNote = await w.creditNote(customerId, accrualNegative);
	await w.post([
		debit(LedgerAccount.VAT_PAYABLE, 40, "KES", "credit_note", negativeNote),
	]);
	const accrualVoidedNote = await w.invoice(customerId, {
		vat_basis: "accrual",
		tax: 40,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			40,
			"KES",
			"invoice_tax_point",
			accrualVoidedNote,
		),
	]);
	const voidedNote = await w.creditNote(customerId, accrualVoidedNote);
	await w.post([
		debit(LedgerAccount.VAT_PAYABLE, 40, "KES", "credit_note", voidedNote),
	]);
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			40,
			"KES",
			"credit_note",
			`${voidedNote}:void`,
		),
	]);
	const accrualVoid = await w.invoice(customerId, {
		vat_basis: "accrual",
		status: InvoiceStatus.VOID,
		tax: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			accrualVoid,
		),
	]);
	const overRecovered = await w.invoice(customerId, {
		vat_basis: "accrual",
		status: InvoiceStatus.UNCOLLECTIBLE,
		tax: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			overRecovered,
		),
	]);
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			60,
			"KES",
			"vat_bad_debt_relief",
			overRecovered,
		),
	]);
	await w.insert("vat_bad_debt_reliefs", {
		invoice_id: overRecovered,
		currency: "KES",
		amount: 50,
		actor: "finance@example.com",
		note: "written off",
		idempotency_key: randomUUID(),
		recorded_at: NOW,
	});
	const recoveryPayment = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
		invoice_id: overRecovered,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			70,
			"KES",
			"payment_intent",
			recoveryPayment,
		),
	]);
	const underRelieved = await w.invoice(customerId, {
		vat_basis: "accrual",
		status: InvoiceStatus.UNCOLLECTIBLE,
		tax: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			90,
			"KES",
			"invoice_tax_point",
			underRelieved,
		),
	]);
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			30,
			"KES",
			"vat_bad_debt_relief",
			underRelieved,
		),
	]);
	await w.insert("vat_bad_debt_reliefs", {
		invoice_id: underRelieved,
		currency: "KES",
		amount: 30,
		actor: "finance@example.com",
		note: "written off",
		idempotency_key: randomUUID(),
		recorded_at: NOW,
	});
	const refundedAccrual = await w.invoice(customerId, {
		vat_basis: "accrual",
		tax: 50,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			50,
			"KES",
			"invoice_tax_point",
			refundedAccrual,
		),
	]);
	const refundedAccrualPayment = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
		invoice_id: refundedAccrual,
	});
	const pendingRefund = await w.refund(customerId, refundedAccrualPayment, {
		status: RefundStatus.PENDING,
	});
	await w.post([
		debit(LedgerAccount.VAT_PAYABLE, 10, "KES", "refund", pendingRefund),
	]);
	const balanceCredited = await w.invoice(customerId, {
		vat_basis: "accrual",
		status: InvoiceStatus.PAID,
		tax: 100,
		total: 100,
		amount_paid: 100,
	});
	await w.post([
		credit(
			LedgerAccount.VAT_PAYABLE,
			100,
			"KES",
			"invoice_tax_point",
			balanceCredited,
		),
	]);
	const balanceCreditNote = await w.balanceMovement(customerId, {
		type: CustomerBalanceTransactionType.CREDIT_NOTE,
		invoice_id: balanceCredited,
	});
	await w.post([
		debit(
			LedgerAccount.VAT_PAYABLE,
			20,
			"KES",
			"customer_balance_transaction",
			balanceCreditNote,
		),
	]);

	await w.post([
		debit(LedgerAccount.REVENUE, 1_000, "KES", "refund", "re_orphan"),
		credit(
			LedgerAccount.PROVIDER_CLEARING,
			1_000,
			"KES",
			"refund",
			"re_orphan",
		),
	]);
	const usdPayment = await w.payment(customerId, {
		amount: 2_000,
		currency: "USD",
	});
	await w.refund(customerId, usdPayment, { currency: "USD" });

	const heldPayment = await w.payment(customerId);
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			1_000,
			"KES",
			"payment_intent",
			heldPayment,
		),
	]);
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			200,
			"KES",
			"payment_intent",
			`pi_${heldPayment}`,
		),
	]);
	await w.heldX402(customerId, heldPayment);
	const heldRefund = await w.refund(customerId, heldPayment);
	await w.post([
		debit(LedgerAccount.CREDITS_LIABILITY, 1_000, "KES", "refund", heldRefund),
		credit(
			LedgerAccount.PROVIDER_CLEARING,
			1_100,
			"KES",
			"refund",
			`ref_${heldRefund}`,
		),
	]);

	for (let index = 0; index < 5; index += 1) await w.payment(customerId);
	const unconfirmed = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
	});
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			300,
			"KES",
			"payment_intent",
			unconfirmed,
		),
	]);
	const canceled = await w.payment(customerId, {
		status: PaymentIntentStatus.CANCELED,
	});
	await w.post([
		debit(
			LedgerAccount.PROVIDER_CLEARING,
			300,
			"KES",
			"payment_intent",
			canceled.toUpperCase(),
		),
	]);

	const overRefunded = await w.payment(customerId);
	await w.refund(customerId, overRefunded, { amount: 800 });
	await w.refund(customerId, overRefunded, { amount: 700 });

	await w.post([
		credit(LedgerAccount.CUSTOMER_BALANCE, 50, "KES", "manual", "nobody"),
	]);
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_BALANCE,
			60,
			"KES",
			"customer_balance_transaction",
			randomUUID(),
		),
	]);
	await w.insert("customer_balances", {
		customer_id: other,
		currency: "KES",
		balance: 500,
	});
	await w.payout(third, { amount: 100, from_balance: true });

	const deferredInvoice = await w.invoice(customerId, {
		currency: "USD",
		vat_basis: null,
		finalized_at: null,
		number: null,
		status: InvoiceStatus.DRAFT,
	});
	await w.insert("revenue_recognition_slices", {
		invoice_id: deferredInvoice,
		recognize_at: NOW,
		amount: 1_000,
		currency: "USD",
	});

	await w.payout(customerId, {
		amount: 5_000,
		currency: "USD",
		status: PayoutStatus.SUCCEEDED,
		succeeded_at: NOW,
		fee: 100,
	});

	const overSettled = await w.invoice(customerId, {
		total: 1_000,
		amount_due: 1_000,
	});
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_000,
			"KES",
			"invoice",
			overSettled,
		),
	]);
	const overSettlement = await w.payment(customerId, {
		status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
		invoice_id: overSettled,
	});
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_200,
			"KES",
			"payment_intent",
			overSettlement,
		),
	]);
	const paidButOwed = await w.invoice(customerId, {
		status: InvoiceStatus.PAID,
		total: 1_000,
		amount_paid: 1_000,
	});
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_000,
			"KES",
			"invoice",
			paidButOwed,
		),
	]);
	const settledButDue = await w.invoice(customerId, {
		total: 1_000,
		amount_paid: 500,
		amount_due: 500,
	});
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_000,
			"KES",
			"invoice",
			settledButDue,
		),
	]);
	const settlingBalance = await w.balanceMovement(customerId, {
		type: CustomerBalanceTransactionType.INVOICE_APPLIED,
		invoice_id: settledButDue,
		amount: -1_000,
		ending_balance: 0,
	});
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_000,
			"KES",
			"customer_balance_transaction",
			settlingBalance,
		),
	]);
	const underPaid = await w.invoice(customerId, {
		status: InvoiceStatus.PAID,
		total: 1_000,
		amount_paid: 900,
	});
	await w.post([
		debit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			1_000,
			"KES",
			"invoice",
			underPaid,
		),
	]);
	const underPaidNote = await w.creditNote(customerId, underPaid, {
		amount: 400,
	});
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			400,
			"KES",
			"credit_note",
			`${underPaidNote}:void`,
		),
	]);
	await w.post([
		credit(
			LedgerAccount.CUSTOMER_RECEIVABLE,
			600,
			"KES",
			"vat_bad_debt_relief",
			underPaid,
		),
	]);

	const meterId = await w.meter();
	await w.meterCredit(other, meterId, { available: 100, remaining: 60 });
	await w.meterCredit(third, meterId, { remaining: 40 });
};

const growCleanHistory = async (w: Writer, payments: number) => {
	const customerId = await w.customer();
	for (let index = 0; index < payments; index += 1) {
		await paidCashInvoice(w, customerId);
	}
};

const EVERY_REPORTED_FINDING: ReadonlyArray<readonly [string, string]> = [
	["I1_CONSERVATION", "ledger entry group has fewer than two legs"],
	["I1_CONSERVATION", "ledger entry group mixes currencies"],
	[
		"I1_CONSERVATION",
		"ledger entry group does not balance (debits !== credits)",
	],
	[
		"I10_TAX_LIABILITY",
		"VAT_PAYABLE debited by a source that may not reduce tax liability (only a refund, a customer balance transaction or a tax remittance may)",
	],
	[
		"I10_TAX_LIABILITY",
		"VAT_PAYABLE balance is negative (more tax un-booked than was collected)",
	],
	[
		"I22_VAT_BASIS_STAMPED",
		"invoice vat_basis is neither 'cash' nor 'accrual'",
	],
	["I22_VAT_BASIS_STAMPED", "finalized invoice is missing a stamped vat_basis"],
	["I22_VAT_BASIS_STAMPED", "unfinalized invoice must have a null vat_basis"],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis VAT_PAYABLE debited by a disallowed source type",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis VAT_PAYABLE leg currency does not match its invoice currency",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis invoice has an accrual-only VAT_PAYABLE leg",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis VAT_PAYABLE balance is negative for currency",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis invoice has a negative VAT_PAYABLE balance",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"cash-basis invoice VAT_PAYABLE exceeds invoice tax",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"unpaid cash-basis invoice holds non-zero VAT_PAYABLE",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"voided cash-basis invoice holds non-zero VAT_PAYABLE",
	],
	[
		"I23_VAT_CONSERVATION_CASH",
		"paid cash-basis invoice VAT_PAYABLE does not match invoice tax",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis VAT_PAYABLE debited by a disallowed source type",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis VAT_PAYABLE leg currency does not match its invoice currency",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis VAT_PAYABLE balance is negative for currency",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis invoice collection without bad-debt relief credited VAT_PAYABLE instead of CUSTOMER_RECEIVABLE",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis invoice has a negative VAT_PAYABLE balance",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis invoice VAT_PAYABLE exceeds invoice tax",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"voided accrual-basis invoice holds non-zero VAT_PAYABLE",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis invoice VAT_PAYABLE does not match invoice tax",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"accrual-basis invoice bad-debt relief debit does not match recorded relief",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"uncollectible accrual-basis invoice post-relief VAT recovery exceeds bad-debt relief",
	],
	[
		"I24_VAT_CONSERVATION_ACCRUAL",
		"uncollectible accrual-basis invoice VAT_PAYABLE does not match tax less bad-debt relief",
	],
	[
		"I8_CLEARING_NON_NEGATIVE",
		"more money left provider clearing than was captured into it",
	],
	[
		"I9_REFUNDS_POSTED",
		"succeeded refunds and refund postings disagree: a refund is posted twice, posted without succeeding, or succeeded without a posting",
	],
	["I11_CAPTURES_POSTED", "a succeeded payment has no capture posting"],
	[
		"I11_CAPTURES_POSTED",
		"a payment has a second capture posting under its prefixed id and needs review",
	],
	[
		"I11_CAPTURES_POSTED",
		"a capture posting exists for a payment that did not succeed",
	],
	[
		"I12_REFUNDS_WITHIN_CAPTURE",
		"a payment was refunded more than it captured",
	],
	[
		"I25_BALANCE_REDERIVATION",
		"CUSTOMER_BALANCE ledger entry does not resolve to a customer",
	],
	[
		"I14_DEFERRED_REVENUE_SCHEDULED",
		"the DEFERRED_REVENUE ledger account disagrees with the revenue still scheduled for recognition",
	],
	[
		"I15_PAYOUTS_POSTED",
		"paid payouts and payout postings disagree: a payout is posted twice, posted without being paid, or paid without a posting",
	],
	[
		"I16_PAYOUT_FEES_POSTED",
		"payout fees and fee postings disagree: a fee is posted twice, posted without a payout, or recorded without a posting",
	],
	[
		"I17_INVOICE_RECEIVABLE_MATCHES",
		"the ledger holds more payments for an invoice than it was finalized for",
	],
	[
		"I17_INVOICE_RECEIVABLE_MATCHES",
		"an invoice is marked paid but the ledger still holds part of it unpaid",
	],
	[
		"I17_INVOICE_RECEIVABLE_MATCHES",
		"the ledger holds an invoice as paid but the invoice still shows an amount due",
	],
	[
		"I17_INVOICE_RECEIVABLE_MATCHES",
		"a paid invoice's amount paid differs from its total less credit notes",
	],
	[
		"I18_METER_CREDITS_MATCH_GRANTS",
		"a customer's meter credit total differs from what remains on their credit grants",
	],
];

const asMultiset = (violations: readonly Violation[]): string[] =>
	violations
		.map((violation) =>
			JSON.stringify(violation, (_key, entry) =>
				Array.isArray(entry)
					? [...entry].sort()
					: entry instanceof Object
						? Object.fromEntries(Object.entries(entry).sort())
						: entry,
			),
		)
		.sort();

interface ReadUsage {
	statements: number;
	rows: number;
}

const metered = (adapter: DBAdapter) => {
	const usage: ReadUsage = { statements: 0, rows: 0 };
	const read = <T>(rows: T): T => {
		usage.statements += 1;
		usage.rows += Array.isArray(rows) ? rows.length : 1;
		return rows;
	};
	return {
		usage,
		adapter: {
			...adapter,
			findOne: async (query) => read(await adapter.findOne(query)),
			findMany: async (query) => read(await adapter.findMany(query)),
			count: async (query) => read(await adapter.count(query)),
			countBy: async (query) => read(await adapter.countBy(query)),
			sumBy: async (query) => read(await adapter.sumBy(query)),
			sumEach: async (query) => read(await adapter.sumEach(query)),
			selectRows: async (build) => read(await adapter.selectRows(build)),
		} satisfies DBAdapter,
	};
};

interface Backend {
	readonly name: string;
	adapter: DBAdapter;
	writes: DBAdapter;
	reset: () => Promise<void>;
}

describe.skipIf(skip !== null)(
	"ledger conservation checks in SQL match the Node checks they replace",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		const backends: Backend[] = [];

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			const mysqlAdapter = drizzleAdapter(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
			)(options);
			const resetMysql = async () => {
				const [tables] = await mysql.connection.query<
					(RowDataPacket & { table_name: string })[]
				>(
					"select table_name as table_name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'",
				);
				await mysql.connection.query("set foreign_key_checks = 0");
				for (const { table_name } of tables) {
					await mysql.connection.query(`truncate table \`${table_name}\``);
				}
				await mysql.connection.query("set foreign_key_checks = 1");
			};
			backends.push(
				{
					name: "PostgreSQL",
					adapter: pg.adapter,
					writes: pg.adapter,
					reset: () => pg.reset(),
				},
				{
					name: "PostgreSQL through Kysely",
					adapter: kyselyAdapter(
						new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
					)(options),
					writes: pg.adapter,
					reset: () => pg.reset(),
				},
				{
					name: "MySQL",
					adapter: mysqlAdapter,
					writes: mysqlAdapter,
					reset: resetMysql,
				},
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const each = (run: (backend: Backend) => Promise<void>) => async () => {
			for (const backend of backends) {
				try {
					await run(backend);
				} catch (error) {
					throw new Error(`${backend.name}: ${String(error)}`, {
						cause: error,
					});
				}
			}
		};

		test(
			"a clean ledger reports nothing, the same as the Node checks",
			each(async (backend) => {
				await backend.reset();
				await seedCleanLedger(writer(backend.writes));

				expect(await checkLedgerConservationInNode(backend.adapter)).toEqual(
					[],
				);
				expect(await checkLedgerConservation(backend.adapter)).toEqual([]);
				expect(await readVatTotalsByCurrencyAndBasis(backend.adapter)).toEqual(
					await readVatTotalsInNode(backend.adapter),
				);
			}),
			240_000,
		);

		test(
			"a ledger breaking every invariant reports the same findings as the Node checks",
			each(async (backend) => {
				await backend.reset();
				const w = writer(backend.writes);
				await seedCleanLedger(w);
				await seedTamperedLedger(w);

				const expected = await checkLedgerConservationInNode(backend.adapter);
				const actual = await checkLedgerConservation(backend.adapter);

				expect(
					EVERY_REPORTED_FINDING.filter(
						([invariant, detail]) =>
							!expected.some(
								(violation) =>
									violation.invariant === invariant &&
									violation.detail === detail,
							),
					),
					"the fixture must raise every finding the check reports",
				).toEqual([]);
				expect(asMultiset(actual)).toEqual(asMultiset(expected));
				expect(await readVatTotalsByCurrencyAndBasis(backend.adapter)).toEqual(
					await readVatTotalsInNode(backend.adapter),
				);
			}),
			240_000,
		);

		test(
			"a clean run reads the same rows however much history the ledger holds",
			each(async (backend) => {
				await backend.reset();
				const w = writer(backend.writes);
				await seedCleanLedger(w);
				await growCleanHistory(w, 20);
				const shorter = metered(backend.adapter);
				const shorterOracle = metered(backend.adapter);
				expect(await checkLedgerConservation(shorter.adapter)).toEqual([]);
				await checkLedgerConservationInNode(shorterOracle.adapter);

				await growCleanHistory(w, 40);
				const longer = metered(backend.adapter);
				const longerOracle = metered(backend.adapter);
				expect(await checkLedgerConservation(longer.adapter)).toEqual([]);
				await checkLedgerConservationInNode(longerOracle.adapter);

				expect(longer.usage).toEqual(shorter.usage);
				expect(longerOracle.usage.rows).toBeGreaterThan(
					shorterOracle.usage.rows,
				);
			}),
			240_000,
		);
	},
);
