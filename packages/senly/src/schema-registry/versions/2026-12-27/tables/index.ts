import { index, makeTableRef, tableFromIR } from "@senly/schema";
import type { TableBuilder } from "@senly/schema/engine";

import { tables_2026_08_27 } from "../../2026-08-27/tables";
import { tables_2026_11_26 } from "../../2026-11-26/tables";
import { currencySchema, withCurrencyReferences } from "./currencies";
import { paymentAttemptSchema as attempts } from "./payment-attempts";

function byProvider(builder: TableBuilder) {
	const table = builder.$ir();
	const columns = makeTableRef(table.columns, table.name);
	return tableFromIR({
		...table,
		uniques: [
			...table.uniques.filter(
				(key) =>
					key.name !== table.name + "_provider_reference_idx" &&
					key.name !== "refunds_external_reversal_reference_idx",
			),
			{
				kind: "unique",
				name: table.name + "_provider_reference_key",
				columns: [columns.provider!, columns.providerReference!],
				propertyName: table.name + "ProviderReferenceKey",
			},
		],
	});
}

const receipts = tables_2026_11_26.paymentReceiptSchema.$ir();
const receipt = makeTableRef(receipts.columns, receipts.name);
const receiptLookup = index(
	"payment_receipts_network_transaction_account_idx",
).on(receipt.network, receipt.providerTransactionId, receipt.account);

const tables = {
	...tables_2026_08_27,
	...tables_2026_11_26,
	paymentAttemptSchema: attempts,
	paymentReceiptSchema: tableFromIR({
		...receipts,
		indexes: [...receipts.indexes, receiptLookup.$ir()],
	}),
	payoutSchema: byProvider(tables_2026_08_27.payoutSchema),
	refundSchema: byProvider(tables_2026_11_26.refundSchema),
	transactionSchema: byProvider(tables_2026_08_27.transactionSchema),
};

export const currencyTables: Record<string, TableBuilder> = Object.fromEntries(
	Object.entries(tables).flatMap(([key, builder]) => {
		const table = withCurrencyReferences(builder.$ir());
		return table ? [[key, table]] : [];
	}),
);

export const tables_2026_12_27 = { ...currencyTables, currencySchema };
