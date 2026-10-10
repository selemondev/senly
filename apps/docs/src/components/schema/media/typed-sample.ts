import type { InferInsert, InferSelect } from "@senly/schema";

// A type-only import hovers as `any` in twoslash; the page hides this comment.
// oxlint-disable-next-line typescript/consistent-type-imports
import { invoices } from "./sample-schema";

export type Invoice = InferSelect<typeof invoices>;
export type NewInvoice = InferInsert<typeof invoices>;

export const draft: NewInvoice = {
	customerId: "0199c4b2-7d1e-7c3a-9f40-2b8e5d61a7c3",
	number: "INV-2026-0042",
	amountDue: "120.00",
	currency: "USD",
};

export const isSettled = (invoice: Invoice): boolean =>
	invoice.status === "paid" || invoice.status === "void";
