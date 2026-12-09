import { EndpointError } from "@senly/errors";
import { AuditActor, CollectionMethod, Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { voidInvoiceInTransaction } from "@/core/invoices/void-invoice";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"reads that must see every row of an invoice",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		it.each([5, 100])(
			"voiding an invoice is refused while a payment is in progress after %i failed attempts",
			async (failedAttempts) => {
				const customer = await kit.internalAdapter.createCustomer({
					email: `mwangi-${failedAttempts}@example.com`,
					first_name: "Mwangi",
					phone_number: `+2547120${String(failedAttempts).padStart(5, "0")}`,
				});
				const draft = await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				await kit.internalAdapter.createInvoiceItem({
					invoice_id: draft.id,
					description: "Water delivery",
					quantity: 1,
					unit_amount: 50_000,
					currency: Currency.KES,
				});
				const invoiceId = stripPrefix(draft.id);
				await kit.internalAdapter.finalizeInvoice(invoiceId);

				const attempt = (status: string) =>
					kit.adapter.create({
						model: "payment_intents",
						data: {
							currency: "KES",
							customer_id: stripPrefix(customer.id),
							invoice_id: invoiceId,
							amount: 50_000,
							status,
						},
					});
				for (let n = 0; n < failedAttempts; n++) await attempt("FAILED");
				await attempt("PROCESSING");

				let outcome: unknown;
				try {
					const voided = await runWithTransaction(kit.adapter, () =>
						voidInvoiceInTransaction(kit.internalAdapter, invoiceId, {
							apiVersion: "2026-11-26",
							requestId: "req_void",
							audit: { actor_type: AuditActor.SYSTEM },
						}),
					);
					outcome = voided?.invoice.status ?? null;
				} catch (error) {
					const cause = error instanceof EndpointError ? error.cause : error;
					outcome =
						cause instanceof Object && "errorCode" in cause
							? cause.errorCode
							: String(cause);
				}

				expect(outcome).toBe("PAYMENT_IN_PROGRESS");
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from invoices where id = $1",
					[invoiceId],
				);
				expect(rows[0]?.status).toBe("OPEN");
			},
		);
	},
);
