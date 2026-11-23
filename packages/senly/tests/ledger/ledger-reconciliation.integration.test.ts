import { randomUUID } from "node:crypto";

import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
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
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";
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
			kit = await createTestDatabase();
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
				(balanceViolation?.evidence as { entryGroupId?: string } | undefined)
					?.entryGroupId,
				"the violation must name the tampered group",
			).toBe(badGroup);

			expect(
				violations.every(
					(v) =>
						(v.evidence as { entryGroupId?: string }).entryGroupId === badGroup,
				),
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
				provider: PaymentProviders.DARAJA,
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
				provider: PaymentProviders.DARAJA,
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

		test("reports nothing when a refund settles between the refund and ledger reads", async () => {
			const payment = await succeededPayment(1_000);
			await postCapture(payment.intentId, 1_000);
			const settle = await pendingRefund(payment, 1_000);
			let settled = false;
			const racing: DBAdapter = {
				...kit.adapter,
				sumBy: async (query) => {
					const sums = await kit.adapter.sumBy(query);
					if (query.model === "refunds" && !settled) {
						settled = true;
						await settle();
					}
					return sums;
				},
			};

			const violations = await checkLedgerConservation(racing);

			expect(settled).toBe(true);
			expect(violations).toEqual([]);
		});

		test("warns instead of skipping the refund and capture checks when every re-read moves", async () => {
			const payment = await succeededPayment(10_000);
			await postCapture(payment.intentId, 10_000);
			const racing: DBAdapter = {
				...kit.adapter,
				sumBy: async (query) => {
					const sums = await kit.adapter.sumBy(query);
					if (query.model === "refunds" && query.groupBy === "currency") {
						await (
							await pendingRefund(payment, 100)
						)();
					}
					return sums;
				},
				count: async (query) => {
					const total = await kit.adapter.count(query);
					if (query.model === "payment_intents") {
						const captured = await succeededPayment(500);
						await postCapture(captured.intentId, 500);
					}
					return total;
				},
			};

			const violations = await checkLedgerConservation(racing);

			expect(violations).toEqual([
				{
					invariant: "RECONCILIATION_UNSTABLE",
					severity: "WARNING",
					detail: "totals changed on every re-read; the check did not run",
					evidence: { check: "I9_REFUNDS_POSTED", attempts: 3 },
				},
				{
					invariant: "RECONCILIATION_UNSTABLE",
					severity: "WARNING",
					detail: "totals changed on every re-read; the check did not run",
					evidence: { check: "I11_CAPTURES_POSTED", attempts: 3 },
				},
			]);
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
						refunded: 2_000,
						captured: 1_000,
					},
				}),
			]);
		});

		const allowUsd = () =>
			kit.pool.query("alter type currency_type add value if not exists 'USD'");

		test("compares refunds with refund postings per currency", async () => {
			await allowUsd();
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
			await allowUsd();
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
