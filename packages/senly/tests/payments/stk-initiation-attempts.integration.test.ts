import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { Worker } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import {
	initiationAttempt,
	stkAttemptState,
} from "@/core/payments/initiation-attempt";
import { SendStateUnreadableError } from "@/core/payments/send-state";
import {
	CALLBACK_TOKEN_TTL_SECONDS,
	signCallbackToken,
} from "@/core/providers/daraja/callback-token";
import { processStkCallback } from "@/core/providers/daraja/process";
import { installDarajaSettings } from "@/core/providers/daraja/settings";
import { readProviderEnvironment } from "@/core/providers/load";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentInitiation,
	resolveUnconfirmedPaymentInitiations,
} from "@/core/queue/workers/worker";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	TEST_DARAJA_SETTINGS,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const paymentRegistry = createDarajaRegistry();

const skip = integrationUnavailableReason();

const CORRUPT_SEND_STATE = [
	["initiation_attempt", 7],
	["initiation_attempt", ""],
	["initiation_sent_attempt", 7],
	["initiation_sent_attempt", { attempt: "a1" }],
	["prompt_attempt", true],
	["prompt_sent_at", 1_700_000_000],
	["prompt_sent_at", null],
] as const;

describe("reading the STK send state", () => {
	test.each(CORRUPT_SEND_STATE)(
		"a %s of %j throws instead of reading as not sent",
		(field, value) => {
			expect(() =>
				stkAttemptState(
					{
						provider_metadata: { initiation_attempt: "a1", [field]: value },
						provider_transaction_id: "ws_CO_1",
					},
					"a1",
				),
			).toThrow(SendStateUnreadableError);
		},
	);

	test.each([
		["no metadata", null],
		["empty metadata", {}],
		["metadata without send-state fields", { provider_receipt_number: "TJK1" }],
	])("%s reads as not sent", (_, provider_metadata) => {
		expect(
			stkAttemptState(
				{ provider_metadata, provider_transaction_id: null },
				undefined,
			),
		).toBe("not_sent");
	});

	test.each([
		["a string", "sent"],
		["an array", ["sent"]],
		["a number", 1],
	])("metadata that is %s throws", (_, provider_metadata) => {
		expect(() =>
			stkAttemptState(
				{
					provider_metadata: provider_metadata as never,
					provider_transaction_id: null,
				},
				undefined,
			),
		).toThrow(SendStateUnreadableError);
	});
});

