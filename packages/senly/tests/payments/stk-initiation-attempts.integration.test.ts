import { setDefaultTimeout } from "bun:test";

import { Currency, PaymentIntentStatus } from "@senly/shared";
import { Worker } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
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
} from "@/core/queue/workers/payments";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	TEST_DARAJA_SETTINGS,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import { seedStkPrompt, seedStkRound } from "../support/stk-prompt-attempts";

const paymentRegistry = createDarajaRegistry();

const skip = integrationUnavailableReason();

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
				provider: "DARAJA",
			});
		};

		const initiateContext = () => ({
			paymentRegistry,
			internalAdapter: kit.internalAdapter,
		});

		const initiate = async (confirmed: PaymentIntentResponse) => {
			const payer = await kit.internalAdapter.findPaymentIntentPayer(
				confirmed.id,
			);
			const route = await resolveConfirm(initiateContext(), {
				intent: { ...confirmed, id: null },
				paymentMethod: {
					provider: payer?.provider ?? "DARAJA",
					phone: payer?.phone_number ?? "",
				},
			});
			await enqueueAttemptSend(initiateContext(), queues, route, confirmed);
		};

		const confirmAndInitiate = async (intentId: string) => {
			const confirmed =
				await kit.internalAdapter.confirmPaymentIntent(intentId);
			expect(confirmed?.status).toBe(PaymentIntentStatus.PROCESSING);
			await initiate(confirmed!);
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
			).filter(
				(job) =>
					job?.data.type === "attempt_send" ||
					job?.data.type === "payment_initiation",
			);

		test("re-confirming after the first initiation job finished queues a new STK push", async () => {
			const intent = await seedIntent();
			const processed: string[] = [];
			const worker = new Worker(
				queues.payment.name,
				async (job) => {
					const intentId =
						job.data.type === "attempt_send"
							? (
									await kit.internalAdapter.findPaymentAttempt(
										job.data.data.attempt_id,
									)
								)?.payment_intent_id
							: job.data.data.payment_intent_id;
					const payer = intentId
						? await kit.internalAdapter.findPaymentIntentPayer(intentId)
						: null;
					processed.push(payer?.phone_number ?? "");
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
			await initiate(confirmed);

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
			const context = partialFake<PaymentContext>({
				runtimeEvents: { emit: <T>(value: T) => value },
				options: partialFake<PaymentContext["options"]>({}),
				adapter: kit.adapter,
				logger: partialFake<PaymentContext["logger"]>({
					info() {},
					warn() {},
					error() {},
				}),
				paymentRegistry,
			});
			const job = {
				payment_intent_id: confirmed.id,
				provider: "DARAJA",
				provider_account_id: "default",
				phone_number: "254711111111",
				amount: 1_000,
				currency: Currency.KES,
				initiation_attempt: currentPromptRound(
					await readAttemptRound(kit.internalAdapter, confirmed.id),
				),
			};

			await Promise.all(
				Array.from({ length: runs }, () =>
					handlePaymentInitiation(
						job,
						context,
						kit.internalAdapter,
						queues,
						createPassThroughBreakers(),
						testDarajaAdapterFor(client),
					).finally(() => {
						finished += 1;
						releaseWhenOthersSettle();
					}),
				),
			);

			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([confirmed.id])
			).get(confirmed.id);
			expect({
				pushes: pushes.length,
				reference: attempt?.provider_reference ?? null,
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
						`update payment_attempts set raw =
							coalesce(raw, '{}'::jsonb) || '{"provider_receipt_number":"TJK1234ABC"}'
						where payment_intent_id = $1`,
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
					provider: "DARAJA",
					provider_account_id: "default",
					amount: 1_000,
					currency: Currency.KES,
					initiation_attempt: currentPromptRound(
						await readAttemptRound(kit.internalAdapter, confirmed.id),
					),
				},
				partialFake<PaymentContext>({
					runtimeEvents: { emit: <T>(value: T) => value },
					options: partialFake<PaymentContext["options"]>({}),
					adapter: kit.adapter,
					logger: partialFake<PaymentContext["logger"]>({
						info() {},
						warn() {},
						error() {},
					}),
					paymentRegistry,
				}),
				kit.internalAdapter,
				queues,
				createPassThroughBreakers(),
				testDarajaAdapterFor(client),
			);
			await callbackCommit;

			const attempts = await kit.internalAdapter.listPaymentAttemptsForIntent(
				confirmed.id,
			);
			expect({
				metadata: attempts.at(-1)?.raw ?? null,
				attempts,
			}).toMatchObject({
				metadata: { provider_receipt_number: "TJK1234ABC" },
				attempts: [{ status: "OUTCOME_UNKNOWN" }],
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
				partialFake<PaymentContext>({
					runtimeEvents: { emit: <T>(value: T) => value },
					options: partialFake<PaymentContext["options"]>({
						version: DEFAULT_VERSION,
					}),
					logger: partialFake<PaymentContext["logger"]>({
						info() {},
						warn() {},
						error() {},
					}),
					internalAdapter: kit.internalAdapter,
					adapter: kit.adapter,
					paymentRegistry,
				}),
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect({
				resolved,
				status: (await kit.internalAdapter.findPaymentIntentById(confirmed.id))
					?.status,
			}).toEqual({
				resolved: 1,
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			});
		});

		const unrecordedPrompt = async (createdAgo: string) => {
			const intent = await seedIntent();
			await kit.pool.query(
				`update payment_intents
				    set status = 'PROCESSING', created_at = now() - $2::interval
				  where id = $1`,
				[stripPrefix(intent.id), createdAgo],
			);
			const round = await seedStkRound(kit, intent.id);
			await kit.pool.query(
				"update payment_attempts set sent_at = now() where id = $1",
				[stripPrefix(round)],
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

		const holdContext = partialFake<PaymentContext>({
			runtimeEvents: { emit: <T>(value: T) => value },
			options: partialFake<PaymentContext["options"]>({}),
			logger: partialFake<PaymentContext["logger"]>({
				info() {},
				warn() {},
				error() {},
			}),
			get adapter() {
				return kit.adapter;
			},
		});

		test("a success for an earlier prompt still matches its intent after the intent failed", async () => {
			const intent = await seedIntent();
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents set status = 'PROCESSING' where id = $1`,
				[intentId],
			);
			await seedStkPrompt(kit, intentId, "ws_CO_OLD0001", {
				key: await seedStkRound(kit, intentId),
			});
			await seedStkPrompt(kit, intentId, "ws_CO_NEW0001", {
				key: await seedStkRound(kit, intentId),
			});
			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where id = $1",
				[intentId],
			);

			const result = await processStkCallback(
				{
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					options: partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
				},
				unknownPromptSuccess("OLD0001"),
			);

			expect({
				matched: result.matched,
				queued: await queuedCallbackIntents(),
			}).toEqual({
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
					options: partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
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
				paymentRegistry,
			};
			const deliver = async (token: string) => {
				try {
					// SAFETY: receiveDarajaCallback is callable through DirectEndpoint.
					const endpoint = receiveDarajaCallback() as DirectEndpoint;
					await endpoint({
						context,
						request: new Request(
							`https://merchant.example.com/payment_intents/callback?t=${token}`,
							{
								method: "POST",
								headers: { "x-real-ip": "196.201.214.200" },
								body: JSON.stringify(unknownPromptSuccess("TOK0001")),
							},
						),
					});
					return "accepted";
				} catch (error) {
					return error instanceof Error ? error.message : String(error);
				}
			};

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
