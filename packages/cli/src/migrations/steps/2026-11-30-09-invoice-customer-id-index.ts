import { onlineIndexStep } from "./online-index";

export const invoiceCustomerIdIndex = onlineIndexStep({
	id: "2026-11-30-09-invoice-customer-id-index",
	table: "invoices",
	index: "invoices_customer_id_idx",
	columns: ["customer_id", "id"],
});