describe.skipIf(skip !== null)(
	"STK initiation attempts (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-pay-attempts-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		const seedIntent = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `attempts-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			return kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254711111111",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
		};

		const confirmAndInitiate = async (intentId: string) => {
			const confirmed =
				await kit.internalAdapter.confirmPaymentIntent(intentId);
			expect(confirmed?.status).toBe(PaymentIntentStatus.PROCESSING);
			await initiateProviderPayment(paymentRegistry, queues, confirmed!);
			return confirmed!;
		};

		const pendingInitiations = async () =>
			(
				await queues.payment.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"active",
				])
			).filter((job) => job?.data.type === "payment_initiation");

		test("re-confirming after the first initiation job finished queues a new STK push", async () => {
			const intent = await seedIntent();
			const processed: string[] = [];
			const worker = new Worker(
				queues.payment.name,
				async (job) => {
					const initiated = await kit.internalAdapter.findPaymentIntentById(
						job.data.data.payment_intent_id,
					);
					processed.push(initiated!.phone_number);
				},
				{ connection: redis.connection },
			);
			try {
				await confirmAndInitiate(intent.id);
				await vi.waitFor(() => expect(processed).toHaveLength(1), {
					timeout: 10_000,
				});

				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.PROCESSING],
					{
						status: PaymentIntentStatus.FAILED,
						provider_transaction_id: "ws_CO_first",
						provider_metadata: { checkout_request_id: "ws_CO_first" },
					},
				);
				await kit.internalAdapter.updatePaymentIntent(intent.id, {
					phone_number: "+254722222222",
				});
				await confirmAndInitiate(intent.id);
				await vi.waitFor(() => expect(processed).toHaveLength(2), {
					timeout: 10_000,
				});
			} finally {
				await worker.close();
			}

			expect(processed).toEqual(["+254711111111", "+254722222222"]);
		});

		test("enqueueing one confirm attempt twice queues one STK push", async () => {
			const intent = await seedIntent();
			const confirmed = await confirmAndInitiate(intent.id);
			await initiateProviderPayment(paymentRegistry, queues, confirmed);

			expect(await pendingInitiations()).toHaveLength(1);
		});

		test("twelve concurrent runs of one initiation job send exactly one STK push", async () => {
			const intent = await seedIntent();
			const confirmed = await confirmAndInitiate(intent.id);
			const runs = 12;
			const pushes: string[] = [];
			const release = Promise.withResolvers<void>();
			let finished = 0;
			const releaseWhenOthersSettle = () => {
				if (finished >= runs - 1 || pushes.length >= 2) release.resolve();
			};
			const client = {
				stkPush: async () => {
					pushes.push(confirmed.id);
					releaseWhenOthersSettle();
					await release.promise;
					return {
						MerchantRequestID: "mr_once",
						CheckoutRequestID: "ws_CO_once",
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						CustomerMessage: "Accepted",
					};
				},
			};
			const context = {
				runtimeEvents: { emit: <T>(value: T) => value },
				options: {},
				logger: { debug() {}, info() {}, warn() {}, error() {} },
			} as never;
			const job = {
				payment_intent_id: confirmed.id,
				provider: PaymentProviders.DARAJA,
				provider_account_id: "default",
				phone_number: "254711111111",
				amount: 1_000,
				currency: Currency.KES,
				initiation_attempt: initiationAttempt(confirmed),
			};

			await Promise.all(
				Array.from({ length: runs }, () =>
					handlePaymentInitiation(
						job,
						context,
						kit.internalAdapter,
						queues,
						createPassThroughBreakers(),
						testDarajaAdapterFor(client as never),
					).finally(() => {
						finished += 1;
						releaseWhenOthersSettle();
					}),
				),
			);

			const stored = await kit.internalAdapter.findPaymentIntentById(
				confirmed.id,
			);
			expect({
				pushes: pushes.length,
				reference: stored?.provider_transaction_id,
			}).toEqual({ pushes: 1, reference: "ws_CO_once" });
		});

		test("a receipt written by a concurrent callback survives the unknown-outcome record", async () => {
			const intent = await seedIntent();
			const confirmed = await confirmAndInitiate(intent.id);
			let callbackCommit: Promise<unknown> | undefined;
			const client = {
				stkPush: async () => {
					const callback = await kit.pool.connect();
					await callback.query("begin");
					await callback.query(
						`update payment_intents set provider_metadata =
							coalesce(provider_metadata, '{}'::jsonb) || '{"provider_receipt_number":"TJK1234ABC"}'
						where id = $1`,
						[stripPrefix(confirmed.id)],
					);
					callbackCommit = vi
						.waitFor(
							async () => {
								const { rows } = await kit.pool.query<{ waiting: number }>(
									`select count(*)::int as waiting from pg_stat_activity
									where wait_event_type = 'Lock' and datname = current_database()`,
								);
								expect(rows[0]?.waiting).toBeGreaterThan(0);
							},
							{ timeout: 10_000, interval: 20 },
						)
						.then(() => callback.query("commit"))
						.finally(() => callback.release());
					throw new Error("socket hang up");
				},
			};

			await handlePaymentInitiation(
				{
					payment_intent_id: confirmed.id,
					provider: PaymentProviders.DARAJA,
					provider_account_id: "default",
					amount: 1_000,
					currency: Currency.KES,
					initiation_attempt: initiationAttempt(confirmed),
				},
				{
					runtimeEvents: { emit: <T>(value: T) => value },
					options: {},
					logger: { debug() {}, info() {}, warn() {}, error() {} },
				} as never,
				kit.internalAdapter,
				queues,
				createPassThroughBreakers(),
				testDarajaAdapterFor(client as never),
			);
			await callbackCommit;

			const stored = await kit.internalAdapter.findPaymentIntentById(
				confirmed.id,
			);
			expect(stored?.provider_metadata).toMatchObject({
				provider_receipt_number: "TJK1234ABC",
				initiation_outcome: "unknown",
			});
		});
		test("an intent whose STK prompt was never recorded fails after 5 minutes so collection can retry", async () => {
			const intent = await seedIntent();
			const confirmed = await confirmAndInitiate(intent.id);
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '10 minutes' where id = $1",
				[stripPrefix(confirmed.id)],
			);

			const { resolved } = await resolveUnconfirmedPaymentInitiations(
				holdContext,
				kit.internalAdapter,
				queues,
				{ before: new Date(Date.now() - 5 * 60_000), limit: 100 },
			);
			const [failure] = (
				await queues.payment.getJobs(["waiting", "prioritized", "delayed"])
			).filter((job) => job?.data.type === "callback");
			await handlePaymentCallbackDurable(
				failure!.data.data,
				{
					runtimeEvents: { emit: <T>(value: T) => value },
					options: { version: DEFAULT_VERSION },
					logger: { debug() {}, info() {}, warn() {}, error() {} },
					internalAdapter: kit.internalAdapter,
					adapter: kit.adapter,
				} as never,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect({
				resolved,
				status: (await kit.internalAdapter.findPaymentIntentById(confirmed.id))
					?.status,
			}).toEqual({ resolved: 1, status: PaymentIntentStatus.FAILED });
		});

		const unrecordedPrompt = async (createdAgo: string) => {
			const intent = await seedIntent();
			await kit.pool.query(
				`update payment_intents
				    set status = 'PROCESSING', provider_metadata = $2::jsonb,
				        created_at = now() - $3::interval
				  where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						initiation_attempt: "a1",
						initiation_sent_attempt: "a1",
						initiation_sent_at: new Date().toISOString(),
						initiation_outcome: "unknown",
					}),
					createdAgo,
				],
			);
			return intent.id;
		};

		const unknownPromptSuccess = (n: string) => ({
			Body: {
				stkCallback: {
					MerchantRequestID: `mr_${n}`,
					CheckoutRequestID: `ws_CO_${n}`,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: 10 },
							{ Name: "MpesaReceiptNumber", Value: `TJK${n}` },
							{ Name: "TransactionDate", Value: 20261105120000 },
							{ Name: "PhoneNumber", Value: 254711111111 },
						],
					},
				},
			},
		});

		const queuedCallbackIntents = async () =>
			(await queues.payment.getJobs(["waiting", "prioritized", "delayed"]))
				.filter((job) => job?.data.type === "callback")
				.map((job) => stripPrefix(job!.data.data.payment_intent_id));

		const holdContext = {
			runtimeEvents: { emit: <T>(value: T) => value },
			options: {},
			logger: { debug() {}, info() {}, warn() {}, error() {} },
			get adapter() {
				return kit.adapter;
			},
		} as never;

		const corruptedInitiation = async (field: string, value: unknown) => {
			const intent = await seedIntent();
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
			);
			await kit.pool.query(
				"update payment_intents set provider_metadata = $2::jsonb where id = $1",
				[
					stripPrefix(confirmed!.id),
					JSON.stringify({ initiation_attempt: "a1", [field]: value }),
				],
			);
			return confirmed!.id;
		};

		test.each(CORRUPT_SEND_STATE)(
			"a payment whose %s is %j is held and gets no STK push",
			async (field, value) => {
				const intentId = await corruptedInitiation(field, value);
				const pushes: string[] = [];
				const client = {
					stkPush: async () => {
						pushes.push(intentId);
						throw new Error("must not send");
					},
				};
				const run = () =>
					handlePaymentInitiation(
						{
							payment_intent_id: intentId,
							provider: PaymentProviders.DARAJA,
							provider_account_id: "default",
							amount: 1_000,
							currency: Currency.KES,
							initiation_attempt: "a1",
						},
						holdContext,
						kit.internalAdapter,
						queues,
						createPassThroughBreakers(),
						testDarajaAdapterFor(client as never),
					);

				await run();
				await run();

				const held = await kit.internalAdapter.findPaymentIntentById(intentId);
				expect({
					pushes: pushes.length,
					status: held?.status,
					error: held?.last_error?.code,
				}).toEqual({
					pushes: 0,
					status: PaymentIntentStatus.PROCESSING,
					error: "send_state_unreadable",
				});
			},
		);

		test("the unconfirmed-initiation sweep holds a damaged payment that was never held and still reaches the next one", async () => {
			const heldId = await corruptedInitiation("prompt_sent_at", 5);
			const otherId = await unrecordedPrompt("10 minutes");
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '20 minutes' where id = $1",
				[stripPrefix(heldId)],
			);
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '10 minutes' where id = $1",
				[stripPrefix(otherId)],
			);
			const before = new Date(Date.now() - 5 * 60_000);
			const sweep = () =>
				resolveUnconfirmedPaymentInitiations(
					holdContext,
					kit.internalAdapter,
					queues,
					{ before, limit: 1 },
				);

			const first = await sweep();
			const second = await sweep();

			const held = await kit.internalAdapter.findPaymentIntentById(heldId);
			expect({
				first: first.resolved,
				second: second.resolved,
				status: held?.status,
				error: held?.last_error?.code,
				refreshed: new Date(held!.updated_at! * 1000) > before,
				queued: await queuedCallbackIntents(),
			}).toEqual({
				first: 0,
				second: 1,
				status: PaymentIntentStatus.PROCESSING,
				error: "send_state_unreadable",
				refreshed: true,
				queued: [stripPrefix(otherId)],
			});
		});

		test("a success for an earlier prompt still matches its intent when the intent fails between the two candidate reads", async () => {
			const intent = await seedIntent();
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents
				    set status = 'PROCESSING', provider_transaction_id = 'ws_CO_NEW0001',
				        provider_metadata = $2::jsonb
				  where id = $1`,
				[
					intentId,
					JSON.stringify({
						checkout_request_id: "ws_CO_NEW0001",
						earlier_checkout_request_ids: ["ws_CO_OLD0001"],
					}),
				],
			);
			let failedBetweenReads = false;
			const racingAdapter = Object.create(kit.adapter) as typeof kit.adapter;
			racingAdapter.findMany = async (args) => {
				const rows = await kit.adapter.findMany(args);
				if (
					!failedBetweenReads &&
					args.model === "payment_intents" &&
					args.where?.some(
						(clause) => clause.value === PaymentIntentStatus.PROCESSING,
					)
				) {
					failedBetweenReads = true;
					await kit.pool.query(
						"update payment_intents set status = 'FAILED' where id = $1",
						[intentId],
					);
				}
				return rows;
			};

			const result = await processStkCallback(
				{
					internalAdapter: createInternalAdapter(racingAdapter),
					internalQueues: queues,
					options: { version: DEFAULT_VERSION } as SenlyOptions,
				},
				unknownPromptSuccess("OLD0001"),
			);

			expect({
				failedBetweenReads,
				matched: result.matched,
				queued: await queuedCallbackIntents(),
			}).toEqual({
				failedBetweenReads: true,
				matched: true,
				queued: [intentId],
			});
		});

		test("a success for an unrecorded prompt on an intent created two days before its push is matched", async () => {
			const intentId = await unrecordedPrompt("2 days");

			const result = await processStkCallback(
				{
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					options: { version: DEFAULT_VERSION } as SenlyOptions,
				},
				unknownPromptSuccess("OLD0001"),
			);

			expect({
				matched: result.matched,
				queued: await queuedCallbackIntents(),
			}).toEqual({ matched: true, queued: [stripPrefix(intentId)] });
		});

		test("with the callback token on, a success for an unrecorded prompt reaches the intent its token names", async () => {
			const restoreSettings = installDarajaSettings(readProviderEnvironment(), {
				ok: true,
				settings: {
					...TEST_DARAJA_SETTINGS,
					callbackTokenSecret: "token-secret",
				},
			});
			const intentId = await unrecordedPrompt("1 minute");
			const context = {
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: {
						get: async () => null,
						set: async () => {},
						consume: async () => ({
							admitted: true,
							count: 0,
							remaining: 1,
							reset: Date.now(),
						}),
					},
				},
				version: DEFAULT_VERSION,
				runtimeEvents: { emit: <T>(value: T) => value },
				logger: { debug() {}, info() {}, warn() {}, error() {} },
				internalAdapter: kit.internalAdapter,
				adapter: kit.adapter,
				internalQueues: queues,
			};
			const deliver = (token: string) =>
				(
					receiveDarajaCallback() as unknown as (
						input: unknown,
					) => Promise<unknown>
				)({
					context,
					body: unknownPromptSuccess("TOK0001"),
					request: new Request(
						`https://merchant.example.com/payment_intents/callback?t=${token}`,
						{ method: "POST", headers: { "x-real-ip": "196.201.214.200" } },
					),
				}).then(
					() => "accepted",
					(error: unknown) =>
						error instanceof Error ? error.message : String(error),
				);

			const forged = await deliver(
				signCallbackToken(
					"01a1b1c8-0000-7000-8000-000000000000",
					"token-secret",
					new Date(),
				),
			);
			const expired = await deliver(
				signCallbackToken(
					intentId,
					"token-secret",
					new Date(Date.now() - (CALLBACK_TOKEN_TTL_SECONDS + 60) * 1000),
				),
			);
			const genuine = await deliver(
				signCallbackToken(intentId, "token-secret", new Date()),
			);
			restoreSettings();

			expect({
				forged,
				expired,
				genuine,
				queued: await queuedCallbackIntents(),
			}).toEqual({
				forged: "Invalid or missing callback token",
				expired: "Invalid or missing callback token",
				genuine: "accepted",
				queued: [stripPrefix(intentId)],
			});
		});
	},
);
