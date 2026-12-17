import { randomUUID } from "node:crypto";

import {
	CustomerBalanceTransactionType,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
} from "@senly/shared";

import type { ModelMap, ModelName } from "@/core/db/hooks/model-map";
import type { SqlCell } from "@/core/db/sql-query";
import type { DBAdapter } from "@/core/types/db/adapter";

export const NOW = new Date("2026-11-01T09:00:00.000Z");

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

export const debit = (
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

export const credit = (
	account: LedgerAccount,
	amount: number,
	currency: string,
	sourceType: string,
	sourceId: string,
): Leg => ({
	...debit(account, amount, currency, sourceType, sourceId),
	direction: LedgerDirection.CREDIT,
});

export const writer = (adapter: DBAdapter) => {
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

export type Writer = ReturnType<typeof writer>;
