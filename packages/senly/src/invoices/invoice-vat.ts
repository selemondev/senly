import {
	CustomerBalanceTransactionType,
	LedgerAccount,
	LedgerDirection,
} from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { captureTaxPortion } from "@/core/ledger";
import type { DBAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

interface PayableInvoice {
	id: string;
	total: number | bigint;
	tax: number | bigint;
	amount_paid: number | bigint;
	amount_credited: number | bigint;
	tax_credited: number | bigint;
}

const bookedVat = async (
	adapter: DBAdapter,
	sourceType: string,
	sourceIds: string[],
): Promise<number> => {
	if (sourceIds.length === 0) return 0;
	const sums = await getAdapterOperations(adapter).sumBy(
		"ledger_entries",
		"account",
		"amount",
		[
			{ field: "source_type", value: sourceType },
			{ field: "source_id", value: sourceIds, operator: "in" },
			{ field: "direction", value: LedgerDirection.CREDIT },
		],
	);
	return exactInteger(
		sums.find((group) => group.key === LedgerAccount.VAT_PAYABLE)?.sum ?? 0,
	);
};

const invoiceVatBooked = async (
	adapter: DBAdapter,
	invoiceId: string,
	excludePaymentIntentId: string | null,
): Promise<number> => {
	const ops = getAdapterOperations(adapter);
	const paymentIntentIds = (
		await ops.findAll("payment_intents", [
			{ field: "invoice_id", value: invoiceId },
		])
	)
		.map((intent) => intent.id)
		.filter((id) => id !== excludePaymentIntentId);
	const appliedIds = (
		await ops.findAll("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
			{ field: "type", value: CustomerBalanceTransactionType.INVOICE_APPLIED },
		])
	).map((movement) => movement.id);
	return exactInteger(
		(await bookedVat(adapter, "payment_intent", paymentIntentIds)) +
			(await bookedVat(adapter, "customer_balance_transaction", appliedIds)),
	);
};

export const invoicePaymentTax = async (
	adapter: DBAdapter,
	invoice: PayableInvoice,
	gross: number,
	paymentIntentId: string | null,
): Promise<number> => {
	const invoiceTotal =
		exactInteger(invoice.total) - exactInteger(invoice.amount_credited);
	const invoiceTax =
		exactInteger(invoice.tax) - exactInteger(invoice.tax_credited);
	const paidBefore = exactInteger(invoice.amount_paid);
	const credited =
		exactInteger(invoice.amount_credited) !== 0 ||
		Boolean(
			await getAdapterOperations(adapter).findOne("credit_notes", [
				{ field: "invoice_id", value: stripPrefix(invoice.id) },
			]),
		);
	if (!credited) {
		return captureTaxPortion({ gross, invoiceTotal, invoiceTax, paidBefore });
	}
	const owed = captureTaxPortion({
		gross: exactInteger(paidBefore + exactInteger(gross)),
		invoiceTotal,
		invoiceTax,
	});
	const booked = await invoiceVatBooked(
		adapter,
		stripPrefix(invoice.id),
		paymentIntentId && stripPrefix(paymentIntentId),
	);
	return Math.min(gross, Math.max(0, owed - booked));
};

export const invoiceTotalRelief = async (
	adapter: DBAdapter,
	invoiceId: string,
): Promise<number> => {
	const reliefs = await getAdapterOperations(adapter).findAll(
		"vat_bad_debt_reliefs",
		[{ field: "invoice_id", value: stripPrefix(invoiceId) }],
	);
	return reliefs.reduce(
		(sum, row) => exactInteger(sum + exactInteger(row.amount)),
		0,
	);
};

export const invoiceUnrecoveredRelief = async (
	adapter: DBAdapter,
	invoiceId: string,
	excludePaymentIntentId: string | null = null,
): Promise<number> => {
	const rawId = stripPrefix(invoiceId);
	const totalRelief = await invoiceTotalRelief(adapter, rawId);
	if (totalRelief <= 0) return 0;
	const recovered = await invoiceVatBooked(
		adapter,
		rawId,
		excludePaymentIntentId && stripPrefix(excludePaymentIntentId),
	);
	return Math.max(0, totalRelief - recovered);
};

export const accrualRecoveryTaxPortion = async (
	adapter: DBAdapter,
	invoice: PayableInvoice,
	gross: number,
	paymentIntentId: string | null,
): Promise<{ tax: number; hasRelief: boolean }> => {
	if (gross <= 0) return { tax: 0, hasRelief: false };
	const unrecovered = await invoiceUnrecoveredRelief(
		adapter,
		invoice.id,
		paymentIntentId,
	);
	if (unrecovered <= 0) return { tax: 0, hasRelief: false };
	const invoiceTotal =
		exactInteger(invoice.total) - exactInteger(invoice.amount_credited);
	const invoiceTax =
		exactInteger(invoice.tax) - exactInteger(invoice.tax_credited);
	const paidBefore = exactInteger(invoice.amount_paid);
	if (paidBefore + gross >= invoiceTotal) {
		return { tax: Math.min(gross, unrecovered), hasRelief: true };
	}
	const share = captureTaxPortion({
		gross,
		invoiceTotal,
		invoiceTax,
		paidBefore,
	});
	return {
		tax: Math.min(gross, unrecovered, share),
		hasRelief: true,
	};
};

export const invoiceUnpaidTaxShare = (
	invoice: Pick<
		PayableInvoice,
		"total" | "tax" | "amount_paid" | "amount_credited" | "tax_credited"
	>,
): number => {
	const invoiceTotal =
		exactInteger(invoice.total) - exactInteger(invoice.amount_credited);
	const invoiceTax =
		exactInteger(invoice.tax) - exactInteger(invoice.tax_credited);
	if (invoiceTax <= 0 || invoiceTotal <= 0) return 0;
	const paidTax = captureTaxPortion({
		gross: exactInteger(invoice.amount_paid),
		invoiceTotal,
		invoiceTax,
		paidBefore: 0,
	});
	return Math.max(0, invoiceTax - paidTax);
};
