import { setDefaultTimeout } from "bun:test";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { PaymentIntentStatus } from "@senly/shared";
import { type Job, Queue } from "bullmq";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { createSenly } from "@/core/init";
import {
	openCallbackIntake,
	sealCallbackIntake,
} from "@/core/providers/daraja/callback-replay";
import {
	CALLBACK_TOKEN_TTL_SECONDS,
	signCallbackToken,
} from "@/core/providers/daraja/callback-token";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { QUEUE_IDS } from "@/core/queue/constant";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { closeRunningSenly } from "@/core/runtime/instance";
import { answerIntakeRequest } from "@/core/runtime/intake";
import { sealSecret } from "@/core/security/secret-box";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { StkHarness } from "../payments/attempt-dual-write/stk-harness";
import {
	SHORT_CODE,
	startStkHarness,
	stkCallbackBody,
} from "../payments/attempt-dual-write/stk-harness";

const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const BASE_URL = "https://merchant.example.com";
const CALLBACK_URL = `${BASE_URL}/api/billing/payment_intents/callback`;
const SAFARICOM_IP = "196.201.214.200";
const UNTRUSTED_IP = "203.0.113.7";
const PHONE = "+254708374149";
const USER_AGENT = "Safaricom-Callback/1.0";

const DATABASE_CALLS = new Set([
	"query",
	"connect",
	"execute",
	"getConnection",
]);

