import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { listPaymentReceipts } from "@/core/payments/credit-payment-receipt";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const CUSTOMER_INTENTS = 1_200;
const OTHER_INTENTS = 300;

describe.skipIf(skip !== null)(
	"listing payment receipts by customer (real PostgreSQL)",
	() => {
		setDefaultTimeout(180_000);
		let kit: TestDatabase;
		let customerId: string;
		let expectedIds: string[];
		let creditedIds: string[];

		const seedReceipts = async (owner: string, count: number) => {
			await kit.pool.query(
				`with intents as (
				   insert into payment_intents (currency, id, customer_id, amount, status, metadata, completed_at, updated_at)
				   select 'KES', gen_random_uuid(), $1, 100, 'SUCCEEDED',
				          case when n % 7 = 3 then '{"kind":"balance_funding"}'::jsonb end, now(), now()
				   from generate_series(1, $2) as n
				   returning id
				 )
				 insert into payment_receipts
				   (currency, id, provider, provider_transaction_id, payment_reference, amount, provider_transaction_time,
				    payer_phone_number, payment_intent_id, raw,
				    status, status_changes, network, asset_id, asset_amount, account, occurred_at)
				 select 'KES', gen_random_uuid(), 'DARAJA', 'TX' || gen_random_uuid(), 'REF', 100, '20260101000000',
				        '+254700000001', intents.id, '{}'::jsonb,
				        'SETTLED', '[]'::jsonb, 'mpesa', 'KES', 100, '600000', now()
				 from intents`,
				[stripPrefix(owner), count],
			);
		};

		const countQueries = async <T>(run: () => Promise<T>) => {
			const original = kit.pool.query.bind(kit.pool);
			let queries = 0;
			// SAFETY: the wrapper forwards every argument and the result of the overloaded pool.query unchanged.
			kit.pool.query = ((...args: Parameters<typeof original>) => {
				queries += 1;
				return original(...args);
			}) as typeof kit.pool.query;
			try {
				const result = await run();
				return { result, queries };
			} finally {
				kit.pool.query = original;
			}
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			const [customer, other] = await Promise.all(
				["wanjiru", "otieno"].map((name) =>
					kit.internalAdapter.createCustomer({
						email: `${name}-${Date.now()}@example.com`,
						first_name: name,
					}),
				),
			);
			if (!customer || !other) throw new Error("no customers");
			customerId = customer.id;
			await seedReceipts(customer.id, CUSTOMER_INTENTS);
			await seedReceipts(other.id, OTHER_INTENTS);
			const { rows } = await kit.pool.query<{
				id: string;
				kind: string | null;
			}>(
				`select r.id, i.metadata->>'kind' as kind
				 from payment_receipts r join payment_intents i on i.id = r.payment_intent_id
				 where i.customer_id = $1 order by r.id desc`,
				[stripPrefix(customer.id)],
			);
			expectedIds = rows.map((row) => addPrefix("payment_receipts", row.id));
			creditedIds = rows
				.filter((row) => row.kind === "balance_funding")
				.map((row) => addPrefix("payment_receipts", row.id));
		});

		afterAll(async () => {
			await kit?.teardown();
		});

		test("pages a customer's receipts newest id first in two queries a page, forward and back", async () => {
			const first = await countQueries(() =>
				listPaymentReceipts(kit.adapter, { customer: customerId, limit: 10 }),
			);
			const second = await countQueries(() =>
				listPaymentReceipts(kit.adapter, {
					customer: customerId,
					limit: 10,
					starting_after: first.result.data.at(-1)?.id,
				}),
			);
			const back = await listPaymentReceipts(kit.adapter, {
				customer: customerId,
				limit: 10,
				ending_before: second.result.data[0]?.id,
			});

			expect(first.result.data.map((receipt) => receipt.id)).toEqual(
				expectedIds.slice(0, 10),
			);
			expect(first.result.has_more).toBe(true);
			expect(second.result.data.map((receipt) => receipt.id)).toEqual(
				expectedIds.slice(10, 20),
			);
			expect(back.data.map((receipt) => receipt.id)).toEqual(
				expectedIds.slice(0, 10),
			);
			expect(back.has_more).toBe(false);
			expect(first.queries).toBe(2);
			expect(second.queries).toBe(3);
		});

		test("keeps the derived status filter and walks to the last page", async () => {
			const seen: string[] = [];
			let startingAfter: string | undefined;
			for (;;) {
				const page = await listPaymentReceipts(kit.adapter, {
					customer: customerId,
					status: "credited",
					limit: 100,
					starting_after: startingAfter,
				});
				expect(
					page.data.every((receipt) => receipt.status === "credited"),
				).toBe(true);
				seen.push(...page.data.map((receipt) => receipt.id));
				if (!page.has_more) break;
				startingAfter = page.data.at(-1)?.id;
			}

			expect(seen).toEqual(creditedIds);
		});
	},
);
