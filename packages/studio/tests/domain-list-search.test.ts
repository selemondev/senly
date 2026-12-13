import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import {
	customerListQuerySchema,
	invoiceListQuerySchema,
	paymentIntentListQuerySchema,
	subscriptionListQuerySchema,
} from "../src/lanes/domain/contract";
import type {
	CustomerListQueryInput,
	InvoiceListQueryInput,
	PaymentIntentListQueryInput,
	SubscriptionListQueryInput,
} from "../src/lanes/domain/contract";
import {
	readCustomers,
	readFacetCounts,
	readInvoices,
	readPaymentIntents,
	readSubscriptions,
} from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

describe.skipIf(skip !== null)(
	"studio list search and filters (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: {
				invoices: {
					create: (context: {
						body: { customer_id: string; currency: string };
					}) => Promise<{ id: string }>;
				};
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let purity = "";
		let paula = "";
		let otto = "";
		const intents: Record<string, string> = {};
		const subs: Record<string, string> = {};
		const invoices: Record<string, string> = {};

		const customers = async (input: CustomerListQueryInput) =>
			(await readCustomers(ctx, customerListQuerySchema.parse(input))).data.map(
				(row) => row.id,
			);
		const paymentIntents = async (input: PaymentIntentListQueryInput) =>
			(
				await readPaymentIntents(ctx, paymentIntentListQuerySchema.parse(input))
			).data
				.map((row) => row.id)
				.sort();
		const subscriptions = async (input: SubscriptionListQueryInput) =>
			(
				await readSubscriptions(ctx, subscriptionListQuerySchema.parse(input))
			).data
				.map((row) => row.id)
				.sort();
		const invoiceIds = async (input: InvoiceListQueryInput) =>
			(await readInvoices(ctx, invoiceListQuerySchema.parse(input))).data
				.map((row) => row.id)
				.sort();

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET =
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
			client = new Redis({ host: cache.host, port: cache.port });
			// SAFETY: the test only reads $context, $api.invoices.create and $queues, which createSenly returns with these shapes.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-list-search-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis 6 client matches the adapter's structural client contract.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;

			const customer = async (email: string, first: string, last: string) =>
				(
					await kit.internalAdapter.createCustomer({
						email,
						first_name: first,
						last_name: last,
					})
				).id;
			purity = await customer("purity@example.com", "Purity", "Wanjiru");
			paula = await customer("paula@example.com", "Paula", "Otieno");
			otto = await customer("otto@example.com", "Otto", "Kamau");

			await kit.pool.query(
				`insert into customer_balances (customer_id, currency, balance)
				 values ($1, 'KES', 500)`,
				[rowId(purity)],
			);

			for (const [role, owner] of [
				["purity", purity],
				["paula", paula],
				["otto", otto],
			] as const) {
				const intent = await kit.pool.query<{ id: string }>(
					`insert into payment_intents
					 (id, customer_id, amount, currency, status, created_at, updated_at)
					 values (gen_random_uuid(), $1, 2500, 'KES', 'REQUIRES_CONFIRMATION', now(), now())
					 returning id`,
					[rowId(owner)],
				);
				intents[role] = `pi_${intent.rows[0]?.id ?? ""}`;

				const sub = await kit.pool.query<{ id: string }>(
					`insert into subscriptions
					 (currency, id, customer_id, status, cancel_at_period_end,
					  current_period_start, current_period_end, metadata, created_at, updated_at)
					 values ('KES', gen_random_uuid(), $1, 'ACTIVE', false,
					  now() - interval '2 days', now() + interval '28 days', '{}', now(), now())
					 returning id`,
					[rowId(owner)],
				);
				subs[role] = `sub_${sub.rows[0]?.id ?? ""}`;
			}

			await kit.pool.query(
				`insert into payment_attempts
				 (id, payment_intent_id, provider, network, account, flow, status,
				  payer_type, payer_identifier, amount, currency,
				  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
				  provider_reference, created_at, updated_at)
				 values (gen_random_uuid(), $1, 'DARAJA', 'mpesa', '174379', 'PUSH_PROMPT', 'PENDING',
				  'phone', '+254700000001', 2500, 'KES',
				  'KES', 'KES', 2, 'KES', 2500, 'QK7XY12345', now(), now())`,
				[rowId(intents.otto ?? "")],
			);

			for (const [role, status, dueSql] of [
				["late", "OPEN", "now() - interval '3 days'"],
				["current", "OPEN", "now() + interval '3 days'"],
				["undated", "OPEN", "null"],
				["paid", "PAID", "now() - interval '3 days'"],
			] as const) {
				const created = await senly.$api.invoices.create({
					body: { customer_id: purity, currency: "KES" },
				});
				await kit.pool.query(
					`update invoices set status = $2, due_date = ${dueSql} where id = $1`,
					[rowId(created.id), status],
				);
				invoices[role] = created.id;
			}
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("searches customers who hold a balance", async () => {
			expect(await customers({ search: "Purity", hasBalance: true })).toEqual([
				purity,
			]);
			expect(await customers({ search: "Paula", hasBalance: true })).toEqual(
				[],
			);
			expect(await customers({ search: "zzzzqq", hasBalance: true })).toEqual(
				[],
			);
		});

		it("searches payment intents by customer, id and provider reference", async () => {
			expect(await paymentIntents({ search: "paula@example" })).toEqual([
				intents.paula,
			]);
			expect(await paymentIntents({ search: "Purity Wanjiru" })).toEqual([
				intents.purity,
			]);
			expect(await paymentIntents({ search: intents.purity ?? "" })).toEqual([
				intents.purity,
			]);
			expect(await paymentIntents({ search: "qk7xy12345" })).toEqual([
				intents.otto,
			]);
			expect(
				await paymentIntents({ search: "Paula", status: ["FAILED"] }),
			).toEqual([]);
			expect(await paymentIntents({ search: "nobody-here" })).toEqual([]);
		});

		it("searches subscriptions by customer and id", async () => {
			expect(await subscriptions({ search: "otto" })).toEqual([subs.otto]);
			expect(await subscriptions({ search: subs.paula ?? "" })).toEqual([
				subs.paula,
			]);
			expect(
				await subscriptions({ search: "otto", status: ["CANCELED"] }),
			).toEqual([]);
		});

		it("splits open invoices into past due and current", async () => {
			expect(await invoiceIds({ status: ["OPEN"], due: "past" })).toEqual([
				invoices.late,
			]);
			expect(await invoiceIds({ status: ["OPEN"], due: "current" })).toEqual(
				[invoices.current, invoices.undated].sort(),
			);
			expect(
				await invoiceIds({ status: ["OPEN", "PAID"], due: "past" }),
			).toEqual([invoices.late, invoices.paid].sort());

			const { counts } = await readFacetCounts(ctx, {
				resource: "invoices",
				field: "status",
			});
			expect(counts).toMatchObject({ OPEN: 2, PAST_DUE: 1, PAID: 1 });
		});
	},
);
