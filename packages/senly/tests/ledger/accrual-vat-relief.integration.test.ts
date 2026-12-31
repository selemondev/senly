import { randomUUID } from "node:crypto";

import type { PublicLogger } from "@senly/logger";
import {
	AuditActor,
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	EventsEnum,
	InvoiceStatus,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { router } from "@/core/api";
import { runWithTransaction } from "@/core/context";
import { fixedClock, runWithClock } from "@/core/context/clock";
import { createPaymentContext } from "@/core/context/create-payment-context";
import {
	createCreditNote,
	voidCreditNote,
} from "@/core/credit-notes/credit-notes";
import { applyBalanceToInvoice, creditBalance } from "@/core/customer-balance";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	ALL_INVARIANTS,
	assertInvariants,
	type InvoiceRow,
	type LedgerLeg,
} from "@/core/invariants";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { recordVatBadDebtReliefInTransaction } from "@/core/invoices/vat-bad-debt-relief";
import {
	markInvoiceUncollectibleInTransaction,
	voidInvoiceInTransaction,
} from "@/core/invoices/void-invoice";
import {
	readVatTotalsByCurrencyAndBasis,
	resolveVatBasis,
	type VatBasis,
} from "@/core/ledger";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postPaymentCapture } from "@/core/payments/capture";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { buildRevenueReport } from "@/core/reports/build";
import type { SenlyOptions } from "@/core/types/init";
import { darajaRegistryFactory } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";

const silentLogger: PublicLogger = {
	set: () => {},
	info: () => {},
	warn: () => {},
	logWarning: () => {},
	error: () => {},
	flush: async () => {},
};

const TEST_SECRET = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;

const fakeRedis = () =>
	partialFake<SenlyOptions["redis"]>({
		get: async () => null,
		set: async () => {},
		del: async () => {},
	});

const clockAt = (at: Date) => fixedClock("tc_accrual_vat", at);

const captureContextFor = (vatBasis?: VatBasis) => ({
	options: partialFake<SenlyOptions>(vatBasis ? { tax: { vatBasis } } : {}),
	vatBasis,
	logger: silentLogger,
});

