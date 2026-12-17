import { randomUUID } from "node:crypto";

import type { QueryFn } from "@senly/schema/engine";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	AuditActor,
	CollectionMethod,
	CreditNoteOutcome,
	InvoiceStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import {
	createCreditNote,
	voidCreditNote,
} from "@/core/credit-notes/credit-notes";
import {
	applyBalanceToInvoice,
	applyBalanceToOpenInvoices,
	creditBalance,
} from "@/core/customer-balance";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { voidInvoiceInTransaction } from "@/core/invoices/void-invoice";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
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

const DIALECTS = ["postgres", "mysql"] as const;
type Dialect = (typeof DIALECTS)[number];
type Row = Awaited<ReturnType<QueryFn>>["rows"][number];

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	query: (text: string, params?: unknown[]) => Promise<Row[]>;
}

const PRO = 150_000;
const writer = { apiVersion: DEFAULT_VERSION };
const auditedWriter = {
	apiVersion: DEFAULT_VERSION,
	audit: { actor_type: AuditActor.API },
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"how the customer balance pays invoices on PostgreSQL and MySQL",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		// SAFETY: populated for both dialects in beforeAll before any test runs.
		const backends = {} as Record<Dialect, Backend>;
		let seq = 0;

		const bind = (
			runtime: DatabaseRuntime,
			query: Backend["query"],
		): Backend => {
			const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
			// SAFETY: the drizzle factory returns the adapter for these options.
			const adapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			return { adapter, internal: createInternalAdapter(adapter), query };
		};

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
			backends.postgres = bind(
				await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
				async (text, params = []) => (await pg.pool.query(text, params)).rows,
			);
			backends.mysql = bind(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
				async (text, params = []) => {
					const [rows] = await mysql.pool.query(
						text.replace(/\$\d+/g, "?"),
						params,
					);
					// SAFETY: every query in this file is a SELECT returning row objects.
					return rows as Row[];
				},
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const seedCustomer = (backend: Backend) => {
			seq += 1;
			return backend.internal.createCustomer({
				email: `balance-${seq}-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedDraft = async (
			backend: Backend,
			customerId: string,
			total: number,
		) => {
			const invoice = await backend.internal.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			// SAFETY: partial update only sets invoice total columns on the seeded draft row.
			const patch = { subtotal: total, total, amount_due: total } as never;
			await backend.adapter.update({
				model: "invoices",
				where: [{ field: "id", value: stripPrefix(invoice.id) }],
				update: patch,
			});
			return invoice;
		};

		const grant = async (
			backend: Backend,
			customerId: string,
			amount: number,
		) => {
			const credited = await creditBalance(
				backend.internal,
				backend.adapter,
				{
					currency: "KES",
					customerId: stripPrefix(customerId),
					type: "ADJUSTMENT",
					amount,
					idempotencyKey: `grant-${randomUUID()}`,
				},
				writer,
			);
			expect(credited.created).toBe(true);
		};

		const invoiceRow = async (backend: Backend, invoiceId: string) => {
			const [row] = await backend.query(
				"select status, total, amount_paid, amount_due, balance_applied from invoices where id = $1",
				[stripPrefix(invoiceId)],
			);
			return {
				status: row!.status,
				amount_paid: Number(row!.amount_paid),
				amount_due: Number(row!.amount_due),
				balance_applied: Number(row!.balance_applied),
			};
		};

		const balanceOf = async (backend: Backend, customerId: string) => {
			const [row] = await backend.query(
				"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
				[stripPrefix(customerId)],
			);
			return Number(row?.balance ?? 0);
		};

		const movements = async (
			backend: Backend,
			customerId: string,
			type: string,
		) =>
			(
				await backend.query(
					"select amount from customer_balance_transactions where customer_id = $1 and type = $2 order by id",
					[stripPrefix(customerId), type],
				)
			).map((row) => Number(row.amount));

		it.each(DIALECTS)(
			"%s: a balance of KES 3,000 with open invoices A (older, KES 2,000) and B (KES 2,000) marks A PAID, leaves KES 1,000 due on B and leaves the balance at 0",
			async (dialect) => {
				const backend = backends[dialect];
				const customer = await seedCustomer(backend);
				const draftA = await seedDraft(backend, customer.id, 200_000);
				const draftB = await seedDraft(backend, customer.id, 200_000);
				const a = await backend.internal.finalizeInvoice(draftA.id);
				const b = await backend.internal.finalizeInvoice(draftB.id);
				expect(a?.status).toBe(InvoiceStatus.OPEN);
				expect(b?.status).toBe(InvoiceStatus.OPEN);
				await grant(backend, customer.id, 300_000);

				const applied = await applyBalanceToOpenInvoices(
					backend.internal,
					backend.adapter,
					{ customerId: stripPrefix(customer.id) },
					writer,
				);

				expect(applied.applications).toHaveLength(2);
				expect(await invoiceRow(backend, draftA.id)).toEqual({
					status: InvoiceStatus.PAID,
					amount_paid: 200_000,
					amount_due: 0,
					balance_applied: 200_000,
				});
				expect(await invoiceRow(backend, draftB.id)).toEqual({
					status: InvoiceStatus.OPEN,
					amount_paid: 100_000,
					amount_due: 100_000,
					balance_applied: 100_000,
				});
				expect(await balanceOf(backend, customer.id)).toBe(0);
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: two KES 1,500 invoices that finalize at the same time against a balance of KES 1,500 apply KES 1,500 in total and leave the balance at 0",
			async (dialect) => {
				const backend = backends[dialect];
				const customer = await seedCustomer(backend);
				const draftA = await seedDraft(backend, customer.id, PRO);
				const draftB = await seedDraft(backend, customer.id, PRO);
				await grant(backend, customer.id, PRO);

				const finalized = await Promise.all([
					backend.internal.finalizeInvoice(draftA.id),
					backend.internal.finalizeInvoice(draftB.id),
				]);

				expect(finalized.map((invoice) => invoice?.status).sort()).toEqual([
					InvoiceStatus.OPEN,
					InvoiceStatus.PAID,
				]);
				const rows = [
					await invoiceRow(backend, draftA.id),
					await invoiceRow(backend, draftB.id),
				];
				expect(rows.reduce((sum, row) => sum + row.balance_applied, 0)).toBe(
					PRO,
				);
				expect(rows.reduce((sum, row) => sum + row.amount_due, 0)).toBe(PRO);
				expect(await balanceOf(backend, customer.id)).toBe(0);
				expect(
					(await movements(backend, customer.id, "INVOICE_APPLIED")).reduce(
						(sum, amount) => sum + amount,
						0,
					),
				).toBe(-PRO);
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: voiding an invoice with KES 500 of balance applied returns KES 500 once, also with 12 void calls at the same time",
			async (dialect) => {
				const backend = backends[dialect];
				const customer = await seedCustomer(backend);
				const draft = await seedDraft(backend, customer.id, PRO);
				await grant(backend, customer.id, 50_000);
				const open = await backend.internal.finalizeInvoice(draft.id);
				expect(open).toMatchObject({
					status: InvoiceStatus.OPEN,
					balance_applied: 50_000,
					amount_due: 100_000,
				});
				expect(await balanceOf(backend, customer.id)).toBe(0);

				const results = await Promise.allSettled(
					Array.from({ length: 12 }, () =>
						runWithTransaction(
							backend.adapter,
							() =>
								voidInvoiceInTransaction(
									backend.internal,
									stripPrefix(draft.id),
									auditedWriter,
								),
							{ requireTransaction: true },
						),
					),
				);

				const voided = results.filter(
					(result) => result.status === "fulfilled" && result.value !== null,
				);
				expect(
					voided,
					JSON.stringify(results.map((r) => r.status)),
				).toHaveLength(1);
				expect(await balanceOf(backend, customer.id)).toBe(50_000);
				expect(
					await movements(backend, customer.id, "INVOICE_VOID_RETURNED"),
				).toEqual([50_000]);
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: an invoice whose amount due goes back up after a credit note is voided takes a second balance payment and the balance moves again",
			async (dialect) => {
				const backend = backends[dialect];
				const customer = await seedCustomer(backend);
				const draft = await seedDraft(backend, customer.id, 200_000);
				const open = await backend.internal.finalizeInvoice(draft.id);
				expect(open?.status).toBe(InvoiceStatus.OPEN);
				const note = await createCreditNote(
					backend.internal,
					backend.adapter,
					{
						invoice_id: draft.id,
						amount: 100_000,
						outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					},
					auditedWriter,
				);
				expect(await invoiceRow(backend, draft.id)).toMatchObject({
					amount_due: 100_000,
				});
				await grant(backend, customer.id, 50_000);
				const first = await applyBalanceToInvoice(
					backend.internal,
					backend.adapter,
					{ invoiceId: stripPrefix(draft.id), onPaymentInProgress: "throw" },
					writer,
				);
				expect(first.applied).toBe(50_000);
				await voidCreditNote(
					backend.internal,
					backend.adapter,
					addPrefix("credit_notes", note.creditNote.id),
					auditedWriter,
				);
				expect(await invoiceRow(backend, draft.id)).toMatchObject({
					status: InvoiceStatus.OPEN,
					amount_paid: 50_000,
					amount_due: 150_000,
				});
				await grant(backend, customer.id, 100_000);

				const second = await applyBalanceToInvoice(
					backend.internal,
					backend.adapter,
					{ invoiceId: stripPrefix(draft.id), onPaymentInProgress: "throw" },
					writer,
				);

				expect(second.applied).toBe(100_000);
				expect(await invoiceRow(backend, draft.id)).toEqual({
					status: InvoiceStatus.OPEN,
					amount_paid: 150_000,
					amount_due: 50_000,
					balance_applied: 150_000,
				});
				expect(await balanceOf(backend, customer.id)).toBe(0);
				expect(
					await movements(backend, customer.id, "INVOICE_APPLIED"),
				).toEqual([-50_000, -100_000]);
			},
			120_000,
		);
	},
);
