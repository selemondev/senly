import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { PaymentIntentStatus } from "@senly/shared";
import type { Job } from "bullmq";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { sealCallbackIntake } from "@/core/providers/daraja/callback-replay";
import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import { formatDarajaTimestamp } from "@/core/providers/daraja/time";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { closeRunningSenly } from "@/core/runtime/instance";
import type {
	GenericEndpointContext,
	PaymentContext,
} from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type {
	CallbackIntakeJobData,
	PaymentJobData,
} from "@/core/types/queues.interface";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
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
const STK_URL = `${BASE_URL}/api/billing/payment_intents/callback`;
const C2B_URL = `${BASE_URL}/api/billing/providers/daraja/c2b/confirmation`;
const SAFARICOM_IP = "196.201.214.200";
const PHONE = "+254708374149";
const TOKEN_SECRET = "inactive-callback-token-secret";

const c2bConfirmation = (transId: string) => ({
	TransactionType: "Pay Bill",
	TransID: transId,
	TransTime: "20261120090000",
	TransAmount: "10",
	BusinessShortCode: SHORT_CODE,
	BillRefNumber: "INV-RETIRED",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254708374149",
	FirstName: "Akinyi",
	MiddleName: "",
	LastName: "Otieno",
});

const transactionStatusResult = (originator: string, transId: string) => ({
	Result: {
		ConversationID: `AG_${originator}`,
		OriginatorConversationID: originator,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		ResultType: 0,
		TransactionID: transId,
		ResultParameters: {
			ResultParameter: [
				{ Key: "ReceiptNo", Value: transId },
				{ Key: "TransactionStatus", Value: "Completed" },
				{ Key: "Amount", Value: "10" },
				{ Key: "CreditPartyName", Value: `${SHORT_CODE} - Senly Test Ltd` },
				{ Key: "DebitPartyName", Value: "254708374149 - Akinyi" },
			],
		},
	},
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"callback paths of an inactive M-PESA provider on %s",
	(engine) => {
		setDefaultTimeout(90_000);
		let h: StkHarness;
		let host: string;
		let port: number;
		const clients: Redis[] = [];
		const queried: string[] = [];
		const pullQueries: string[] = [];

		beforeAll(async () => {
			h = await startStkHarness(engine, "inactive-callbacks");
			({ host, port } = z
				.object({ host: z.string(), port: z.number() })
				.parse(h.queues.payment.opts.connection));
		}, 300_000);

		afterAll(async () => {
			for (const client of clients) client.disconnect();
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
			await h.db.query("DELETE FROM provider_network_accounts");
			queried.length = 0;
			pullQueries.length = 0;
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_WEBHOOK_SECRET", SECRET);
			vi.stubEnv("SENLY_STUDIO", undefined);
			stubDarajaCollectEnv(SHORT_CODE);
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", TOKEN_SECRET);
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
					const url = input instanceof Request ? input.url : String(input);
					if (url.includes("/oauth/v1/generate")) {
						return Response.json({ access_token: "token", expires_in: "3599" });
					}
					if (url.includes("/pulltransactions/")) {
						pullQueries.push(url);
						return new Response("unavailable", { status: 503 });
					}
					if (url.includes("/mpesa/stkpushquery/v1/query")) {
						const { CheckoutRequestID } = z
							.object({ CheckoutRequestID: z.string() })
							.parse(JSON.parse(String(init?.body)));
						queried.push(CheckoutRequestID);
						return Response.json({
							ResponseCode: "0",
							ResponseDescription: "Accepted",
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

		const boot = async (active: boolean, shortCode = SHORT_CODE) => {
			if (active) stubDarajaCollectEnv(shortCode);
			else vi.stubEnv("DARAJA_PASS_KEY", undefined);
			const client = new Redis({ host, port, lazyConnect: true });
			await client.connect();
			clients.push(client);
			// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				appName: "inactive-callbacks",
				baseURL: BASE_URL,
				database: () => h.db.adapter,
				redis: ioRedisAdapter({ client: client as never }),
				trustedIpHeaders: ["x-real-ip"],
				telemetry: { enabled: false },
			} as never) as Payment<SenlyOptions>;
			const context = await senly.$context;
			expect(context.paymentRegistry.has("DARAJA")).toBe(active);
			return { senly, context };
		};

		const callbackJobs = async (
			context: PaymentContext,
			intentId: string,
			states: ("waiting" | "active" | "delayed" | "prioritized")[],
		) => {
			const queue = context.internalQueues?.payment;
			if (!queue) throw new Error("the instance started no payment queue");
			// SAFETY: the payment queue holds only PaymentJobData jobs.
			const jobs = (await queue.getJobs(states)) as (
				| Job<PaymentJobData>
				| undefined
			)[];
			return jobs.filter(
				(job): job is Job<PaymentJobData> =>
					job?.data.type === "callback" &&
					stripPrefix(job.data.data.payment_intent_id) ===
						stripPrefix(intentId),
			);
		};

		const settleHeldCallbacks = async (
			context: PaymentContext,
			intentId: string,
		) => {
			for (const job of await callbackJobs(context, intentId, ["delayed"])) {
				await job.promote();
			}
			await vi.waitFor(
				async () => {
					expect((await h.intentOf(intentId)).status).toBe(
						PaymentIntentStatus.SUCCEEDED,
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
		};

		const callbacksDrained = (context: PaymentContext, intentId: string) =>
			vi.waitFor(
				async () => {
					expect(
						await callbackJobs(context, intentId, [
							"waiting",
							"active",
							"delayed",
							"prioritized",
						]),
					).toEqual([]);
				},
				{ timeout: 30_000, interval: 100 },
			);

		const post = (
			senly: Payment<SenlyOptions>,
			url: string,
			body:
				| ReturnType<typeof stkCallbackBody>
				| ReturnType<typeof c2bConfirmation>
				| ReturnType<typeof transactionStatusResult>,
		) =>
			senly.handler(
				new Request(url, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": SAFARICOM_IP,
					},
					body: JSON.stringify(body),
				}),
			);

		const promptedIntent = async (checkoutRequestId: string) => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
			return id;
		};

		const loggedCallbacks = async (where: Record<string, string>) =>
			(await h.db.select("provider_callbacks", where)).length;

		const tokenQuery = (intentId: string) =>
			`t=${encodeURIComponent(signCallbackToken(intentId, TOKEN_SECRET, new Date()))}`;

		const settledAttempts = async (intentId: string) =>
			(await h.attemptsOf(intentId)).filter(
				(attempt) => attempt.status === "SUCCEEDED",
			).length;

		const replayJob = (
			intentId: string,
			checkoutRequestId: string,
			receipt: string,
		) => {
			const body = JSON.stringify(
				stkCallbackBody(checkoutRequestId, 0, PHONE, receipt),
			);
			// SAFETY: the replay processor reads only id and data from the job.
			return {
				id: `replay-${checkoutRequestId}`,
				data: {
					sealed: sealCallbackIntake(
						{
							method: "POST",
							path: `payment_intents/callback?${tokenQuery(intentId)}`,
							headers: {
								"content-type": "application/json",
								"content-length": String(Buffer.byteLength(body)),
								"user-agent": null,
							},
							body,
							source_ip: SAFARICOM_IP,
							received_at: Date.now(),
						},
						SECRET,
					),
					size: Buffer.byteLength(body),
				},
			} as Job<CallbackIntakeJobData>;
		};

		test("a provider that never ran answers 404 on its callback paths, and a replayed intake callback retries until a build with the provider active mounts the path, then settles once", async () => {
			const { senly, context } = await boot(false);
			const statuses = [
				(await post(senly, STK_URL, stkCallbackBody("ws_CO_RET_1", 0, PHONE)))
					.status,
				(await post(senly, C2B_URL, c2bConfirmation("RKTRET0001"))).status,
			];
			const logged = await loggedCallbacks({
				provider: "DARAJA",
			});

			await closeRunningSenly();
			stubDarajaCollectEnv(SHORT_CODE);
			const id = await promptedIntent("ws_CO_RET_1");
			const job = replayJob(id, "ws_CO_RET_1", "TKARET0001");
			const unmounted = await replayCallbackIntake(context)(job).then(
				() => null,
				(cause: unknown) => cause,
			);

			expect({
				statuses,
				logged,
				unmounted: {
					unrecoverable: isUnrecoverableError(unmounted),
					message: unmounted instanceof Error ? unmounted.message : null,
				},
				intent: (await h.intentOf(id)).status,
			}).toEqual({
				statuses: [404, 404],
				logged: 0,
				unmounted: {
					unrecoverable: false,
					message: expect.stringContaining("answered 404"),
				},
				intent: PaymentIntentStatus.PROCESSING,
			});

			const active = await boot(true);
			const replay = replayCallbackIntake(active.context);

			expect(await replay(job)).toEqual({ status: 200 });
			await settleHeldCallbacks(active.context, id);
			const settled = await h.intentRow(id);
			expect(await replay(job)).toEqual({ status: 200 });
			await callbacksDrained(active.context, id);
			expect({
				intent: await h.intentRow(id),
				succeeded: await settledAttempts(id),
				queried,
			}).toEqual({ intent: settled, succeeded: 1, queried: ["ws_CO_RET_1"] });
		});

		test.each([
			{
				name: "a signed",
				signed: true,
				checkout: "ws_CO_RET_2",
				receipt: "TKARET0002",
			},
			{
				name: "an unsigned",
				signed: false,
				checkout: "ws_CO_RET_3",
				receipt: "TKARET0003",
			},
		])(
			"a provider with stored payments keeps its STK and C2B callback paths while inactive, and $name STK success is logged, stays unsettled with no provider query, then settles once after a restart with the provider active",
			async ({ signed, checkout, receipt }) => {
				if (!signed) vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", undefined);
				const id = await promptedIntent(checkout);
				const inactive = await boot(false);
				const stk = stkCallbackBody(checkout, 0, PHONE, receipt);
				const stkUrl = signed ? `${STK_URL}?${tokenQuery(id)}` : STK_URL;

				const stkStatuses = [
					(await post(inactive.senly, stkUrl, stk)).status,
					(await post(inactive.senly, stkUrl, stk)).status,
				];
				const c2bStatus = (
					await post(inactive.senly, C2B_URL, c2bConfirmation(`R${receipt}`))
				).status;
				await vi.waitFor(
					async () => {
						expect(
							await callbackJobs(inactive.context, id, ["delayed"]),
						).toHaveLength(1);
					},
					{ timeout: 30_000, interval: 100 },
				);

				expect({
					stkStatuses,
					c2bMounted: c2bStatus !== 404,
					stkLogged: await loggedCallbacks({
						receipt_number: receipt,
					}),
					intent: (await h.intentOf(id)).status,
					queried,
				}).toEqual({
					stkStatuses: [200, 200],
					c2bMounted: true,
					stkLogged: 2,
					intent: PaymentIntentStatus.PROCESSING,
					queried: [],
				});

				await closeRunningSenly();
				const active = await boot(true);
				await settleHeldCallbacks(active.context, id);
				const redelivered = (await post(active.senly, stkUrl, stk)).status;
				await callbacksDrained(active.context, id);

				expect({
					redelivered,
					succeeded: await settledAttempts(id),
					stkEvents: (
						await h.db.select("provider_event_records", {
							payment_intent_id: stripPrefix(id),
						})
					).length,
					queried,
				}).toEqual({
					redelivered: 200,
					succeeded: 1,
					stkEvents: 1,
					queried: [checkout],
				});
			},
		);

		test("a paybill notice that arrives while the pass key is missing is acknowledged with its log row and receipt stored, a repeated notice stores nothing more, and a development restart with the pass key but no status initiator still credits nothing without a server check", async () => {
			vi.stubEnv("NODE_ENV", "development");
			await promptedIntent("ws_CO_HELD_1");
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTHELD001"),
				BillRefNumber: customer.account_reference!,
			};
			const heldJob = (context: PaymentContext) =>
				context.internalQueues!.payment.getJob("c2b-held-RKTHELD001");
			const stored = async () => ({
				receipts: (
					await h.db.select("payment_receipts", {
						provider_transaction_id: "RKTHELD001",
					})
				).map((receipt) => ({
					amount: Number(receipt.amount),
					credited: receipt.payment_intent_id !== null,
				})),
				logged: (
					await h.db.select("provider_callbacks", {
						receipt_number: "RKTHELD001",
					})
				)
					.map((row) => row.outcome)
					.sort(),
				balance: Number(
					(
						await h.db.select("customer_balances", {
							customer_id: customerId,
							currency: "KES",
						})
					)[0]?.balance ?? 0,
				),
				credits: (
					await h.db.select("customer_balance_transactions", {
						customer_id: customerId,
					})
				).length,
			});

			const inactive = await boot(false);
			const statuses = [
				(await post(inactive.senly, C2B_URL, notice)).status,
				(await post(inactive.senly, C2B_URL, notice)).status,
			];
			expect({ statuses, ...(await stored()) }).toEqual({
				statuses: [200, 200],
				receipts: [{ amount: 1000, credited: false }],
				logged: ["duplicate", "received"],
				balance: 0,
				credits: 0,
			});
			await vi.waitFor(
				async () => {
					expect(await (await heldJob(inactive.context))?.getState()).toBe(
						"delayed",
					);
				},
				{ timeout: 30_000, interval: 100 },
			);

			await closeRunningSenly();
			const active = await boot(true);
			await (await heldJob(active.context))!.promote();
			await vi.waitFor(
				async () => {
					expect(await (await heldJob(active.context))?.getState()).toBe(
						"completed",
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const settled = (await heldJob(active.context))?.returnvalue;
			const redelivered = (await post(active.senly, C2B_URL, notice)).status;

			expect({ settled, redelivered, ...(await stored()) }).toEqual({
				settled: "unmatched",
				redelivered: 200,
				receipts: [{ amount: 1000, credited: false }],
				logged: ["duplicate", "duplicate", "unmatched"],
				balance: 0,
				credits: 0,
			});
		});

		const heldJobOf = (context: PaymentContext, transId: string) =>
			context.internalQueues!.payment.getJob(`c2b-held-${transId}`);

		const jobState = async (context: PaymentContext, jobId: string) =>
			(await context.internalQueues!.payment.getJob(jobId))?.getState() ?? null;

		const holdNotices = async (
			notices: ReturnType<typeof c2bConfirmation>[],
		) => {
			const inactive = await boot(false);
			const statuses: number[] = [];
			for (const notice of notices) {
				statuses.push((await post(inactive.senly, C2B_URL, notice)).status);
			}
			await vi.waitFor(
				async () => {
					expect(
						await jobState(inactive.context, `c2b-held-${notices[0]!.TransID}`),
					).toBe("delayed");
				},
				{ timeout: 30_000, interval: 100 },
			);
			return { inactive, statuses };
		};

		const settleAfterRestart = async (transId: string, shortCode?: string) => {
			await closeRunningSenly();
			const active = await boot(true, shortCode);
			await (await heldJobOf(active.context, transId))!.promote();
			await vi.waitFor(
				async () => {
					expect(await jobState(active.context, `c2b-held-${transId}`)).toBe(
						"completed",
					);
				},
				{ timeout: 30_000, interval: 100 },
			);
			return {
				active,
				settled: (await heldJobOf(active.context, transId))?.returnvalue,
			};
		};

		const logRows = async (transId: string) =>
			(await h.db.select("provider_callbacks", { receipt_number: transId }))
				.map((row) => `${row.outcome}:${row.outcome_code ?? ""}`)
				.sort();

		const receiptReason = async (transId: string) => {
			const [receipt] = await h.db.select("payment_receipts", {
				provider_transaction_id: transId,
			});
			const payload = z
				.object({
					verification: z.object({ reason: z.string() }).nullish(),
				})
				.parse(receipt?.raw_payload ?? {});
			return {
				credited: receipt ? receipt.payment_intent_id !== null : null,
				reason: payload.verification?.reason ?? null,
			};
		};

		const enableTransactionStatus = () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "primary-credential");
		};

		test("a held paybill notice from the last two days settles through Pull once M-PESA is active with Pull configured", async () => {
			const notice = {
				...c2bConfirmation("RKTPULL001"),
				TransTime: formatDarajaTimestamp(Date.now()),
			};
			await holdNotices([notice]);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254708374149");

			const { settled } = await settleAfterRestart("RKTPULL001");
			await vi.waitFor(
				() => {
					expect(pullQueries.length).toBeGreaterThan(0);
				},
				{ timeout: 30_000, interval: 100 },
			);

			expect({
				settled,
				logged: await logRows("RKTPULL001"),
				receipt: await receiptReason("RKTPULL001"),
			}).toEqual({
				settled: "verifying",
				logged: ["received:provider_inactive"],
				receipt: { credited: false, reason: "provider_inactive" },
			});
		});

		test("a held paybill notice older than the Pull lookback queues a Transaction Status query instead of Pull", async () => {
			await holdNotices([c2bConfirmation("RKTOLD0001")]);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254708374149");
			enableTransactionStatus();

			const { active, settled } = await settleAfterRestart("RKTOLD0001");

			expect({
				settled,
				status: await jobState(
					active.context,
					"c2b-status-verify-RKTOLD0001-1",
				),
				pull: await jobState(active.context, "c2b-verify-RKTOLD0001-0"),
			}).toEqual({ settled: "verifying", status: "delayed", pull: null });
		});

		test("a held paybill notice older than the Pull lookback with no Transaction Status credentials stays unmatched as verification_unavailable", async () => {
			await holdNotices([c2bConfirmation("RKTOLD0002")]);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254708374149");

			const { active, settled } = await settleAfterRestart("RKTOLD0002");

			expect({
				settled,
				pull: await jobState(active.context, "c2b-verify-RKTOLD0002-0"),
				logged: await logRows("RKTOLD0002"),
				receipt: await receiptReason("RKTOLD0002"),
			}).toEqual({
				settled: "unmatched",
				pull: null,
				logged: ["unmatched:verification_unavailable"],
				receipt: { credited: false, reason: "verification_unavailable" },
			});
		});

		test("a held paybill notice queues a Transaction Status query once M-PESA is active without Pull", async () => {
			await holdNotices([
				{
					...c2bConfirmation("RKTSTAT001"),
					TransTime: formatDarajaTimestamp(Date.now()),
				},
			]);
			enableTransactionStatus();

			const { active, settled } = await settleAfterRestart("RKTSTAT001");

			expect({
				settled,
				status: await jobState(
					active.context,
					"c2b-status-verify-RKTSTAT001-1",
				),
				receipt: await receiptReason("RKTSTAT001"),
			}).toEqual({
				settled: "verifying",
				status: "delayed",
				receipt: { credited: false, reason: "provider_inactive" },
			});
		});

		test("a held paybill notice credits exactly once after M-PESA turns active and a Transaction Status Result confirms it", async () => {
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			await holdNotices([
				{
					...c2bConfirmation("RKTSTAT002"),
					BillRefNumber: customer.account_reference!,
					TransTime: formatDarajaTimestamp(Date.now()),
				},
			]);
			enableTransactionStatus();

			const { active, settled } = await settleAfterRestart("RKTSTAT002");
			const job = await active.context.internalQueues!.payment.getJob(
				"c2b-status-verify-RKTSTAT002-1",
			);
			if (job?.data.type !== "c2b_transaction_status_verification") {
				throw new Error("no Transaction Status job was queued");
			}
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: "oc_held_02",
						ConversationID: "AG_held_02",
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				active.context.options.redis,
				{ transaction_id: "RKTSTAT002" },
				{
					signal: AbortSignal.timeout(5_000),
					c2bConfirmation: job.data.data.confirmation,
				},
			);
			const result = transactionStatusResult("oc_held_02", "RKTSTAT002");
			const statuses = [
				(await post(active.senly, STK_URL, result)).status,
				(await post(active.senly, STK_URL, result)).status,
			];

			expect({
				settled,
				statuses,
				credited: (
					await h.db.select("payment_receipts", {
						provider_transaction_id: "RKTSTAT002",
					})
				).map((receipt) => receipt.payment_intent_id !== null),
				balance: Number(
					(
						await h.db.select("customer_balances", {
							customer_id: customerId,
							currency: "KES",
						})
					)[0]?.balance ?? 0,
				),
				credits: (
					await h.db.select("customer_balance_transactions", {
						customer_id: customerId,
					})
				).length,
			}).toEqual({
				settled: "verifying",
				statuses: [200, 200],
				credited: [true],
				balance: 1000,
				credits: 1,
			});
		});

		test("the worker puts a held paybill notice back to wait while M-PESA is still inactive", async () => {
			const { inactive } = await holdNotices([c2bConfirmation("RKTWAIT001")]);
			const job = (await heldJobOf(inactive.context, "RKTWAIT001"))!;
			await job.promote();

			await vi.waitFor(
				async () => {
					const current = await heldJobOf(inactive.context, "RKTWAIT001");
					expect({
						processed: current?.processedOn !== undefined,
						state: await current?.getState(),
					}).toEqual({ processed: true, state: "delayed" });
				},
				{ timeout: 30_000, interval: 100 },
			);
			expect(await receiptReason("RKTWAIT001")).toEqual({
				credited: false,
				reason: "provider_inactive",
			});
		});

		test("a second held notice with the same TransID and a different amount is refused as conflicting and the payment never settles", async () => {
			vi.stubEnv("NODE_ENV", "development");
			const customer = await h.createCustomer();
			const first = {
				...c2bConfirmation("RKTCONF001"),
				BillRefNumber: customer.account_reference!,
			};
			const { statuses } = await holdNotices([
				first,
				{ ...first, TransAmount: "99" },
			]);
			const held = {
				logged: await logRows("RKTCONF001"),
				receipt: await receiptReason("RKTCONF001"),
			};

			const { settled } = await settleAfterRestart("RKTCONF001");

			expect({
				statuses,
				held,
				settled,
				receipt: await receiptReason("RKTCONF001"),
				balance: Number(
					(await h.db.select("customers", { id: stripPrefix(customer.id) }))[0]!
						.balance,
				),
			}).toEqual({
				statuses: [200, 200],
				held: {
					logged: [
						"received:provider_inactive",
						"refused:conflicting_confirmations",
					],
					receipt: { credited: false, reason: "conflicting_confirmations" },
				},
				settled: "duplicate",
				receipt: { credited: false, reason: "conflicting_confirmations" },
				balance: 0,
			});
		});

		test("a paybill notice that arrives with no business short code set is held, and settling checks it against the short code set later", async () => {
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", undefined);
			const { statuses } = await holdNotices([c2bConfirmation("RKTCODE001")]);
			const held = await logRows("RKTCODE001");

			const { settled } = await settleAfterRestart("RKTCODE001", "600999");

			expect({
				statuses,
				held,
				settled,
				logged: await logRows("RKTCODE001"),
				receipt: await receiptReason("RKTCODE001"),
			}).toEqual({
				statuses: [200],
				held: ["received:provider_inactive"],
				settled: "unmatched",
				logged: ["refused:short_code_mismatch"],
				receipt: { credited: false, reason: "provider_inactive" },
			});
		});

		test("a notice repeated while inactive for a receipt already verified from Pull with a differently spelled payer is a duplicate and leaves the receipt creditable", async () => {
			const active = await boot(true);
			// SAFETY: recoverPulledC2BTransaction and the C2B settle path read only ctx.context.
			const pulled = await recoverPulledC2BTransaction(
				{ context: active.context } as GenericEndpointContext,
				{
					transaction_id: "RKTPULLV01",
					trx_date: "2026-11-20 09:00:00",
					transaction_at: null,
					msisdn: "2547******149",
					transaction_type: "Pay Bill",
					bill_ref_number: "inv-retired",
					amount: 1000,
				},
			);
			const before = await receiptReason("RKTPULLV01");
			await closeRunningSenly();

			const inactive = await boot(false);
			const status = (
				await post(inactive.senly, C2B_URL, c2bConfirmation("RKTPULLV01"))
			).status;

			expect({
				pulled,
				before,
				status,
				logged: await logRows("RKTPULLV01"),
				receipt: await receiptReason("RKTPULLV01"),
			}).toEqual({
				pulled: "unmatched",
				before: { credited: false, reason: null },
				status: 200,
				logged: ["duplicate:"],
				receipt: { credited: false, reason: null },
			});
		});
	},
);
