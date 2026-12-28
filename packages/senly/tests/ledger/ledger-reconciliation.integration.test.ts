import { randomUUID } from "node:crypto";

import {
	Currency,
	InvoiceStatus,
	LedgerAccount,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import type { DBAdapter } from "@/core/types/db/adapter";
import { credit, debit, writer } from "@/test-support/ledger-fixture";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"ledger conservation reconciliation (real Postgres)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			kit = await createTestDatabase(undefined, () => registry);
		}, 120_000);
		afterAll(async () => {
			await kit?.teardown();
		});
		beforeEach(async () => {
			await kit.reset();
		});

		test("reports no violations on an empty ledger", async () => {
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("reads back exactly what the writer posted, balanced", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1500,
					sourceId: "pi_a",
				}),
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 2500,
					sourceId: "pi_b",
				}),
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ ...KES_MPESA, amount: 999, sourceId: "pi_c" }),
			);

			const { rows: legs } = await kit.pool.query<{ amount: string }>(
				"select amount from ledger_entries",
			);
			expect(legs.length, "three balanced groups => six legs").toBe(6);
			expect(
				legs.every(
					(leg) =>
						Number.isInteger(Number(leg.amount)) && Number(leg.amount) > 0,
				),
			).toBe(true);

			const violations = await checkLedgerConservation(kit.adapter);
			expect(violations, "a writer-built ledger must reconcile clean").toEqual(
				[],
			);
		});

		test("CATCHES an unbalanced group injected past the writer's guard", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1500,
					sourceId: "pi_ok",
				}),
			);

			const badGroup = "00000000-0000-4000-8000-000000000001";
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
       values
         (gen_random_uuid(), $1, 'REVENUE',        'DEBIT',  1000, 'KES', 'manual', 'tamper', null),
         (gen_random_uuid(), $1, 'PROVIDER_CLEARING', 'CREDIT',  500, 'KES', 'manual', 'tamper', 'DARAJA')`,
				[badGroup],
			);

			const violations = await checkLedgerConservation(kit.adapter);
			const balanceViolation = violations.find(
				(v) =>
					v.invariant === "I1_CONSERVATION" && v.detail.includes("balance"),
			);
			expect(
				balanceViolation,
				"the aggregate check must flag the injected imbalance",
			).toBeDefined();
			expect(
				balanceViolation?.evidence.entryGroupId,
				"the violation must name the tampered group",
			).toBe(badGroup);

			expect(
				violations.every((v) => v.evidence.entryGroupId === badGroup),
				"only the tampered group is flagged",
			).toBe(true);
		});

		test("CATCHES a lone (single-leg) group injected past the writer", async () => {
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
       values (gen_random_uuid(), '00000000-0000-4000-8000-000000000002', 'REVENUE', 'DEBIT', 700, 'KES', 'manual', 'lone', null)`,
			);
			const violations = await checkLedgerConservation(kit.adapter);
			expect(
				violations.some((v) => v.detail.includes("fewer than two legs")),
				"a single-leg group is an orphaned leg — must be flagged",
			).toBe(true);
			expect(
				violations.some((v) => v.detail.includes("balance")),
				"a lone debit also fails the balance check",
			).toBe(true);
		});

		test("refuses a second posting for one refund", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1000,
					sourceId: "pi_once",
				}),
			);
			await postLedgerGroup(
				kit.adapter,
				refundSettledPosting({
					...KES_DARAJA,
					amount: 1000,
					sourceId: "re_once",
				}),
			);

			const second = postLedgerGroup(
				kit.adapter,
				refundSettledPosting({
					...KES_DARAJA,
					amount: 1000,
					sourceId: "re_once",
				}),
			);

			await expect(second).rejects.toMatchObject({
				cause: expect.objectContaining({ code: "23505" }),
			});
			const { rows } = await kit.pool.query(
				"select distinct entry_group_id from ledger_entries where source_type = 'refund' and source_id = 're_once'",
			);
			expect(rows.length).toBe(1);
		});

		test("reports a refund posting with no succeeded refund and clearing below zero", async () => {
			await postLedgerGroup(
				kit.adapter,
				refundSettledPosting({
					...KES_DARAJA,
					amount: 1000,
					sourceId: "re_orphan",
				}),
			);

			const invariants = (await checkLedgerConservation(kit.adapter)).map(
				(violation) => violation.invariant,
			);

			expect(invariants).toEqual(
				expect.arrayContaining([
					"I8_CLEARING_NON_NEGATIVE",
					"I9_REFUNDS_POSTED",
				]),
			);
		});

		test("reports a refund posted against a captured payment but never succeeded", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1000,
					sourceId: "pi_paid",
				}),
			);
			await postLedgerGroup(
				kit.adapter,
				refundSettledPosting({
					...KES_DARAJA,
					amount: 1000,
					sourceId: "re_unbacked",
				}),
			);

			const violations = await checkLedgerConservation(kit.adapter);

			expect(violations.map((violation) => violation.invariant)).toEqual([
				"I9_REFUNDS_POSTED",
			]);
			expect(violations[0]!.evidence).toEqual({
				currency: "KES",
				refundedOperational: 0,
				refundedPosted: 1000,
			});
		});

		let seededCustomers = 0;
		const succeededPayment = async (amount: number) => {
			seededCustomers += 1;
			const phone = `+2547002${String(seededCustomers).padStart(5, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `ledger-${randomUUID()}@example.com`,
				first_name: "Njeri",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: "daraja",
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
					completed_at: new Date(),
				},
			);
			return { customerId: customer.id, intentId: intent.id };
		};

		const postCapture = (intentId: string, amount: number) =>
			postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount,
					sourceId: stripPrefix(intentId),
				}),
			);

		const pendingRefund = async (
			payment: { customerId: string; intentId: string },
			amount: number,
		) => {
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: payment.intentId,
				customer_id: payment.customerId,
				amount,
				currency: Currency.KES,
				provider: "daraja",
			});
			return async () => {
				await kit.pool.query(
					`update refunds set status = $2, succeeded_at = now() where id = $1`,
					[stripPrefix(refund.id), RefundStatus.SUCCEEDED],
				);
				await postLedgerGroup(
					kit.adapter,
					refundSettledPosting({
						...KES_DARAJA,
						amount,
						sourceId: stripPrefix(refund.id),
					}),
				);
			};
		};

		test("fails the run instead of reporting clean when a check's query fails", async () => {
			const broken: DBAdapter = {
				...kit.adapter,
				selectRows: async () => {
					throw new Error("relation does not exist");
				},
			};

			await expect(checkLedgerConservation(broken)).rejects.toThrow(
				"relation does not exist",
			);
		});

		const findingsOf = async (invariant: string) =>
			(await checkLedgerConservation(kit.adapter))
				.filter((violation) => violation.invariant === invariant)
				.map((violation) => violation.evidence);

		test("checks refunds against their capture per currency, one finding per payment and currency", async () => {
			const w = writer(kit.adapter);
			const customerId = await w.customer();
			const withinInKes = await w.payment(customerId);
			await w.refund(customerId, withinInKes, { amount: 600 });
			await w.refund(customerId, withinInKes, { amount: 200, currency: "USD" });
			const overInBoth = await w.payment(customerId);
			await w.refund(customerId, overInBoth, { amount: 1_500 });
			await w.refund(customerId, overInBoth, { amount: 200, currency: "USD" });

			const findings = await findingsOf("I12_REFUNDS_WITHIN_CAPTURE");

			expect(findings).toHaveLength(3);
			expect(findings).toEqual(
				expect.arrayContaining([
					{
						paymentIntentId: withinInKes,
						currency: "USD",
						refunded: 200,
						captured: 0,
					},
				]),
			);
			expect(
				findings.filter((evidence) => evidence.paymentIntentId === overInBoth),
			).toEqual([
				{
					paymentIntentId: overInBoth,
					currency: "KES",
					refunded: 1_500,
					captured: 1_000,
				},
				{
					paymentIntentId: overInBoth,
					currency: "USD",
					refunded: 200,
					captured: 0,
				},
			]);
		});

		test("counts a held x402 refund's liability postings only in the refund's currency", async () => {
			const w = writer(kit.adapter);
			const customerId = await w.customer();
			const held = await w.payment(customerId);
			await w.post([
				debit(
					LedgerAccount.PROVIDER_CLEARING,
					1_000,
					"KES",
					"payment_intent",
					held,
				),
				credit(LedgerAccount.REVENUE, 1_000, "KES", "payment_intent", held),
			]);
			await w.heldX402(customerId, held);
			const refundId = await w.refund(customerId, held);
			await w.post([
				debit(
					LedgerAccount.CREDITS_LIABILITY,
					1_000,
					"KES",
					"refund",
					refundId,
				),
				credit(
					LedgerAccount.PROVIDER_CLEARING,
					1_000,
					"KES",
					"refund",
					refundId,
				),
			]);
			await w.post([
				debit(LedgerAccount.CREDITS_LIABILITY, 500, "USD", "refund", refundId),
			]);

			expect(await findingsOf("I9_REFUNDS_POSTED")).toEqual([]);
		});

		test("matches bad-debt relief to an invoice only in the invoice's currency", async () => {
			const w = writer(kit.adapter);
			const customerId = await w.customer();
			const invoiceId = await w.invoice(customerId, {
				vat_basis: "accrual",
				status: InvoiceStatus.UNCOLLECTIBLE,
				tax: 100,
			});
			await w.post([
				credit(
					LedgerAccount.VAT_PAYABLE,
					100,
					"KES",
					"invoice_tax_point",
					invoiceId,
				),
			]);
			await w.post([
				debit(
					LedgerAccount.VAT_PAYABLE,
					100,
					"KES",
					"vat_bad_debt_relief",
					invoiceId,
				),
			]);
			for (const [currency, amount] of [
				["KES", 100],
				["USD", 50],
			] as const) {
				await w.insert("vat_bad_debt_reliefs", {
					invoice_id: invoiceId,
					currency,
					amount,
					actor: "finance@example.com",
					note: "written off",
					idempotency_key: randomUUID(),
					recorded_at: new Date(),
				});
			}

			expect(await findingsOf("I24_VAT_CONSERVATION_ACCRUAL")).toEqual([]);
		});

		test("settles an invoice's receivable only with postings in the invoice's currency", async () => {
			const w = writer(kit.adapter);
			const customerId = await w.customer();
			const invoiceId = await w.invoice(customerId, {
				total: 1_000,
				amount_due: 1_000,
			});
			await w.post([
				debit(
					LedgerAccount.CUSTOMER_RECEIVABLE,
					1_000,
					"KES",
					"invoice",
					invoiceId,
				),
			]);
			const paymentId = await w.payment(customerId, {
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				invoice_id: invoiceId,
			});
			await w.post([
				credit(
					LedgerAccount.CUSTOMER_RECEIVABLE,
					1_000,
					"USD",
					"payment_intent",
					paymentId,
				),
			]);

			expect(await findingsOf("I17_INVOICE_RECEIVABLE_MATCHES")).toEqual([]);
		});

		test("reports a succeeded payment with no capture posting", async () => {
			const posted = await succeededPayment(1_000);
			await postCapture(posted.intentId, 1_000);
			await succeededPayment(2_500);

			const violations = await checkLedgerConservation(kit.adapter);

			expect(violations).toEqual([
				expect.objectContaining({
					invariant: "I11_CAPTURES_POSTED",
					evidence: { succeededPayments: 2, capturePostings: 1 },
				}),
			]);
		});

		test("reports a payment refunded beyond its capture while the clearing balance stays positive", async () => {
			const overdrawn = await succeededPayment(1_000);
			await postCapture(overdrawn.intentId, 1_000);
			const other = await succeededPayment(5_000);
			await postCapture(other.intentId, 5_000);
			await (
				await pendingRefund(overdrawn, 1_000)
			)();
			await (
				await pendingRefund(overdrawn, 1_000)
			)();

			const violations = await checkLedgerConservation(kit.adapter);

			expect(violations).toEqual([
				expect.objectContaining({
					invariant: "I12_REFUNDS_WITHIN_CAPTURE",
					evidence: {
						paymentIntentId: stripPrefix(overdrawn.intentId),
						currency: "KES",
						refunded: 2_000,
						captured: 1_000,
					},
				}),
			]);
		});

		test("compares refunds with refund postings per currency", async () => {
			const payment = await succeededPayment(1_000);
			await postCapture(payment.intentId, 1_000);
			await pendingRefund(payment, 1_000);
			await kit.pool.query(
				"update refunds set status = $1, succeeded_at = now()",
				[RefundStatus.SUCCEEDED],
			);
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
       values
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000010', 'REVENUE',        'DEBIT',  1000, 'USD', 'refund', 're_usd', null),
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000010', 'PROVIDER_CLEARING', 'CREDIT', 1000, 'USD', 'refund', 're_usd', 'DARAJA')`,
			);

			const refundViolations = (
				await checkLedgerConservation(kit.adapter)
			).filter((violation) => violation.invariant === "I9_REFUNDS_POSTED");

			expect(refundViolations.map((violation) => violation.evidence)).toEqual([
				{ currency: "KES", refundedOperational: 1_000, refundedPosted: 0 },
				{ currency: "USD", refundedOperational: 0, refundedPosted: 1_000 },
			]);
		});

		test("reports a negative VAT balance in one currency that another currency's VAT would hide", async () => {
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
       values
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000011', 'PROVIDER_CLEARING', 'DEBIT',  1000, 'USD', 'manual', 'vat_usd', 'DARAJA'),
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000011', 'VAT_PAYABLE',    'CREDIT', 1000, 'USD', 'manual', 'vat_usd', null),
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000012', 'VAT_PAYABLE',    'DEBIT',   500, 'KES', 'vat_remittance', 'vat_kes', null),
         (gen_random_uuid(), '00000000-0000-4000-8000-000000000012', 'PROVIDER_CLEARING', 'CREDIT',  500, 'KES', 'vat_remittance', 'vat_kes', 'DARAJA')`,
			);

			const taxViolations = (await checkLedgerConservation(kit.adapter)).filter(
				(violation) => violation.invariant === "I10_TAX_LIABILITY",
			);

			expect(taxViolations.map((violation) => violation.evidence)).toEqual([
				{ currency: "KES", credited: 0, debited: 500, balance: -500 },
			]);
		});
	},
);
