import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { WebHookStatus } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { reconcileWebhookDeliveries } from "@/core/queue/workers/worker.config";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import type { JsonValue } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import type { Receiver } from "./webhook-delivery-kit";
import {
	callbackContext,
	closeQueues,
	closeWorkers,
	deliveryRow,
	emitInvoicePaid,
	invoicePaidDeliveryCounts,
	invoicePaidEventCount,
	invoiceRow,
	ledgerPostings,
	routeWebhooksTo,
	seedEndpoint,
	seedPayableInvoice,
	settleCallback,
	startReceiver,
	startWorkers,
	waitFor,
} from "./webhook-delivery-kit";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const retention = resolveRetentionOptions(undefined);

describe.skipIf(skip !== null)(
	"webhook events survive transaction retries, retention purges and late notices (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let receiver: Receiver;
		let queues: InternalQueues;
		let workers: WorkerInstances;

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			database = await createTestDatabase(undefined, () => registry);
			redis = await createTestRedis();
			receiver = await startReceiver();
			const prefix = `test-webhook-integrity-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			workers = await startWorkers({
				database,
				connection: redis.connection,
				prefix,
				queues,
			});
		}, 120_000);

		afterAll(async () => {
			await closeWorkers(workers);
			await closeQueues(queues);
			await receiver?.close();
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			await queues.webhook.obliterate({ force: true });
			receiver.requests.length = 0;
			receiver.answer = () => ({ status: 200 });
			routeWebhooksTo(receiver);
		}, 60_000);

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const purge = (now: Date) =>
			runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{ now, retention, batchSize: 100, maxBatches: 5 },
			);

		it("a paid invoice whose transaction is retried after a forced deadlock makes one invoice.paid event and one delivery for each endpoint", async () => {
			const endpoints = [
				await seedEndpoint(database),
				await seedEndpoint(database),
			];
			const scenario = await seedPayableInvoice(database);
			// Trade-off: a real lock cycle cannot be steered to abort this transaction, so a trigger raises PostgreSQL's own deadlock error (SQLSTATE 40P01) once, at commit, after every row was written.
			await database.pool.query(`
				create sequence deadlock_checks;
				create sequence deadlock_raised;
				create function raise_one_deadlock() returns trigger as $$
				begin
					if nextval('deadlock_checks') = 1 then
						perform nextval('deadlock_raised');
						raise exception 'deadlock detected' using errcode = '40P01';
					end if;
					return null;
				end
				$$ language plpgsql;
				create constraint trigger raise_one_deadlock
					after insert on webhook_deliveries
					deferrable initially deferred
					for each row execute function raise_one_deadlock();
			`);

			let raised: { last_value: number; is_called: boolean } | undefined;
			try {
				await settleCallback(callbackContext(database, queues), scenario.job);
				const fired = await database.pool.query<{
					last_value: number;
					is_called: boolean;
				}>("select last_value, is_called from deadlock_raised");
				raised = fired.rows[0];
			} finally {
				await database.pool.query(`
					drop trigger raise_one_deadlock on webhook_deliveries;
					drop function raise_one_deadlock();
					drop sequence deadlock_checks;
					drop sequence deadlock_raised;
				`);
			}

			expect(raised).toEqual({ last_value: 1, is_called: true });
			expect(await invoiceRow(database, scenario.invoiceId)).toMatchObject({
				status: "PAID",
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await invoicePaidEventCount(database, scenario.invoiceId)).toBe(1);
			expect(
				await invoicePaidDeliveryCounts(database, scenario.invoiceId),
			).toEqual(
				Object.fromEntries(
					endpoints.map((endpoint) => [stripPrefix(endpoint.id), 1]),
				),
			);
		});

		it("a 31-day-old event with a delivery that is still retrying goes out with its full payload", async () => {
			await seedEndpoint(database);
			const { event, deliveries } = await emitInvoicePaid(database);
			const delivery = deliveries[0];
			if (!delivery) throw new Error("the event created no delivery");
			const thirtyOneDaysAgo = new Date(Date.now() - 31 * DAY_MS);
			await database.pool.query(
				"update events set created_at = $2 where id = $1",
				[stripPrefix(event.id), thirtyOneDaysAgo],
			);
			await database.pool.query(
				`update webhook_deliveries
				    set status = 'RETRYING', attempts = 3, created_at = $2,
				        next_retry_at = now() - interval '1 minute'
				  where id = $1`,
				[stripPrefix(delivery.id), thirtyOneDaysAgo],
			);

			const counts = await purge(new Date());
			const redactedEvent = await database.internalAdapter.findEventById(
				stripPrefix(event.id),
			);

			expect(counts.event_data).toBe(1);
			expect(redactedEvent?.data).toEqual({});
			await reconcileWebhookDeliveries(database.internalAdapter, queues);
			await waitFor(
				() => receiver.requests.length,
				(count) => count >= 1,
				{ timeoutMs: 30_000, label: "the retrying delivery to be sent" },
			);

			const [sent] = receiver.requests;
			expect(receiver.requests).toHaveLength(1);
			expect(JSON.parse(sent?.body ?? "{}")).toMatchObject({
				id: event.id,
				type: "invoice.paid",
				data: INVOICE_PAID_DATA,
			});
			await waitFor(
				() => deliveryRow(database, delivery.id),
				(row) => row.status === WebHookStatus.SUCCEEDED,
				{ timeoutMs: 15_000, label: "delivery SUCCEEDED" },
			);
		}, 90_000);

		it("the same paid notice arriving again 91 days later, after old records are purged, leaves the invoice paid once with one ledger entry", async () => {
			await seedEndpoint(database);
			const scenario = await seedPayableInvoice(database);
			const context = callbackContext(database, queues);
			const logCallback = async () =>
				(
					await database.internalAdapter.createProviderCallback({
						provider: "daraja",
						currency: "KES",
						route: "/providers/daraja/callback",
						kind: "stk",
						source_ip: "196.201.214.200",
						headers: {},
						token_present: true,
						body: { Body: { stkCallback: { ResultCode: 0 } } },
						body_bytes: 64,
						body_sha256: null,
						body_truncated: false,
						payment_intent_id: scenario.intentId,
					})
				).id;

			await settleCallback(context, {
				...scenario.job,
				provider_callback_id: await logCallback(),
			});
			const afterFirst = {
				invoice: await invoiceRow(database, scenario.invoiceId),
				paidEvents: await invoicePaidEventCount(database, scenario.invoiceId),
				ledger: await ledgerPostings(database, scenario.intentId),
			};

			const ninetyOneDaysAgo = new Date(Date.now() - 91 * DAY_MS);
			await database.pool.query(
				"update webhook_deliveries set status = 'SUCCEEDED', created_at = $1",
				[ninetyOneDaysAgo],
			);
			await database.pool.query(
				"update provider_callbacks set created_at = $1",
				[ninetyOneDaysAgo],
			);
			await database.pool.query("update events set created_at = $1", [
				ninetyOneDaysAgo,
			]);
			const counts = await purge(new Date());
			expect(counts.webhook_deliveries).toBeGreaterThanOrEqual(1);
			expect(counts.provider_callbacks).toBeGreaterThanOrEqual(1);

			await settleCallback(context, {
				...scenario.job,
				provider_callback_id: await logCallback(),
			});

			expect(afterFirst).toEqual({
				invoice: { status: "PAID", amount_paid: 150_000, amount_due: 0 },
				paidEvents: 1,
				ledger: { groups: 1, legs: 2, debits: 150_000, credits: 150_000 },
			});
			expect(await invoiceRow(database, scenario.invoiceId)).toEqual(
				afterFirst.invoice,
			);
			expect(await invoicePaidEventCount(database, scenario.invoiceId)).toBe(1);
			expect(await ledgerPostings(database, scenario.intentId)).toEqual(
				afterFirst.ledger,
			);
		}, 90_000);

		it("an invoice.paid event for an invoice with 500 lines sends the first 10 lines and a flag that more exist", async () => {
			await seedEndpoint(database);
			const scenario = await seedPayableInvoice(database, 150_000);
			await database.pool.query(
				`insert into invoice_line_items (invoice_id, currency, description, quantity, unit_amount, amount)
				 select $1, 'KES', 'Line ' || n, 1, 300, 300 from generate_series(1, 500) as n`,
				[scenario.invoiceId],
			);

			await settleCallback(callbackContext(database, queues), scenario.job);
			await reconcileWebhookDeliveries(database.internalAdapter, queues);
			await waitFor(
				() => receiver.requests.length,
				(count) => count >= 1,
				{ timeoutMs: 30_000, label: "the invoice.paid delivery to be sent" },
			);

			interface InvoicePaidWebhookBody {
				type: string;
				data: {
					invoice: {
						lines: { description: string }[];
						[key: string]: JsonValue;
					};
				};
			}
			// SAFETY: receiver.requests[0].body is the JSON invoice.paid webhook payload verified below.
			const body = JSON.parse(
				receiver.requests[0]?.body ?? "{}",
			) as InvoicePaidWebhookBody;
			const { invoice } = body.data;
			expect(body.type).toBe("invoice.paid");
			expect(invoice.lines.map((line) => line.description)).toEqual(
				Array.from({ length: 10 }, (_, index) => `Line ${index + 1}`),
			);
			const moreFlags = Object.entries(invoice).filter(
				([name, value]) => /more/.test(name) && value === true,
			);
			expect(moreFlags).toHaveLength(1);
		}, 90_000);
	},
);