const countingPool = <T extends object>(pool: T, calls: string[]): T =>
	new Proxy(pool, {
		get(object, key) {
			// SAFETY: a Proxy get trap may read any key on its target; missing keys yield undefined.
			const value = object[key as keyof T];
			if (!(value instanceof Function)) return value;
			return (...args: unknown[]) => {
				if (DATABASE_CALLS.has(String(key))) calls.push(String(key));
				return value.apply(object, args);
			};
		},
	});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"SENLY_INTAKE=1 stores Daraja callbacks and the next build replays them on %s",
	(engine) => {
		setDefaultTimeout(90_000);
		let h: StkHarness;
		let host: string;
		let port: number;
		let intake: Queue<CallbackIntakeJobData>;
		const clients: Redis[] = [];

		beforeAll(async () => {
			h = await startStkHarness(engine, "intake");
			const { connection } = h.queues.payment.opts;
			const parsedConnection = z
				.object({ host: z.string(), port: z.number() })
				.safeParse(connection);
			if (!parsedConnection.success) {
				throw new Error("the harness queues carry no Redis host and port");
			}
			({ host, port } = parsedConnection.data);
			intake = new Queue("senly-callback-intake", {
				connection: { host, port },
			});
		}, 300_000);

		afterAll(async () => {
			await intake?.close();
			for (const client of clients) client.disconnect();
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
			await intake.obliterate({ force: true });
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_SECRET", SECRET);
			vi.stubEnv("SENLY_STUDIO", undefined);
			vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
			vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
			vi.stubEnv("DARAJA_PASS_KEY", "pass");
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
					const url = input instanceof Request ? input.url : String(input);
					if (url.includes("/oauth/v1/generate")) {
						return Response.json({ access_token: "token", expires_in: "3599" });
					}
					if (url.includes("/mpesa/stkpushquery/v1/query")) {
						const { CheckoutRequestID } = z
							.object({ CheckoutRequestID: z.string() })
							.parse(JSON.parse(String(init?.body)));
						return Response.json({
							ResponseCode: "0",
							ResponseDescription:
								"The service request has been accepted successsfully",
							MerchantRequestID: `mr_${CheckoutRequestID}`,
							CheckoutRequestID,
							ResultCode: "0",
							ResultDesc: "The service request is processed successfully.",
						});
					}
					throw new Error(`unexpected fetch to ${url}`);
				}),
			);
		});

		afterEach(async () => {
			await closeRunningSenly();
			Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
		});

		const boot = async (
			database: typeof h.db.pool | (() => typeof h.db.adapter),
		) => {
			const client = new Redis({ host, port, lazyConnect: true });
			await client.connect();
			clients.push(client);
			// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				version: "2026-11-26",
				appName: "intake-mode",
				baseURL: BASE_URL,
				database,
				redis: ioRedisAdapter({ client: client as never }),
				trustedIpHeaders: ["x-real-ip"],
				telemetry: { enabled: false },
			} as never) as Payment<SenlyOptions>;
			await senly.$context;
			return senly;
		};

		const bootIntake = async (calls: string[]) => {
			vi.stubEnv("SENLY_INTAKE", "1");
			return boot(countingPool(h.db.pool, calls));
		};

		const bootNext = () => boot(() => h.db.adapter);

		const workerCounts = async () => {
			const counts: Record<string, number> = {};
			for (const id of Object.values(QUEUE_IDS)) {
				const queue = new Queue(`senly-${id}`, { connection: { host, port } });
				counts[id] = await queue.getWorkersCount();
				await queue.close();
			}
			return counts;
		};

		const paymentQueueIdle = async () => {
			const queue = new Queue("senly-payment-process", {
				connection: { host, port },
			});
			await vi.waitFor(
				async () => {
					expect(await queue.getJobCountByTypes("waiting", "active")).toBe(0);
				},
				{ timeout: 30_000, interval: 100 },
			);
			await queue.close();
		};

		const postCallback = (
			senly: Payment<SenlyOptions>,
			url: string,
			body: string,
			ip: string,
		) =>
			senly.handler(
				new Request(url, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"content-length": String(Buffer.byteLength(body)),
						"user-agent": USER_AGENT,
						"x-real-ip": ip,
					},
					body,
				}),
			);

		const promptedIntent = async (checkoutRequestId: string) => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
			return id;
		};

		test("stores a trusted STK callback as a callback-intake job, answers as today, sends no query on a real pool and starts no worker", async () => {
			const id = await promptedIntent("ws_CO_INTAKE_1");
			const calls: string[] = [];
			const senly = await bootIntake(calls);
			const body = JSON.stringify(
				stkCallbackBody("ws_CO_INTAKE_1", 0, PHONE, "TKA1NTAKE1"),
			);

			const response = await postCallback(
				senly,
				`${CALLBACK_URL}?t=tok_intake_1&utm=sms`,
				body,
				SAFARICOM_IP,
			);
			const jobs = await intake.getJobs(["waiting"]);

			expect({
				status: response.status,
				body: await response.text(),
				calls,
				workers: await workerCounts(),
				jobs: jobs.map((job) => ({ name: job.name, data: job.data })),
				intent: (await h.intentOf(id)).status,
			}).toEqual({
				status: 200,
				body: '{"ResultCode":0,"ResultDesc":"Accepted"}',
				calls: [],
				workers: Object.fromEntries(
					Object.values(QUEUE_IDS).map((id) => [id, 0]),
				),
				jobs: [
					{
						name: "callback-intake",
						data: { sealed: expect.any(String), size: Buffer.byteLength(body) },
					},
				],
				intent: PaymentIntentStatus.PROCESSING,
			});
			const stored = JSON.stringify(jobs[0]?.data);
			expect(
				["tok_intake_1", "254708374149", SAFARICOM_IP, USER_AGENT].filter(
					(value) => stored.includes(value),
				),
			).toEqual([]);
			expect(openCallbackIntake(jobs[0]?.data.sealed ?? "", SECRET)).toEqual({
				method: "POST",
				path: "payment_intents/callback?t=tok_intake_1",
				headers: {
					"content-type": "application/json",
					"content-length": String(Buffer.byteLength(body)),
					"user-agent": USER_AGENT,
				},
				body,
				source_ip: SAFARICOM_IP,
				received_at: expect.any(Number),
			});
		});

		test("answers 403 to a callback from an address outside Safaricom's list and stores nothing", async () => {
			const calls: string[] = [];
			const senly = await bootIntake(calls);

			const response = await postCallback(
				senly,
				CALLBACK_URL,
				JSON.stringify(stkCallbackBody("ws_CO_INTAKE_2", 0, PHONE)),
				UNTRUSTED_IP,
			);

			expect({
				status: response.status,
				body: await response.json(),
				stored: await intake.getJobCountByTypes(
					"waiting",
					"active",
					"delayed",
					"completed",
					"failed",
				),
				calls,
			}).toEqual({
				status: 403,
				body: expect.objectContaining({
					error: expect.objectContaining({
						code: "CALLBACK_SOURCE_IP_FORBIDDEN",
					}),
				}),
				stored: 0,
				calls: [],
			});
		});

		test("the next build replays a stored STK callback once, and the same job run again changes nothing", async () => {
			const id = await promptedIntent("ws_CO_INTAKE_3");
			const intakeSenly = await bootIntake([]);
			const stored = await postCallback(
				intakeSenly,
				CALLBACK_URL,
				JSON.stringify(
					stkCallbackBody("ws_CO_INTAKE_3", 0, PHONE, "TKA1NTAKE3"),
				),
				SAFARICOM_IP,
			);
			expect(stored.status).toBe(200);
			await closeRunningSenly();
			vi.stubEnv("SENLY_INTAKE", undefined);

			await bootNext();
			await vi.waitFor(
				async () => {
					expect((await h.intentOf(id)).status).toBe(
						PaymentIntentStatus.SUCCEEDED,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed")).toBe(1);
				},
				{ timeout: 10_000, interval: 100 },
			);
			await paymentQueueIdle();
			const rows = await h.db.select("provider_callbacks", {
				source_ip: SAFARICOM_IP,
			});

			expect({
				jobs: await intake.getJobCounts(
					"waiting",
					"active",
					"delayed",
					"completed",
					"failed",
				),
				rows: rows.map((row) => ({
					route: row.route,
					http_status: row.http_status,
					token_present: Boolean(row.token_present),
					outcome: row.outcome,
					receipt_number: row.receipt_number,
				})),
			}).toEqual({
				jobs: { waiting: 0, active: 0, delayed: 0, completed: 1, failed: 0 },
				rows: [
					{
						route: "/api/billing/payment_intents/callback",
						http_status: 200,
						token_present: false,
						outcome: "processed",
						receipt_number: "TKA1NTAKE3",
					},
				],
			});

			const before = {
				intent: await h.intentRow(id),
				attempts: await h.attemptsOf(id),
			};
			const [first] = await intake.getJobs(["completed"]);
			await intake.add(
				"callback-intake",
				first?.data ?? { sealed: "", size: 0 },
			);
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed", "failed")).toBe(
						2,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			await paymentQueueIdle();

			expect({
				jobs: await intake.getJobCounts("completed", "failed"),
				intent: await h.intentRow(id),
				attempts: await h.attemptsOf(id),
			}).toEqual({ jobs: { completed: 2, failed: 0 }, ...before });
		});

		test("a replay checks the callback token at the stored arrival time, so a token that expired after the callback arrived still passes", async () => {
			const id = await promptedIntent("ws_CO_INTAKE_4");
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "intake-token-secret");
			const receivedAt = Date.now() - 2 * 60 * 60_000;
			const token = signCallbackToken(
				id,
				"intake-token-secret",
				new Date(receivedAt - (CALLBACK_TOKEN_TTL_SECONDS - 60) * 1000),
			);
			const body = JSON.stringify(
				stkCallbackBody("ws_CO_INTAKE_4", 0, PHONE, "TKA1NTAKE4"),
			);
			await intake.add("callback-intake", {
				sealed: sealCallbackIntake(
					{
						method: "POST",
						path: `payment_intents/callback?${new URLSearchParams({ t: token }).toString()}`,
						headers: {
							"content-type": "application/json",
							"content-length": String(Buffer.byteLength(body)),
							"user-agent": USER_AGENT,
						},
						body,
						source_ip: SAFARICOM_IP,
						received_at: receivedAt,
					},
					SECRET,
				),
				size: Buffer.byteLength(body),
			});

			await bootNext();
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed", "failed")).toBe(
						1,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const [row] = await h.db.select("provider_callbacks", {
				receipt_number: "TKA1NTAKE4",
			});

			expect({
				jobs: await intake.getJobCounts("completed", "failed"),
				row: {
					http_status: row?.http_status,
					token_present: Boolean(row?.token_present),
				},
			}).toEqual({
				jobs: { completed: 1, failed: 0 },
				row: { http_status: 200, token_present: true },
			});
			await vi.waitFor(
				async () => {
					expect((await h.intentOf(id)).status).toBe(
						PaymentIntentStatus.SUCCEEDED,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
		});

		test("a job whose sealed envelope was changed in Redis, sealed under another key or under another secret fails once, names SENLY_SECRET and applies nothing", async () => {
			await promptedIntent("ws_CO_INTAKE_5");
			const body = JSON.stringify(
				stkCallbackBody("ws_CO_INTAKE_5", 0, PHONE, "TKA1NTAKE5"),
			);
			const envelope = {
				method: "POST" as const,
				path: "payment_intents/callback",
				headers: {
					"content-type": "application/json",
					"content-length": String(Buffer.byteLength(body)),
					"user-agent": USER_AGENT,
				},
				body,
				source_ip: SAFARICOM_IP,
				received_at: Date.now(),
			};
			const genuine = sealCallbackIntake(envelope, SECRET);
			const lastPart = genuine.slice(genuine.lastIndexOf(".") + 1);
			const flipped = `${genuine.slice(0, genuine.lastIndexOf(".") + 1)}${lastPart[0] === "A" ? "B" : "A"}${lastPart.slice(1)}`;
			const size = Buffer.byteLength(body);
			await intake.addBulk([
				{ name: "callback-intake", data: { sealed: flipped, size } },
				{
					name: "callback-intake",
					data: {
						sealed: sealSecret(
							JSON.stringify({ ...envelope, source_ip: "196.201.214.206" }),
							SECRET,
						),
						size,
					},
				},
				{
					name: "callback-intake",
					data: {
						sealed: sealCallbackIntake(
							{ ...envelope, received_at: 1 },
							`${SECRET.slice(0, -1)}0`,
						),
						size,
					},
				},
			]);

			await bootNext();
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed", "failed")).toBe(
						3,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const failed = await intake.getJobs(["failed"]);

			expect({
				jobs: await intake.getJobCounts("completed", "failed"),
				failures: failed.map((job) => ({
					attempts: job.attemptsMade,
					namesSecret: job.failedReason.includes("SENLY_SECRET"),
				})),
				rows: await h.db.select("provider_callbacks", {
					receipt_number: "TKA1NTAKE5",
				}),
			}).toEqual({
				jobs: { completed: 0, failed: 3 },
				failures: [
					{ attempts: 1, namesSecret: true },
					{ attempts: 1, namesSecret: true },
					{ attempts: 1, namesSecret: true },
				],
				rows: [],
			});
		});

		test("stores a paybill confirmation from a configured callback source IP while M-PESA is inactive, so the held payment is not lost", async () => {
			vi.stubEnv("DARAJA_PASS_KEY", undefined);
			vi.stubEnv("DARAJA_CALLBACK_SOURCE_IPS", "198.51.100.20");
			const senly = await bootIntake([]);
			const body = JSON.stringify({
				TransactionType: "Pay Bill",
				TransID: "RKTINACT01",
				TransTime: "20261120090000",
				TransAmount: "1500.00",
				BusinessShortCode: SHORT_CODE,
				BillRefNumber: "INV-0001",
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: "254708374149",
				FirstName: "Amina",
				MiddleName: "",
				LastName: "Otieno",
			});

			const response = await postCallback(
				senly,
				`${BASE_URL}/api/billing/providers/daraja/c2b/confirmation`,
				body,
				"198.51.100.20",
			);
			const jobs = await intake.getJobs(["waiting"]);

			expect({
				status: response.status,
				body: await response.json(),
				stored: jobs.map(
					(job) => openCallbackIntake(job.data.sealed, SECRET).body,
				),
			}).toEqual({
				status: 200,
				body: { ResultCode: 0, ResultDesc: "Accepted" },
				stored: [body],
			});
		});

		test("a replayed C2B validation completes without calling the validation route, so no callback row contradicts the accept answered at intake", async () => {
			const senly = await bootIntake([]);
			const body = JSON.stringify({
				TransactionType: "Pay Bill",
				TransID: "TKV1NTAKE6",
				TransTime: "20261120090000",
				TransAmount: "1500.00",
				BusinessShortCode: SHORT_CODE,
				BillRefNumber: "NO-SUCH-ACCOUNT",
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: "254708374149",
				FirstName: "Amina",
				MiddleName: "",
				LastName: "Otieno",
			});
			const answered = await postCallback(
				senly,
				`${BASE_URL}/api/billing/providers/daraja/c2b/validation`,
				body,
				SAFARICOM_IP,
			);
			expect(await answered.json()).toEqual({
				ResultCode: "0",
				ResultDesc: "Accepted",
			});
			await closeRunningSenly();
			vi.stubEnv("SENLY_INTAKE", undefined);

			await bootNext();
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed", "failed")).toBe(
						1,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const [job] = await intake.getJobs(["completed"]);

			expect({
				result: job?.returnvalue,
				rows: await h.db.select("provider_callbacks", {
					kind: "c2b_validation",
				}),
			}).toEqual({
				result: { skipped: "c2b_validation_answered_at_intake" },
				rows: [],
			});
		});

		test("intake answers every other request without storing it, refuses a C2B validation for another shortcode and stops at the job cap and on a Redis failure", async () => {
			const calls: string[] = [];
			const senly = await bootIntake(calls);
			const ctx = await senly.$context;
			const c2b = (shortCode: string, transId: string) =>
				JSON.stringify({
					TransactionType: "Pay Bill",
					TransID: transId,
					TransTime: "20261120090000",
					TransAmount: "1500.00",
					BusinessShortCode: shortCode,
					BillRefNumber: "INV-0001",
					InvoiceNumber: "",
					OrgAccountBalance: "",
					ThirdPartyTransID: "",
					MSISDN: "254708374149",
					FirstName: "Amina",
					MiddleName: "",
					LastName: "Otieno",
				});
			const answer = async (response: Response) => ({
				status: response.status,
				retryAfter: response.headers.get("retry-after"),
				body: await response.json(),
			});
			const other = await answer(
				await senly.handler(new Request(`${BASE_URL}/api/billing/customers`)),
			);
			const ready = await answer(
				await senly.handler(new Request(`${BASE_URL}/api/billing/ready`)),
			);
			const tooLarge = await answer(
				await postCallback(
					senly,
					CALLBACK_URL,
					JSON.stringify({ pad: "x".repeat(65_537) }),
					SAFARICOM_IP,
				),
			);
			const confirmation = await answer(
				await postCallback(
					senly,
					`${BASE_URL}/api/billing/providers/daraja/c2b/confirmation`,
					c2b(SHORT_CODE, "TKC1NTAKE7"),
					SAFARICOM_IP,
				),
			);
			const validation = await answer(
				await postCallback(
					senly,
					`${BASE_URL}/api/billing/providers/daraja/c2b/validation`,
					c2b(SHORT_CODE, "TKV1NTAKE7"),
					SAFARICOM_IP,
				),
			);
			const warn = vi.spyOn(ctx.logger, "warn");
			const foreignValidation = await answer(
				await postCallback(
					senly,
					`${BASE_URL}/api/billing/providers/daraja/c2b/validation`,
					c2b("999999", "TKV1NTAKE8"),
					SAFARICOM_IP,
				),
			);
			const textValidation = await answer(
				await postCallback(
					senly,
					`${BASE_URL}/api/billing/providers/daraja/c2b/validation`,
					c2b("<script>x</script>", "TKV1NTAKE9"),
					SAFARICOM_IP,
				),
			);
			const refusals = warn.mock.calls;
			warn.mockRestore();
			expect(textValidation.body).toEqual(foreignValidation.body);
			expect(refusals).toHaveLength(2);
			expect(refusals[0]?.[0]).toContain("short code 999999");
			expect(refusals[0]?.[1]?.details).toEqual({
				short_code: "999999",
				received_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			});
			expect(refusals[1]?.[0]).not.toContain("script");
			expect(refusals[1]?.[1]?.details).toEqual({
				short_code: null,
				received_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			});
			const stkRequest = () =>
				new Request(CALLBACK_URL, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": SAFARICOM_IP,
					},
					body: JSON.stringify(
						stkCallbackBody("ws_CO_INTAKE_7", 0, PHONE, "TKA1NTAKE7"),
					),
				});
			const full = await answer(
				(await answerIntakeRequest(ctx, stkRequest(), {
					maxWaitingJobs: 2,
				})) ?? Response.json(null),
			);
			const closed = new Queue("senly-callback-intake", {
				connection: { host, port },
			});
			await closed.close();
			const redisDown = await answer(
				(await answerIntakeRequest(
					{
						...ctx,
						internalQueues: { ...ctx.internalQueues!, callbackIntake: closed },
					},
					stkRequest(),
				)) ?? Response.json(null),
			);
			const unavailable = (code: string) => ({
				status: 503,
				retryAfter: "30",
				body: expect.objectContaining({
					error: expect.objectContaining({ code }),
				}),
			});

			expect({
				other,
				ready,
				tooLarge,
				confirmation,
				validation,
				foreignValidation,
				full,
				redisDown,
				stored: await intake.getJobCountByTypes("waiting"),
				calls,
			}).toEqual({
				other: unavailable("SERVICE_UNAVAILABLE"),
				ready: { status: 200, retryAfter: null, body: { status: "intake" } },
				tooLarge: {
					status: 413,
					retryAfter: null,
					body: expect.objectContaining({
						error: expect.objectContaining({ code: "REQUEST_BODY_TOO_LARGE" }),
					}),
				},
				confirmation: {
					status: 200,
					retryAfter: null,
					body: { ResultCode: 0, ResultDesc: "Accepted" },
				},
				validation: {
					status: 200,
					retryAfter: null,
					body: { ResultCode: "0", ResultDesc: "Accepted" },
				},
				foreignValidation: {
					status: 200,
					retryAfter: null,
					body: { ResultCode: "C2B00015", ResultDesc: "Rejected" },
				},
				full: unavailable("SERVICE_UNAVAILABLE"),
				redisDown: unavailable("SERVICE_UNAVAILABLE"),
				stored: 2,
				calls: [],
			});
		});

		test("a replay the callback route refuses with a 4xx fails once without retry, and one it answers with a 5xx is left for BullMQ to retry", async () => {
			const body = JSON.stringify(
				stkCallbackBody("ws_CO_INTAKE_9", 0, PHONE, "TKA1NTAKE9"),
			);
			const envelope = {
				method: "POST" as const,
				path: "payment_intents/callback",
				headers: {
					"content-type": "application/json",
					"content-length": String(Buffer.byteLength(body)),
					"user-agent": USER_AGENT,
				},
				body,
				source_ip: SAFARICOM_IP,
				received_at: Date.now(),
			};
			await intake.add("callback-intake", {
				sealed: sealCallbackIntake(
					{ ...envelope, source_ip: UNTRUSTED_IP },
					SECRET,
				),
				size: Buffer.byteLength(body),
			});
			const senly = await bootNext();
			await vi.waitFor(
				async () => {
					expect(await intake.getJobCountByTypes("completed", "failed")).toBe(
						1,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const [refused] = await intake.getJobs(["failed"]);
			const ctx = await senly.$context;
			const failingDatabase = new Proxy(ctx.internalAdapter, {
				get: () => async () => {
					throw new Error("database connection lost");
				},
			});
			let serverError: Error | null = null;
			try {
				await replayCallbackIntake({
					...ctx,
					internalAdapter: failingDatabase,
				})(
					// SAFETY: the replay processor reads only id and data from the job.
					{
						id: "replay-5xx",
						data: { sealed: sealCallbackIntake(envelope, SECRET), size: 1 },
					} as Job<CallbackIntakeJobData>,
				);
			} catch (error) {
				serverError = error instanceof Error ? error : new Error(String(error));
			}

			expect({
				refused: {
					attempts: refused?.attemptsMade,
					reason: refused?.failedReason,
				},
				serverError: {
					unrecoverable: isUnrecoverableError(serverError),
					message: serverError instanceof Error ? serverError.message : null,
				},
			}).toEqual({
				refused: {
					attempts: 1,
					reason: expect.stringContaining(
						"answered 403 CALLBACK_SOURCE_IP_FORBIDDEN",
					),
				},
				serverError: {
					unrecoverable: false,
					message:
						"Replaying callback-intake job replay-5xx to /api/billing/payment_intents/callback answered 500 INTERNAL_SERVER_ERROR.",
				},
			});
		});
	},
);