const readFullSnapshot = async (db: TestDatabase) => {
	const ops = getAdapterOperations(db.adapter);
	const [entries, invoices, intents, movements, creditNotes, refunds, reliefs] =
		await Promise.all([
			ops.findAll("ledger_entries"),
			ops.findAll("invoices"),
			ops.findAll("payment_intents"),
			ops.findAll("customer_balance_transactions"),
			ops.findAll("credit_notes"),
			ops.findAll("refunds"),
			ops.findAll("vat_bad_debt_reliefs"),
		]);

	const intentInvoice = new Map(
		intents.flatMap((intent) =>
			intent.invoice_id
				? [[String(intent.id), String(intent.invoice_id)] as const]
				: [],
		),
	);
	const balanceById = new Map(
		movements.map((m) => [
			String(m.id),
			{
				invoiceId: m.invoice_id ? String(m.invoice_id) : null,
				type: String(m.type),
			},
		]),
	);
	const creditNoteInvoice = new Map(
		creditNotes.map((cn) => [String(cn.id), String(cn.invoice_id)]),
	);
	const refundInvoice = new Map(
		refunds.flatMap((r) => {
			const inv = intentInvoice.get(String(r.payment_intent_id));
			return inv ? [[String(r.id), inv] as const] : [];
		}),
	);
	const invoiceBasis = new Map(
		invoices.map((inv) => [String(inv.id), inv.vat_basis ?? null]),
	);
	const reliefByInvoice = new Map<string, number>();
	for (const r of reliefs) {
		const id = String(r.invoice_id);
		reliefByInvoice.set(id, (reliefByInvoice.get(id) ?? 0) + Number(r.amount));
	}

	const ledgerLegs: LedgerLeg[] = entries.map((row) => {
		const sourceType = String(row.source_type);
		const sourceId = String(row.source_id);
		let invoiceId: string | null = null;
		let balanceMovementType: string | null = null;
		if (
			sourceType === "invoice" ||
			sourceType === "invoice_tax_point" ||
			sourceType === "invoice_void" ||
			sourceType === "vat_bad_debt_relief"
		) {
			invoiceId = sourceId;
		} else if (sourceType === "payment_intent") {
			invoiceId = intentInvoice.get(sourceId) ?? null;
		} else if (sourceType === "customer_balance_transaction") {
			const detail = balanceById.get(sourceId);
			invoiceId = detail?.invoiceId ?? null;
			balanceMovementType = detail?.type ?? null;
		} else if (sourceType === "credit_note") {
			const noteId = sourceId.endsWith(":void")
				? sourceId.slice(0, -5)
				: sourceId;
			invoiceId = creditNoteInvoice.get(noteId) ?? null;
		} else if (sourceType === "refund") {
			invoiceId = refundInvoice.get(sourceId) ?? null;
		}
		const stamped = invoiceId ? invoiceBasis.get(invoiceId) : null;
		return {
			entryGroupId: String(row.entry_group_id),
			account: String(row.account),
			direction: row.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
			amount: Number(row.amount),
			currency: String(row.currency),
			sourceType,
			sourceId,
			provider: row.provider ?? null,
			invoiceId,
			vatBasis: stamped === "cash" || stamped === "accrual" ? stamped : "cash",
			balanceMovementType,
		};
	});

	const invoiceRows: InvoiceRow[] = invoices.map((row) => ({
		id: String(row.id),
		subtotal: Number(row.subtotal),
		tax: Number(row.tax),
		discount: Number(row.discount),
		total: Number(row.total),
		amountPaid: Number(row.amount_paid),
		amountCredited: Number(row.amount_credited ?? 0),
		taxCredited: Number(row.tax_credited ?? 0),
		amountDue: Number(row.amount_due),
		status: String(row.status),
		currency: String(row.currency),
		finalizedAt: row.finalized_at ?? null,
		vatBasis: row.vat_basis ?? null,
		vatBadDebtRelief: reliefByInvoice.get(String(row.id)) ?? 0,
	}));

	return { ledgerLegs, invoices: invoiceRows };
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"accrual VAT with bad-debt relief (real PostgreSQL)",
	() => {
		let db: TestDatabase;
		let seq = 0;

		let registry: Awaited<ReturnType<typeof darajaRegistryFactory>>;
		beforeAll(async () => {
			registry = await darajaRegistryFactory();
			vi.stubEnv("SENLY_SECRET", TEST_SECRET);
			db = await createTestDatabase(undefined, registry);
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await db?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await db.reset();
		});

		async function configuredContext(
			adapter: TestDatabase["adapter"],
			options: SenlyOptions,
		) {
			const context = await createPaymentContext(adapter, options);
			context.paymentRegistry = registry();
			return context;
		}

		const internalFor = (vatBasis: VatBasis) =>
			createInternalAdapter(db.adapter, {
				apiVersion: "2026-11-26",
				instanceSecret: TEST_SECRET,
				paymentRegistry: registry,
				vatBasis,
			});

		const seedCustomer = async (
			internal: ReturnType<typeof internalFor>,
			tag: string,
		) => {
			seq += 1;
			return internal.createCustomer({
				email: `accrual-${tag}-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+254701${String(seq).padStart(6, "0")}`,
			});
		};

		const createAndFinalizeKes1500 = async (
			internal: ReturnType<typeof internalFor>,
			customerId: string,
			at: Date,
			options?: { partialPayments?: "allowed" | "disallowed" },
		) => {
			return runWithClock(clockAt(at), async () => {
				const draft = await internal.createInvoice({
					currency: Currency.KES,
					customer_id: customerId,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 30,
					partial_payments: options?.partialPayments ?? "allowed",
				});
				await internal.createInvoiceItem({
					invoice_id: draft.id,
					description: "Pro plan",
					quantity: 1,
					unit_amount: 129_310,
					currency: Currency.KES,
				});
				await db.pool.query(
					`update invoice_line_items set tax_amount = 20690 where invoice_id = $1`,
					[stripPrefix(draft.id)],
				);
				await db.pool.query(
					`update invoices set subtotal = 129310, tax = 20690, total = 150000, amount_due = 150000 where id = $1`,
					[stripPrefix(draft.id)],
				);
				const finalized = await internal.finalizeInvoice(draft.id);
				expect(finalized).not.toBeNull();
				return finalized!;
			});
		};

		const capturePayment = async (
			internal: ReturnType<typeof internalFor>,
			invoice: { id: string; customer_id: string },
			amount: number,
			at: Date,
			vatBasis?: VatBasis,
		) => {
			return runWithClock(clockAt(at), async () => {
				const intent = await internal.createPaymentIntent({
					amount,
					currency: Currency.KES,
					phone_number: "+254701000001",
					customer_id: invoice.customer_id,
					provider: "daraja",
					invoice_id: invoice.id,
				});
				await runWithTransaction(
					db.adapter,
					async () => {
						const succeeded = await internal.updatePaymentIntentStatusIfCurrent(
							intent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								provider_transaction_id: `MP_${randomUUID().slice(0, 8)}`,
								completed_at: at,
							},
						);
						await postPaymentCapture(
							db.adapter,
							internal,
							captureContextFor(vatBasis),
							succeeded!,
							at,
						);
						await applySucceededPaymentToInvoice(internal, succeeded!, {
							apiVersion: "2026-11-26",
							requestId: `req_${randomUUID().slice(0, 8)}`,
							refundUnapplied: true,
						});
					},
					{ requireTransaction: true },
				);
				return intent;
			});
		};

		const assertClean = async () => {
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
			const snapshot = await readFullSnapshot(db);
			assertInvariants(snapshot, ALL_INVARIANTS);
		};

		it("voiding and reissuing an accrual credit restores the same VAT allowance", async () => {
			const internal = internalFor("accrual");
			const customer = await seedCustomer(internal, "reissue");
			const invoice = await createAndFinalizeKes1500(
				internal,
				customer.id,
				new Date("2026-03-10T10:00:00Z"),
			);
			const writer = {
				apiVersion: "2026-11-26",
				audit: { actor_type: AuditActor.API },
			} as const;
			const issue = () =>
				createCreditNote(
					internal,
					db.adapter,
					{
						invoice_id: invoice.id,
						amount: 120_000,
						outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					},
					writer,
				);
			const original = await issue();
			expect(original.creditNote.tax).toBe(16_552);
			await voidCreditNote(
				internal,
				db.adapter,
				original.creditNote.id,
				writer,
			);
			const replacement = await issue();
			expect(replacement.creditNote.tax).toBe(16_552);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toMatchObject([
				{ currency: "KES", basis: "accrual", balance: 4138 },
			]);
			await assertClean();
		});
		it("AC1 & AC2: KES 1,500 invoice finalized in March and paid in April puts vat_due in March under accrual and April under cash, and VAT_PAYABLE ends equal", async () => {
			const march = new Date("2026-03-15T12:00:00Z");
			const april = new Date("2026-04-15T12:00:00Z");
			const accrualInternal = internalFor("accrual");
			const cashInternal = internalFor("cash");

			const accrualCustomer = await seedCustomer(accrualInternal, "ac1-acc");
			const cashCustomer = await seedCustomer(cashInternal, "ac1-cash");

			const accrualInvoice = await createAndFinalizeKes1500(
				accrualInternal,
				accrualCustomer.id,
				march,
			);
			const cashInvoice = await createAndFinalizeKes1500(
				cashInternal,
				cashCustomer.id,
				march,
			);

			await capturePayment(
				accrualInternal,
				accrualInvoice,
				150_000,
				april,
				"accrual",
			);
			await capturePayment(cashInternal, cashInvoice, 150_000, april, "cash");

			const report = await buildRevenueReport(
				db.adapter,
				{
					start: Date.UTC(2026, 2, 1) / 1000,
					end: Date.UTC(2026, 4, 1) / 1000,
					interval: "month",
				},
				Date.UTC(2026, 4, 1) / 1000,
			);

			expect(report.data).toHaveLength(2);
			expect(report.data[0]).toMatchObject({
				vat_due: 20_690,
				vat_due_accrual: 20_690,
				vat_due_cash: 0,
			});
			expect(report.data[1]).toMatchObject({
				vat_due: 20_690,
				vat_due_cash: 20_690,
				vat_due_accrual: 0,
			});

			const vatTotals = await readVatTotalsByCurrencyAndBasis(db.adapter);
			expect(vatTotals).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
			]);

			await assertClean();
		});

		it("AC3: relief endpoint enforces UNCOLLECTIBLE + accrual + once, recovers tax on later capture, and handles refunds, credit notes, and voids", async () => {
			const ctx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
					rateLimit: { enabled: false },
					tax: { vatBasis: "accrual" },
				}),
			);
			const { handler } = router(ctx, { routeServerOnly: "all" });
			const { handler: publicHandler } = router(ctx);
			const callRelief = async (
				invoiceId: string,
				body: { actor: string; note: string },
				idempotencyKey?: string,
			) => {
				const headers = new Headers({ "content-type": "application/json" });
				if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
				const res = await handler(
					new Request(
						`http://localhost:3000/api/billing/invoices/${invoiceId}/vat_bad_debt_relief`,
						{
							method: "POST",
							headers,
							body: JSON.stringify(body),
						},
					),
				);
				return { status: res.status, json: await res.json() };
			};

			const accrualInternal = ctx.internalAdapter;
			const cashInternal = internalFor("cash");
			const customer = await seedCustomer(accrualInternal, "ac3");

			const march = new Date("2026-03-10T10:00:00Z");
			const april = new Date("2026-04-10T10:00:00Z");
			const may = new Date("2026-05-10T10:00:00Z");

			const inv = await createAndFinalizeKes1500(
				accrualInternal,
				customer.id,
				march,
			);
			const publicRes = await publicHandler(
				new Request(
					`http://localhost:3000/api/billing/invoices/${inv.id}/vat_bad_debt_relief`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"idempotency-key": `rel-pub-${randomUUID()}`,
						},
						body: JSON.stringify({
							actor: "finance@example.com",
							note: "public caller",
						}),
					},
				),
			);
			expect(publicRes.status).toBe(404);
			const openRefusal = await callRelief(
				inv.id,
				{ actor: "finance@example.com", note: "too early" },
				`rel-open-${randomUUID()}`,
			);
			expect(openRefusal.status).toBe(400);
			expect(openRefusal.json.error.code).toBe("VAT_RELIEF_NOT_AVAILABLE");

			const cashInv = await createAndFinalizeKes1500(
				cashInternal,
				customer.id,
				march,
			);
			await runWithTransaction(
				db.adapter,
				() =>
					markInvoiceUncollectibleInTransaction(cashInternal, cashInv.id, {
						apiVersion: "2026-11-26",
						audit: { actor_type: AuditActor.API },
					}),
				{ requireTransaction: true },
			);
			const cashRefusal = await callRelief(
				cashInv.id,
				{ actor: "finance@example.com", note: "cash invoice" },
				`rel-cash-${randomUUID()}`,
			);
			expect(cashRefusal.status).toBe(400);
			expect(cashRefusal.json.error.code).toBe("VAT_RELIEF_NOT_AVAILABLE");

			const noKey = await callRelief(inv.id, {
				actor: "finance@example.com",
				note: "missing key",
			});
			expect(noKey.status).toBe(400);
			expect(noKey.json.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

			await runWithClock(clockAt(april), () =>
				runWithTransaction(
					db.adapter,
					() =>
						markInvoiceUncollectibleInTransaction(accrualInternal, inv.id, {
							apiVersion: "2026-11-26",
							audit: { actor_type: AuditActor.API },
						}),
					{ requireTransaction: true },
				),
			);

			const key1 = `rel-apply-${randomUUID()}`;
			const applied = await runWithClock(clockAt(april), () =>
				callRelief(
					inv.id,
					{ actor: "finance@example.com", note: "statutory write-off" },
					key1,
				),
			);
			expect(applied.status).toBe(201);
			expect(applied.json).toMatchObject({
				object: "vat_bad_debt_relief",
				invoice_id: inv.id,
				currency: "KES",
				amount: 20_690,
				actor: "finance@example.com",
				note: "statutory write-off",
			});

			const replay = await callRelief(
				inv.id,
				{ actor: "finance@example.com", note: "statutory write-off" },
				key1,
			);
			expect(replay.status).toBe(201);
			expect(replay.json.id).toBe(applied.json.id);

			const second = await callRelief(
				inv.id,
				{ actor: "finance@example.com", note: "duplicate attempt" },
				`rel-second-${randomUUID()}`,
			);
			expect(second.status).toBe(400);
			expect(second.json.error.code).toBe("VAT_RELIEF_NOT_AVAILABLE");

			const events = await getAdapterOperations(db.adapter).findAll("events", [
				{ field: "type", value: EventsEnum.INVOICE_VAT_RELIEF_RECORDED },
			]);
			expect(events).toHaveLength(1);

			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690,
					debited: 20_690,
					balance: 0,
				},
			]);
			await assertClean();

			await capturePayment(accrualInternal, inv, 50_000, may, "accrual");
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690 + 6_897,
					debited: 20_690,
					balance: 6_897,
				},
			]);
			await assertClean();

			const finalIntent = await capturePayment(
				accrualInternal,
				inv,
				100_000,
				may,
				"accrual",
			);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690 + 20_690,
					debited: 20_690,
					balance: 20_690,
				},
			]);
			await assertClean();

			const plainRefund = await internalFor("accrual").createRefund({
				payment_intent_id: finalIntent.id,
				customer_id: customer.id,
				amount: 50_000,
				currency: Currency.KES,
				provider: "daraja",
			});
			await accrualInternal.updateRefundStatusIfCurrent(
				plainRefund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await runWithTransaction(
				db.adapter,
				async () => {
					await accrualInternal.updateRefundStatusIfCurrent(
						plainRefund.id,
						[RefundStatus.PROCESSING],
						{ status: RefundStatus.SUCCEEDED, succeeded_at: may },
					);
					await postSettledRefund(
						db.adapter,
						accrualInternal,
						{ ...plainRefund, provider: "daraja", currency: Currency.KES },
						0,
					);
				},
				{ requireTransaction: true },
			);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690 + 20_690,
					debited: 20_690,
					balance: 20_690,
				},
			]);
			await assertClean();

			const invForCn = await createAndFinalizeKes1500(
				accrualInternal,
				customer.id,
				may,
			);
			await createCreditNote(
				accrualInternal,
				db.adapter,
				{
					invoice_id: invForCn.id,
					amount: 150_000,
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				},
				{
					apiVersion: "2026-11-26",
					audit: { actor_type: AuditActor.API },
				},
			);
			const invForVoid = await createAndFinalizeKes1500(
				accrualInternal,
				customer.id,
				may,
			);
			await runWithTransaction(
				db.adapter,
				() =>
					voidInvoiceInTransaction(accrualInternal, invForVoid.id, {
						apiVersion: "2026-11-26",
						audit: { actor_type: AuditActor.API },
					}),
				{ requireTransaction: true },
			);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690 * 4,
					debited: 20_690 * 3,
					balance: 20_690,
				},
			]);
			await assertClean();

			const otherUncollectible = await createAndFinalizeKes1500(
				accrualInternal,
				customer.id,
				may,
			);
			await runWithClock(clockAt(may), () =>
				runWithTransaction(
					db.adapter,
					() =>
						markInvoiceUncollectibleInTransaction(
							accrualInternal,
							otherUncollectible.id,
							{
								apiVersion: "2026-11-26",
								audit: { actor_type: AuditActor.API },
							},
						),
					{ requireTransaction: true },
				),
			);
			const crossInvoiceReuse = await callRelief(
				otherUncollectible.id,
				{ actor: "finance@example.com", note: "statutory write-off" },
				key1,
			);
			expect(crossInvoiceReuse.status).toBe(422);
			expect(crossInvoiceReuse.json.error.code).toBe("IDEMPOTENCY_KEY_REUSE");

			await db.pool.query(`delete from idempotency_records where key = $1`, [
				key1,
			]);
			const sameInvoiceAfterEviction = await callRelief(
				inv.id,
				{ actor: "finance@example.com", note: "statutory write-off" },
				key1,
			);
			expect(sameInvoiceAfterEviction.status).toBe(201);
			expect(sameInvoiceAfterEviction.json.id).toBe(applied.json.id);

			await db.pool.query(`delete from idempotency_records where key = $1`, [
				key1,
			]);
			const sameInvoiceDifferentNoteAfterEviction = await callRelief(
				inv.id,
				{ actor: "finance@example.com", note: "different note" },
				key1,
			);
			expect(sameInvoiceDifferentNoteAfterEviction.status).toBe(422);
			expect(sameInvoiceDifferentNoteAfterEviction.json.error.code).toBe(
				"IDEMPOTENCY_KEY_REUSE",
			);

			await db.pool.query(`delete from idempotency_records where key = $1`, [
				key1,
			]);
			const crossInvoiceConstraintReuse = await callRelief(
				otherUncollectible.id,
				{ actor: "finance@example.com", note: "statutory write-off" },
				key1,
			);
			expect(crossInvoiceConstraintReuse.status).toBe(422);
			expect(crossInvoiceConstraintReuse.json.error.code).toBe(
				"IDEMPOTENCY_KEY_REUSE",
			);
			await assertClean();
		});

		it("AC3 (partial payment before relief + post-relief balance recovery): relieves only unpaid tax share and recovers via balance application", async () => {
			const accrualInternal = internalFor("accrual");
			const customer = await seedCustomer(accrualInternal, "partial-relief");
			const march = new Date("2026-03-05T10:00:00Z");
			const april = new Date("2026-04-05T10:00:00Z");

			const inv = await createAndFinalizeKes1500(
				accrualInternal,
				customer.id,
				march,
			);
			await capturePayment(accrualInternal, inv, 50_000, march, "accrual");

			await runWithTransaction(
				db.adapter,
				() =>
					markInvoiceUncollectibleInTransaction(accrualInternal, inv.id, {
						apiVersion: "2026-11-26",
						audit: { actor_type: AuditActor.API },
					}),
				{ requireTransaction: true },
			);

			const recorded = await runWithClock(clockAt(april), () =>
				runWithTransaction(
					db.adapter,
					() =>
						recordVatBadDebtReliefInTransaction(
							accrualInternal,
							db.adapter,
							{
								invoiceId: inv.id,
								actor: "ops@example.com",
								note: "unpaid balance written off",
								idempotencyKey: `partial-rel-${randomUUID()}`,
							},
							{
								apiVersion: "2026-11-26",
								audit: { actor_type: AuditActor.API },
							},
						),
					{ requireTransaction: true },
				),
			);
			expect(recorded.relief.amount).toBe(13_793);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690,
					debited: 13_793,
					balance: 6_897,
				},
			]);
			await assertClean();

			await creditBalance(
				accrualInternal,
				db.adapter,
				{
					customerId: stripPrefix(customer.id),
					type: "ADJUSTMENT",
					amount: 100_000,
					currency: Currency.KES,
					idempotencyKey: `grant-${randomUUID()}`,
					description: "Recovery funds",
				},
				{ apiVersion: "2026-11-26" },
			);
			await applyBalanceToInvoice(
				accrualInternal,
				db.adapter,
				{ invoiceId: inv.id, onPaymentInProgress: "throw" },
				{ apiVersion: "2026-11-26" },
			);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690 + 13_793,
					debited: 13_793,
					balance: 20_690,
				},
			]);
			await assertClean();
		});

		it("AC4: an invoice stamped cash keeps cash posting after a restart on accrual", async () => {
			const march = new Date("2026-03-10T10:00:00Z");
			const april = new Date("2026-04-10T10:00:00Z");

			const cashCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
					tax: { vatBasis: "cash" },
				}),
			);
			const customer = await seedCustomer(cashCtx.internalAdapter, "ac4");
			const cashInvoice = await createAndFinalizeKes1500(
				cashCtx.internalAdapter,
				customer.id,
				march,
			);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([]);

			const accrualCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
					tax: { vatBasis: "accrual" },
				}),
			);
			expect(accrualCtx.vatBasis).toBe("accrual");

			await capturePayment(
				accrualCtx.internalAdapter,
				cashInvoice,
				150_000,
				april,
				"accrual",
			);
			const stampedRow = await getAdapterOperations(db.adapter).findOne(
				"invoices",
				[{ field: "id", value: stripPrefix(cashInvoice.id) }],
			);
			expect(stampedRow?.vat_basis).toBe("cash");

			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
			]);

			const accrualInvoice = await createAndFinalizeKes1500(
				accrualCtx.internalAdapter,
				customer.id,
				april,
			);
			const accrualRow = await getAdapterOperations(db.adapter).findOne(
				"invoices",
				[{ field: "id", value: stripPrefix(accrualInvoice.id) }],
			);
			expect(accrualRow?.vat_basis).toBe("accrual");

			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
			]);

			const restartedCashCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
					tax: { vatBasis: "cash" },
				}),
			);
			expect(restartedCashCtx.vatBasis).toBe("cash");

			await capturePayment(
				restartedCashCtx.internalAdapter,
				accrualInvoice,
				150_000,
				new Date("2026-05-10T10:00:00Z"),
				"cash",
			);
			const accrualAfterRestart = await getAdapterOperations(
				db.adapter,
			).findOne("invoices", [
				{ field: "id", value: stripPrefix(accrualInvoice.id) },
			]);
			expect(accrualAfterRestart?.vat_basis).toBe("accrual");
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "accrual",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
			]);
			await assertClean();
		});

		it("books VAT_PAYABLE on a standalone taxed checkout capture under tax.vatBasis = 'accrual'", async () => {
			const march = new Date("2026-03-20T10:00:00Z");
			const accrualCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
					tax: { vatBasis: "accrual" },
				}),
			);
			const customer = await seedCustomer(
				accrualCtx.internalAdapter,
				"standalone-checkout",
			);
			const intent = await accrualCtx.internalAdapter.createPaymentIntent({
				amount: 150_000,
				currency: Currency.KES,
				phone_number: "+254701000099",
				customer_id: customer.id,
				provider: "daraja",
			});
			const session = await accrualCtx.internalAdapter.createCheckoutSession({
				mode: "PAYMENT",
				customer_id: customer.id,
				customer_email: customer.email,
				currency: Currency.KES,
				success_url: "https://shop.example.co.ke/thanks",
				cancel_url: "https://shop.example.co.ke/cancel",
				line_items: [],
			});
			const linked =
				await accrualCtx.internalAdapter.linkCheckoutSessionPaymentIntent(
					session.id,
					null,
					[],
					intent.id,
					{
						payment_intent_id: intent.id,
						net_amount: 129_310,
						tax_amount: 20_690,
					},
				);
			expect(linked).not.toBeNull();

			await runWithClock(clockAt(march), async () => {
				await runWithTransaction(
					db.adapter,
					async () => {
						const succeeded =
							await accrualCtx.internalAdapter.updatePaymentIntentStatusIfCurrent(
								intent.id,
								[PaymentIntentStatus.REQUIRES_CONFIRMATION],
								{
									status: PaymentIntentStatus.SUCCEEDED,
									provider_transaction_id: `MP_${randomUUID().slice(0, 8)}`,
									completed_at: march,
								},
							);
						await postPaymentCapture(
							db.adapter,
							accrualCtx.internalAdapter,
							accrualCtx,
							succeeded!,
							march,
						);
					},
					{ requireTransaction: true },
				);
			});

			const entries = await getAdapterOperations(db.adapter).findAll(
				"ledger_entries",
				[
					{ field: "source_type", value: "payment_intent" },
					{ field: "source_id", value: stripPrefix(intent.id) },
				],
			);
			expect(
				entries.map((entry) => ({
					account: entry.account,
					direction: entry.direction,
					amount: Number(entry.amount),
				})),
			).toEqual(
				expect.arrayContaining([
					{
						account: LedgerAccount.PROVIDER_CLEARING,
						direction: LedgerDirection.DEBIT,
						amount: 150_000,
					},
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.CREDIT,
						amount: 129_310,
					},
					{
						account: LedgerAccount.VAT_PAYABLE,
						direction: LedgerDirection.CREDIT,
						amount: 20_690,
					},
				]),
			);
			await assertClean();
		});

		it("AC5: an absent vatBasis option resolves to accrual on an empty DB and cash on a DB with a cash-stamped invoice", async () => {
			expect(await resolveVatBasis(db.adapter, {})).toBe("accrual");
			const emptyCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
				}),
			);
			expect(emptyCtx.vatBasis).toBe("accrual");

			const customer = await seedCustomer(emptyCtx.internalAdapter, "ac5");
			const first = await createAndFinalizeKes1500(
				emptyCtx.internalAdapter,
				customer.id,
				new Date("2026-03-01T10:00:00Z"),
			);
			expect(
				(
					await getAdapterOperations(db.adapter).findOne("invoices", [
						{ field: "id", value: stripPrefix(first.id) },
					])
				)?.vat_basis,
			).toBe("accrual");

			expect(await resolveVatBasis(db.adapter, {})).toBe("accrual");

			await createAndFinalizeKes1500(
				internalFor("cash"),
				customer.id,
				new Date("2026-03-02T10:00:00Z"),
			);
			expect(await resolveVatBasis(db.adapter, {})).toBe("cash");

			const existingCashCtx = await configuredContext(
				db.adapter,
				partialFake<SenlyOptions>({
					version: "2026-11-26",
					baseURL: "http://localhost:3000",
					redis: fakeRedis(),
				}),
			);
			expect(existingCashCtx.vatBasis).toBe("cash");

			const next = await createAndFinalizeKes1500(
				existingCashCtx.internalAdapter,
				customer.id,
				new Date("2026-03-03T10:00:00Z"),
			);
			expect(
				(
					await getAdapterOperations(db.adapter).findOne("invoices", [
						{ field: "id", value: stripPrefix(next.id) },
					])
				)?.vat_basis,
			).toBe("cash");
			await assertClean();
		});
	},
);
