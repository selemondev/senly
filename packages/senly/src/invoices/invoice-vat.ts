import {
	CustomerBalanceTransactionType,
	LedgerAccount,
	LedgerDirection,
} from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { captureTaxPortion } from "@/core/ledger";
import type { DBAdapter } from "@/core/types/db/adapter";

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
	return Number(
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
		await ops.findMany("payment_intents", [
			{ field: "invoice_id", value: invoiceId },
		])
	)
		.map((intent) => intent.id)
		.filter((id) => id !== excludePaymentIntentId);
	const appliedIds = (
		await ops.findMany("customer_balance_transactions", [
			{ field: "invoice_id", value: invoiceId },
			{ field: "type", value: CustomerBalanceTransactionType.INVOICE_APPLIED },
		])
	).map((movement) => movement.id);
	return (
		(await bookedVat(adapter, "payment_intent", paymentIntentIds)) +
		(await bookedVat(adapter, "customer_balance_transaction", appliedIds))
	);
};

export const invoicePaymentTax = async (
	adapter: DBAdapter,
	invoice: PayableInvoice,
	gross: number,
	paymentIntentId: string | null,
): Promise<number> => {
	const invoiceTotal = Number(invoice.total) - Number(invoice.amount_credited);
	const invoiceTax = Number(invoice.tax) - Number(invoice.tax_credited);
	const paidBefore = Number(invoice.amount_paid);
	const credited =
		Number(invoice.amount_credited) !== 0 ||
		Boolean(
			await getAdapterOperations(adapter).findOne("credit_notes", [
				{ field: "invoice_id", value: stripPrefix(invoice.id) },
			]),
		);
	if (!credited) {
		return captureTaxPortion({ gross, invoiceTotal, invoiceTax, paidBefore });
	}
	const owed = captureTaxPortion({
		gross: paidBefore + gross,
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
