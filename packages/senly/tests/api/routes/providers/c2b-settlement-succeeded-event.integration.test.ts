import { setDefaultTimeout } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, EventsEnum } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { settleC2BConfirmationBody } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { queuePluginLifecycleHookForEvent } from "@/core/plugins/lifecycle";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { confirmedBy } from "@/test-support/settle-check";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"payment_intent.succeeded for paybill payments (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			stubDarajaCollectEnv();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						// SAFETY: ioredis Redis implements the IORedisClient command subset used by ioRedisAdapter.
						client: raw as never,
						keyPrefix: `c2b-succeeded-${Date.now()}:`,
					}),
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "c2b-test-instance-secret-0123456789",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_succeeded",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await raw.flushdb();
		});

		const seedOpenInvoice = async (total: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-succeeded-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254700000001",
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const number = "SUC-000001";
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       number = $3, finalized_at = now(), updated_at = now()
				 where id = $2`,
				[total, stripPrefix(invoice.id), number],
			);
			return { number, customerId: stripPrefix(customer.id) };
		};

		const paybill = (transId: string, billRef: string): C2BCallbackBody => ({
			TransactionType: "Pay Bill",
			TransID: transId,
			TransTime: "20261105120000",
			TransAmount: "100",
			BusinessShortCode: "600000",
			BillRefNumber: billRef,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254700000001",
			FirstName: "Wanjiru",
			MiddleName: "",
			LastName: "",
		});

		const succeededIntentEvents = async () => {
			const { rows: intents } = await kit.pool.query<{ id: string }>(
				"select id::text as id from payment_intents where status = 'SUCCEEDED'",
			);
			expect(intents).toHaveLength(1);
			const { rows } = await kit.pool.query<{ id: string; type: string }>(
				"select id::text as id, type from events where object_type = 'payment_intent' order by created_at",
			);
			const events = await Promise.all(
				rows.map((row) => kit.internalAdapter.findEventById(row.id)),
			);
			return events.filter(
				(event) =>
					event !== null &&
					stripPrefix(String(event.object_id)) === intents[0]!.id,
			);
		};

		const creditToBalance = async () => {
			const invoice = await seedOpenInvoice(10_000);
			const settle = paybill("QKBAL00001", "NO-SUCH-REF");
			// SAFETY: settleC2BConfirmationBody reads only context and body from the route context.
			const outcome = await settleC2BConfirmationBody(
				{ context, body: settle } as never,
				settle,
				confirmedBy("transaction_status"),
			);
			expect(outcome).toBe("unmatched");
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id::text as id from payment_receipts where provider_transaction_id = 'QKBAL00001'",
			);
			await creditPaymentReceipt(
				kit.internalAdapter,
				kit.adapter,
				{ receiptId: rows[0]!.id, customerId: invoice.customerId },
				{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
			);
		};

		const succeededIntentAttempts = async () => {
			const { rows } = await kit.pool.query<{
				flow: string;
				status: string;
				provider_reference: string | null;
			}>(
				`select flow, status, provider_reference from payment_attempts
				  where payment_intent_id in (select id from payment_intents where status = 'SUCCEEDED')`,
			);
			return rows;
		};

		test("a paybill payment that settles an invoice records one settled unsolicited attempt named by its receipt", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKATTEMPT1", invoice.number);

			// SAFETY: settleC2BConfirmationBody reads only context and body from the route context.
			await settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
			);

			expect(await succeededIntentAttempts()).toEqual([
				{
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					provider_reference: "QKATTEMPT1",
				},
			]);
		});

		test("a paybill payment credited to the customer balance records one settled unsolicited attempt named by its receipt", async () => {
			await creditToBalance();

			expect(await succeededIntentAttempts()).toEqual([
				{
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					provider_reference: "QKBAL00001",
				},
			]);
		});

		test("a paybill payment that settles an invoice writes a payment_intent.succeeded event for its payment intent", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKSUCC0001", invoice.number);

			// SAFETY: settleC2BConfirmationBody reads only context and body from the route context.
			await settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
			);

			const events = await succeededIntentEvents();
			expect(events.map((event) => event?.type)).toContain(
				EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			);
		});

		test("a paybill payment credited to the customer balance writes a payment_intent.succeeded event for its payment intent", async () => {
			await creditToBalance();

			const events = await succeededIntentEvents();
			expect(events.map((event) => event?.type)).toContain(
				EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			);
		});

		test("a paybill payment credited to the customer balance runs the onPaymentSucceeded plugin hook", async () => {
			await creditToBalance();
			const onPaymentSucceeded = vi.fn();
			const plugins: ResolvedSenlyPlugin[] = [
				partialFake<ResolvedSenlyPlugin>({
					id: "probe",
					namespace: "probe",
					plugin: { hooks: { onPaymentSucceeded } },
					pluginContext: {},
				}),
			];

			for (const event of await succeededIntentEvents()) {
				if (event) {
					await queuePluginLifecycleHookForEvent(
						plugins,
						kit.internalAdapter,
						event,
					);
				}
			}
			await delay(100);

			expect(onPaymentSucceeded).toHaveBeenCalledTimes(1);
		});
	},
);
