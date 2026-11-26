import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import { readCustomerDetail, readPayouts } from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const HOUR = 3_600_000;
const at = (offsetMs: number): Date => new Date(BASE + offsetMs);

const TXN = [uuid("2000"), uuid("2001"), uuid("2002"), uuid("2003")];
const TXN_KIND = ["PAYMENT", "PAYMENT", "PAYMENT", "REFUND"] as const;
const TXN_STATUS = ["COMPLETED", "COMPLETED", "FAILED", "COMPLETED"] as const;
const TXN_AMOUNT = [2500, 1800, 3200, 1250];
const INVOICE = [uuid("7000"), uuid("7001"), uuid("7002")];
const SUBSCRIPTION = [uuid("7100"), uuid("7101"), uuid("7102")];
const CREDIT_NOTE = uuid("7200");
const PAYOUT = [uuid("7300"), uuid("7301")];
const EVENT = uuid("4003");
const INTENT = [uuid("1000"), uuid("1001"), uuid("1002"), uuid("1003")];

describe.skipIf(skip !== null)(
	"studio customer detail reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ownerId: string;
		let emptyId: string;

		beforeAll(async () => {
			kit = await createTestDatabase();
			ctx = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			};

			ownerId = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			emptyId = (
				await kit.internalAdapter.createCustomer({
					email: "none@example.com",
					first_name: "Grace",
				})
			).id;
			const owner = ownerId.slice("cus_".length);
			for (const [index, id] of INTENT.entries()) {
				await kit.pool.query(
					`insert into payment_intents
					 (id, customer_id, amount, currency, phone_number, payment_provider,
					  status, completed_at, created_at, updated_at)
					 values ($1, $2, $3, 'KES', '+254700000001', 'DARAJA', 'SUCCEEDED', $4, $4, $4)`,
					[id, owner, TXN_AMOUNT[index], at(index * HOUR)],
				);
			}

			for (const [index, id] of TXN.entries()) {
				await kit.pool.query(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, created_at, updated_at)
					 values ($1, $2, $3, $4, 'KES', $5, $6, 'DARAJA', $7, $8, $8)`,
					[
						id,
						owner,
						INTENT[index],
						TXN_AMOUNT[index],
						TXN_KIND[index],
						TXN_STATUS[index],
						`DAR-REF-000${index}`,
						at(index * HOUR),
					],
				);
			}

			for (const invoice of [
				{ id: INVOICE[0], status: "OPEN", total: 7500, due: 7500, paid: 0 },
				{ id: INVOICE[1], status: "OPEN", total: 4000, due: 1500, paid: 2500 },
				{ id: INVOICE[2], status: "PAID", total: 2500, due: 0, paid: 2500 },
			]) {
				await kit.pool.query(
					`insert into invoices
					 (currency, id, customer_id, status, total, amount_due, amount_paid, created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, $5, $6, $7, $7)`,
					[
						invoice.id,
						owner,
						invoice.status,
						invoice.total,
						invoice.due,
						invoice.paid,
						at(HOUR),
					],
				);
			}

			for (const [index, subscription] of [
				{ id: SUBSCRIPTION[0], status: "ACTIVE" },
				{ id: SUBSCRIPTION[1], status: "TRIALING" },
				{ id: SUBSCRIPTION[2], status: "CANCELED" },
			].entries()) {
				await kit.pool.query(
					`insert into subscriptions
					 (currency, id, customer_id, status, current_period_start, current_period_end, created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, $5, $4, $4)`,
					[
						subscription.id,
						owner,
						subscription.status,
						at(index * HOUR),
						at(index * HOUR + 30 * 24 * HOUR),
					],
				);
			}

			await kit.pool.query(
				`insert into credit_notes
				 (id, number, invoice_id, customer_id, status, outcome, amount, currency, created_at, updated_at)
				 values ($1, 'CN-DETAIL-1', $2, $3, 'ISSUED', 'REDUCE_AMOUNT_DUE', 500, 'KES', $4, $4)`,
				[CREDIT_NOTE, INVOICE[0], owner, at(2 * HOUR)],
			);

			for (const [index, id] of PAYOUT.entries()) {
				await kit.pool.query(
					`insert into payouts
					 (currency, id, customer_id, amount, status, recipient_identifier, provider, originator_conversation_id, created_at, updated_at)
					 values ('KES', $1, $2, $3, 'PENDING', '254700000001', 'DARAJA', $4, $5, $5)`,
					[
						id,
						owner,
						1000 * (index + 1),
						`orig-detail-${index}`,
						at(index * HOUR),
					],
				);
			}

			await kit.pool.query(
				`insert into events
				 (id, type, data, object_type, object_id, api_version, idempotency_key,
				  delivery_count, successful_deliveries, failed_deliveries, created_at)
				 values ($1, 'customer.updated', '{}'::jsonb, 'customer', $2, '2026-08-27',
				         'seed-customer-updated', 0, 0, 0, $3)`,
				[EVENT, owner, at(3 * HOUR)],
			);
		});

		afterAll(async () => {
			await kit?.teardown();
		});

		it("sums what the customer paid and still owes, and finds the last payment", async () => {
			const { summary } = await readCustomerDetail(ctx, ownerId);

			expect(summary.totalPaid).toEqual({
				amount: TXN_AMOUNT[0]! + TXN_AMOUNT[1]!,
				currency: "KES",
			});
			expect(summary.amountOwed).toEqual({
				amount: 7500 + 1500,
				currency: "KES",
			});
			expect(summary.activeSubscriptions).toBe(2);
			expect(summary.lastPayment).toEqual({
				transactionId: `txn_${TXN[1]}`,
				amount: TXN_AMOUNT[1],
				currency: "KES",
				at: at(HOUR).toISOString(),
			});
		});

		it("counts every related record so the lists can say how many exist", async () => {
			const { counts } = await readCustomerDetail(ctx, ownerId);

			expect(counts).toEqual({
				subscriptions: 3,
				invoices: 3,
				paymentIntents: INTENT.length,
				transactions: TXN.length,
				creditNotes: 1,
				payouts: PAYOUT.length,
				paymentMethods: 0,
				benefitGrants: 0,
				events: 1,
			});
		});

		it("lists the customer's credit notes and payouts newest first", async () => {
			const detail = await readCustomerDetail(ctx, ownerId);

			expect(detail.creditNotes.map((note) => note.id)).toEqual([
				`cn_${CREDIT_NOTE}`,
			]);
			expect(detail.creditNotes[0]).toMatchObject({
				number: "CN-DETAIL-1",
				customerId: ownerId,
				amount: 500,
			});
			expect(detail.payouts.map((payout) => payout.id)).toEqual([
				`po_${PAYOUT[1]}`,
				`po_${PAYOUT[0]}`,
			]);
			expect(detail.payouts[0]).toMatchObject({
				amount: 2000,
				customerId: ownerId,
			});
		});

		it("answers zero figures and empty lists for a customer with no records", async () => {
			const detail = await readCustomerDetail(ctx, emptyId);

			expect(detail.summary).toEqual({
				totalPaid: { amount: 0, currency: "KES" },
				amountOwed: { amount: 0, currency: "KES" },
				activeSubscriptions: 0,
				lastPayment: null,
			});
			expect(Object.values(detail.counts).every((count) => count === 0)).toBe(
				true,
			);
			expect(detail.creditNotes).toEqual([]);
			expect(detail.payouts).toEqual([]);
		});

		it("limits each related list to five rows while counting them all", async () => {
			const owner = ownerId.slice("cus_".length);
			for (let index = 0; index < 6; index += 1) {
				await kit.pool.query(
					`insert into payouts
					 (currency, id, customer_id, amount, status, recipient_identifier, provider, originator_conversation_id, created_at, updated_at)
					 values ('KES', $1, $2, 500, 'PENDING', '254700000001', 'DARAJA', $3, $4, $4)`,
					[uuid(`74${index}`), owner, `orig-extra-${index}`, at(10 * HOUR)],
				);
			}
			const detail = await readCustomerDetail(ctx, ownerId);

			expect(detail.payouts).toHaveLength(5);
			expect(detail.counts.payouts).toBe(PAYOUT.length + 6);
		});

		it("filters the payout list to one customer", async () => {
			const mine = await readPayouts(ctx, { limit: 50, customer: ownerId });
			const none = await readPayouts(ctx, { limit: 50, customer: emptyId });

			expect(mine.data.every((payout) => payout.customerId === ownerId)).toBe(
				true,
			);
			expect(mine.data.length).toBeGreaterThan(0);
			expect(none.data).toEqual([]);
		});
	},
);
