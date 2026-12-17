import { ApiError } from "@senly/errors";
import { AuditActor, CreditNoteStatus, InvoiceStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { voidCreditNote } from "@/core/credit-notes/credit-notes";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const writer = {
	apiVersion: "2026-11-26",
	audit: { actor_type: AuditActor.API },
};

describe.skipIf(skip !== null)("voidCreditNote (real PostgreSQL)", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
	});

	const seedCreditedInvoice = async () => {
		const [customerId, invoiceId, creditNoteId] = [
			uuidv7(),
			uuidv7(),
			uuidv7(),
		];
		await kit.pool.query(
			`insert into customers (id, first_name, email, updated_at)
			 values ($1, 'Wanjiru', 'wanjiru@example.com', now())`,
			[customerId],
		);
		await kit.pool.query(
			`insert into invoices
			   (currency, id, number, customer_id, status, subtotal, total, amount_due,
			    amount_credited, finalized_at, updated_at)
			 values ('KES', $1, 'INV-CN-1', $2, 'OPEN', 1000, 1000, 800, 200, now(), now())`,
			[invoiceId, customerId],
		);
		await kit.pool.query(
			`insert into credit_notes
			   (currency, id, number, invoice_id, customer_id, outcome, amount, updated_at)
			 values ('KES', $1, 'CN-1', $2, $3, 'REDUCE_AMOUNT_DUE', 200, now())`,
			[creditNoteId, invoiceId, customerId],
		);
		return { invoiceId, creditNoteId };
	};

	test("voids an issued credit note and restores the invoice amount due", async () => {
		const { invoiceId, creditNoteId } = await seedCreditedInvoice();

		const change = await voidCreditNote(
			kit.internalAdapter,
			kit.adapter,
			creditNoteId,
			writer,
		);

		expect(change.creditNote.status).toBe(CreditNoteStatus.VOID);
		expect(change.creditNote.voided_at).not.toBeNull();
		const { rows } = await kit.pool.query<{
			status: string;
			amount_due: string;
		}>("select status, amount_due::text from invoices where id = $1", [
			invoiceId,
		]);
		expect(rows[0]).toEqual({ status: InvoiceStatus.OPEN, amount_due: "1000" });
	});

	test("refuses to void a credit note twice", async () => {
		const { creditNoteId } = await seedCreditedInvoice();
		await voidCreditNote(
			kit.internalAdapter,
			kit.adapter,
			creditNoteId,
			writer,
		);

		let error: Error | null = null;
		try {
			await voidCreditNote(
				kit.internalAdapter,
				kit.adapter,
				creditNoteId,
				writer,
			);
		} catch (caught) {
			if (!(caught instanceof Error)) throw caught;
			error = caught;
		}

		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			errorCode: "CREDIT_NOTE_NOT_VOIDABLE",
			statusCode: 409,
		});
		expect(error?.message).toContain("it is already void.");
	});
});
