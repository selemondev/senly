import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"immediate cancel with a pending downgrade credit and an unbilled period draft (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		test("a downgrade credit for a period whose fee was never billed gives the customer no balance credit", async () => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${Date.now()}`,
					type: Product.SERVICE,
					tax: 16,
				}),
			);
			const createMonthlyPrice = (unitAmount: number) =>
				kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: unitAmount,
						currency: Currency.KES,
						type: Price.RECURRING,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
			const [basic, pro] = await Promise.all([
				createMonthlyPrice(10_000),
				createMonthlyPrice(20_000),
			]);
			const customer = await kit.internalAdapter.createCustomer({
				email: `unbilled-draft-${Date.now()}@example.com`,
				first_name: "Njeri",
				phone_number: "+254700000123",
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: pro.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					subscriptionId,
					new Date(Date.now() - 15 * DAY_MS),
					new Date(Date.now() + 15 * DAY_MS),
				],
			);
			await kit.internalAdapter.updateSubscription(subscriptionId, {
				items: [{ price_id: basic.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			await runWithTransaction(kit.adapter, () =>
				kit.internalAdapter.cancelSubscription(subscriptionId, {
					cancel_at_period_end: false,
					prorate: false,
				}),
			);

			const { rows: invoices } = await kit.pool.query<{
				status: string;
				auto_advance: boolean;
				amount_due: string;
			}>(
				"select status, auto_advance, amount_due from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const {
				rows: [balance],
			} = await kit.pool.query<{ balance: string }>(
				"select coalesce((select balance from customer_balances where customer_id = $1 and currency = 'KES'), 0)::text as balance",
				[stripPrefix(customer.id)],
			);
			const { rows: transactions } = await kit.pool.query<{
				type: string;
				amount: number;
			}>(
				"select type, amount from customer_balance_transactions where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			const {
				rows: [canceled],
			} = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[subscriptionId],
			);

			expect(canceled?.status).toBe(SubscriptionStatus.CANCELED);
			expect(
				{ balance: Number(balance?.balance), transactions },
				`invoices after cancel: ${JSON.stringify(invoices)}`,
			).toEqual({ balance: 0, transactions: [] });
		});
	},
);
