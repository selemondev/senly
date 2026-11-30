import { randomUUID } from "node:crypto";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	Currency,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	test,
	setDefaultTimeout,
} from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const unavailable = mysqlUnavailableReason() ?? redisUnavailableReason();

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

describe.skipIf(unavailable !== null)(
	"STK callbacks settle payment intents on MySQL",
	() => {
		setDefaultTimeout(120_000);
		let mysql: MySQLHarness;
		let redis: TestRedis;
		let queues: InternalQueues;
		let adapter: DBAdapter<SenlyOptions>;
		let internal: InternalAdapter;
		let context: PaymentContext;
		let phoneSeq = 0;

		beforeAll(async () => {
			[mysql, redis] = await Promise.all([
				createMySQLHarness(),
				createTestRedis(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			queues = createQueues({
				connection: redis.connection,
				prefix: `mysql-callbacks-${randomUUID().slice(0, 8)}`,
			});
			const runtime = await createMySqlRuntime(
				// SAFETY: mysql2's promise Pool is the driver createMySqlRuntime wraps.
				mysql.pool as unknown as MySqlPool,
				{ portableSchema: senlySchema },
			);
			// SAFETY: the adapter and the callback worker read only `version` from the options.
			const options = { version: DEFAULT_VERSION } as unknown as SenlyOptions;
			adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
			internal = createInternalAdapter(adapter);
			// SAFETY: settling a callback uses only these context members.
			context = {
				options,
				version: DEFAULT_VERSION,
				appName: "mysql-callbacks",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter,
				internalAdapter: internal,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: silent,
				paymentRegistry: createTestPaymentRegistry(),
			} as unknown as PaymentContext;
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await Promise.allSettled([mysql?.teardown(), redis?.teardown()]);
		}, 60_000);

		const requestedIntent = async (amount: number) => {
			phoneSeq += 1;
			const phone = `+2547${String(phoneSeq).padStart(8, "0")}`;
			const customer = await internal.createCustomer({
				email: `callback-${phoneSeq}-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: phone,
			});
			const intent = await internal.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await internal.confirmPaymentIntent(intent.id);
			return intent;
		};

		const callbackFor = (
			intent: { id: string; amount: number },
			resultCode: number,
			eventSuffix = "",
		): PaymentCallbackJobData => {
			const id = stripPrefix(intent.id);
			return {
				provider: "DARAJA",
				provider_account_id: "600000",
				payment_intent_id: id,
				provider_transaction_id: `ws_CO_${id}`,
				provider_event_id: `EVT_${id}_${resultCode}${eventSuffix}`,
				provider_event_payload_hash: `hash_${id}_${resultCode}${eventSuffix}`,
				result_code: resultCode,
				result_description:
					resultCode === 0
						? "The service request is processed successfully."
						: "Request cancelled by user",
				amount: intent.amount,
			};
		};

		const deliver = (data: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				data,
				context,
				internal,
				adapter,
				DEFAULT_VERSION,
			);

		const statusOf = async (intentId: string) =>
			(await internal.findPaymentIntentById(intentId))?.status;

		const ledgerLegsFor = async (intentId: string) =>
			(
				(await adapter.findMany({
					model: "ledger_entries",
					where: [{ field: "source_id", value: stripPrefix(intentId) }],
				})) as Array<{
					account: string;
					direction: string;
					amount: number;
				}>
			)
				.map((row) => `${row.account}:${row.direction}:${row.amount}`)
				.sort();

		const providerEventsFor = async (intentId: string) =>
			(await adapter.findMany({
				model: "provider_event_records",
				where: [{ field: "payment_intent_id", value: stripPrefix(intentId) }],
			})) as Array<{ event_id: string; status: string }>;

		const attemptsFor = async (intentId: string) =>
			(await internal.listPaymentAttemptsForIntent(intentId)).map(
				(attempt) => ({
					status: attempt.status,
					provider_reference: attempt.provider_reference,
				}),
			);

		test("25 duplicate success callbacks settle one intent with one balanced ledger group", async () => {
			const intent = await requestedIntent(12_500);
			const callback = callbackFor(intent, 0);

			const outcomes = await Promise.allSettled(
				Array.from({ length: 25 }, () => deliver(callback)),
			);

			expect(
				outcomes.filter((outcome) => outcome.status === "rejected"),
			).toEqual([]);
			expect(await statusOf(intent.id)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerLegsFor(intent.id)).toEqual(
				[
					`${LedgerAccount.PROVIDER_CLEARING}:${LedgerDirection.DEBIT}:12500`,
					`${LedgerAccount.REVENUE}:${LedgerDirection.CREDIT}:12500`,
				].sort(),
			);
			expect(await providerEventsFor(intent.id)).toHaveLength(1);
			expect(await checkLedgerConservation(adapter)).toEqual([]);
		});

		test("a customer-cancelled callback (1032) fails the attempt, reopens the intent, and a repeat changes nothing", async () => {
			const intent = await requestedIntent(4_000);
			const callback = callbackFor(intent, 1032);

			await deliver(callback);
			const afterFirst = await internal.findPaymentIntentById(intent.id);
			const attemptsAfterFirst = await attemptsFor(intent.id);
			await Promise.all(Array.from({ length: 10 }, () => deliver(callback)));
			const afterRepeats = await internal.findPaymentIntentById(intent.id);

			expect(afterFirst?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(attemptsAfterFirst).toEqual([
				{
					status: "FAILED",
					provider_reference: callback.provider_transaction_id,
				},
			]);
			expect(afterRepeats).toEqual(afterFirst);
			expect(await attemptsFor(intent.id)).toEqual(attemptsAfterFirst);
			expect(await ledgerLegsFor(intent.id)).toEqual([]);
		});

		test("a success callback arriving after the intent was canceled settles it and posts the ledger", async () => {
			const intent = await requestedIntent(7_000);
			const current = await internal.findPaymentIntentById(intent.id);
			const canceled = await internal.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[current?.status as PaymentIntentStatus],
				{ status: PaymentIntentStatus.CANCELED, canceled_at: new Date() },
			);
			expect(canceled?.status).toBe(PaymentIntentStatus.CANCELED);

			await deliver(callbackFor(intent, 0));

			expect(await statusOf(intent.id)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerLegsFor(intent.id)).toHaveLength(2);
			expect(await checkLedgerConservation(adapter)).toEqual([]);
		});

		test("a success callback arriving after a failure callback settles the intent once", async () => {
			const intent = await requestedIntent(2_500);
			const failure = callbackFor(intent, 1032);
			await deliver(failure);
			expect(await statusOf(intent.id)).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(await attemptsFor(intent.id)).toEqual([
				{
					status: "FAILED",
					provider_reference: failure.provider_transaction_id,
				},
			]);

			await Promise.all(
				Array.from({ length: 5 }, () => deliver(callbackFor(intent, 0))),
			);

			expect(await statusOf(intent.id)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerLegsFor(intent.id)).toHaveLength(2);
			expect(await checkLedgerConservation(adapter)).toEqual([]);
		});

		test("a failure callback arriving after success leaves the intent SUCCEEDED", async () => {
			const intent = await requestedIntent(9_000);
			await deliver(callbackFor(intent, 0));

			await deliver(callbackFor(intent, 1032));

			expect(await statusOf(intent.id)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerLegsFor(intent.id)).toHaveLength(2);
		});
	},
);
