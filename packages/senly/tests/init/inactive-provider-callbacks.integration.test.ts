import { setDefaultTimeout } from "bun:test";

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
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { sealCallbackIntake } from "@/core/providers/daraja/callback-replay";
import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import {
	issueTransactionStatusQuery,
	protectC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import { formatDarajaTimestamp } from "@/core/providers/daraja/time";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { UNRESOLVABLE_NETWORK_DELAY_MS } from "@/core/queue/constant";
import { LEGACY_CONVERSION_MARKER_KEY } from "@/core/queue/convert-legacy-jobs";
import {
	enqueueHeldC2BConfirmation,
	receiptVerifyJobId,
} from "@/core/queue/queues/jobs";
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
const SETTLE_WAIT = { timeout: 5_000, interval: 100 };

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

const transactionStatusResult = (
	transId: string,
	originator = `oc_${transId}`,
) => ({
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
		const statusQueries: string[] = [];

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
			statusQueries.length = 0;
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_SECRET", SECRET);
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
					if (url.includes("/mpesa/transactionstatus/v1/query")) {
						const { TransactionID } = z
							.object({ TransactionID: z.string() })
							.parse(JSON.parse(String(init?.body)));
						statusQueries.push(TransactionID);
						return Response.json({
							OriginatorConversationID: `oc_${TransactionID}`,
							ConversationID: `AG_${TransactionID}`,
							ResponseCode: "0",
							ResponseDescription: "Accept the service request successfully.",
						});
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
				version: "2026-11-26",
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
			await vi.waitFor(async () => {
				expect((await h.intentOf(intentId)).status).toBe(
					PaymentIntentStatus.SUCCEEDED,
				);
			}, SETTLE_WAIT);
		};

		const callbacksDrained = (context: PaymentContext, intentId: string) =>
			vi.waitFor(async () => {
				expect(
					await callbackJobs(context, intentId, [
						"waiting",
						"active",
						"delayed",
						"prioritized",
					]),
				).toEqual([]);
			}, SETTLE_WAIT);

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
			await callbacksDrained(active.context, id);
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
				await vi.waitFor(async () => {
					expect(
						await callbackJobs(inactive.context, id, ["delayed"]),
					).toHaveLength(1);
				}, SETTLE_WAIT);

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

		const heldJobOf = async (context: PaymentContext, transId: string) => {
			const [receipt] = await h.db.select("payment_receipts", {
				provider_transaction_id: transId,
			});
			if (!receipt) throw new Error(`no receipt is stored for ${transId}`);
			// SAFETY: the payment queue holds only PaymentJobData jobs.
			const job = (await context.internalQueues!.payment.getJob(
				receiptVerifyJobId(String(receipt.id)),
			)) as Job<PaymentJobData> | undefined;
			if (!job) throw new Error(`no receipt check is queued for ${transId}`);
			return job;
		};

		const checkOf = async (job: Job<PaymentJobData>) => ({
			state: await job.getState(),
			attempt:
				job.data.type === "receipt_verify" ? job.data.data.attempt : null,
			delay: Math.round(job.delay / 1_000) * 1_000,
		});

		const runHeldCheck = async (context: PaymentContext, transId: string) => {
			const held = await heldJobOf(context, transId);
			const ranBefore = held.processedOn ?? 0;
			await held.promote();
			await vi.waitFor(async () => {
				const current = await heldJobOf(context, transId);
				expect(current.processedOn ?? 0).toBeGreaterThan(ranBefore);
				expect(["delayed", "completed", "failed"]).toContain(
					await current.getState(),
				);
			}, SETTLE_WAIT);
			return checkOf(await heldJobOf(context, transId));
		};

		const holdNotices = async (
			notices: ReturnType<typeof c2bConfirmation>[],
		) => {
			const inactive = await boot(false);
			const statuses: number[] = [];
			for (const notice of notices) {
				statuses.push((await post(inactive.senly, C2B_URL, notice)).status);
			}
			await heldJobOf(inactive.context, notices[0]!.TransID);
			await vi.waitFor(async () => {
				const held = await heldJobOf(inactive.context, notices[0]!.TransID);
				expect({
					processed: held.processedOn !== undefined,
					state: await held.getState(),
				}).toEqual({ processed: true, state: "delayed" });
			}, SETTLE_WAIT);
			return { inactive, statuses };
		};

		const restart = async (shortCode?: string) => {
			await closeRunningSenly();
			return boot(true, shortCode);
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
				.parse(receipt?.raw ?? {});
			return {
				credited: receipt ? receipt.payment_intent_id !== null : null,
				reason: payload.verification?.reason ?? null,
			};
		};

		const enableTransactionStatus = () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "primary-credential");
		};

		test("a paybill notice that arrives while the pass key is missing is acknowledged with its log row and receipt stored, a repeated notice stores nothing more, and a development restart with the pass key but no status initiator still credits nothing without a server check", async () => {
			vi.stubEnv("NODE_ENV", "development");
			await promptedIntent("ws_CO_HELD_1");
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTHELD001"),
				BillRefNumber: customer.account_reference!,
			};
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

			const { statuses } = await holdNotices([notice, notice]);
			expect({ statuses, ...(await stored()) }).toEqual({
				statuses: [200, 200],
				receipts: [{ amount: 1000, credited: false }],
				logged: ["duplicate", "received"],
				balance: 0,
				credits: 0,
			});

			const active = await restart();
			const check = await runHeldCheck(active.context, "RKTHELD001");
			const redelivered = (await post(active.senly, C2B_URL, notice)).status;

			expect({
				check,
				statusQueries,
				redelivered,
				...(await stored()),
			}).toEqual({
				check: { state: "delayed", attempt: 1, delay: 30_000 },
				statusQueries: [],
				redelivered: 200,
				receipts: [{ amount: 1000, credited: false }],
				logged: ["duplicate", "duplicate", "received"],
				balance: 0,
				credits: 0,
			});
		});

		test("the worker puts a held paybill notice back to wait while M-PESA is still inactive", async () => {
			const { inactive } = await holdNotices([c2bConfirmation("RKTWAIT001")]);

			expect({
				check: await runHeldCheck(inactive.context, "RKTWAIT001"),
				statusQueries,
				receipt: await receiptReason("RKTWAIT001"),
			}).toEqual({
				check: {
					state: "delayed",
					attempt: 0,
					delay: UNRESOLVABLE_NETWORK_DELAY_MS,
				},
				statusQueries: [],
				receipt: { credited: false, reason: "provider_inactive" },
			});
		});

		test.each([
			{ pull: false, transId: "RKTSTAT001", delay: 30_000 },
			{ pull: true, transId: "RKTOLD0001", delay: 120_000 },
		])(
			"a held paybill notice sends one Transaction Status query once M-PESA is active and waits for the Result (Pull configured: $pull)",
			async ({ pull, transId, delay }) => {
				await holdNotices([c2bConfirmation(transId)]);
				if (pull) vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254708374149");
				enableTransactionStatus();

				const active = await restart();

				expect({
					check: await runHeldCheck(active.context, transId),
					statusQueries,
					logged: await logRows(transId),
					receipt: await receiptReason(transId),
				}).toEqual({
					check: { state: "delayed", attempt: 1, delay },
					statusQueries: [transId],
					logged: ["received:provider_inactive"],
					receipt: { credited: false, reason: "provider_inactive" },
				});
			},
		);

		test("a held paybill notice with Pull configured and no Transaction Status initiator sends no query and stays uncredited", async () => {
			await holdNotices([
				{
					...c2bConfirmation("RKTPULL001"),
					TransTime: formatDarajaTimestamp(Date.now()),
				},
			]);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254708374149");

			const active = await restart();

			expect({
				check: await runHeldCheck(active.context, "RKTPULL001"),
				statusQueries,
				logged: await logRows("RKTPULL001"),
				receipt: await receiptReason("RKTPULL001"),
			}).toEqual({
				check: { state: "delayed", attempt: 1, delay: 120_000 },
				statusQueries: [],
				logged: ["received:provider_inactive"],
				receipt: { credited: false, reason: "provider_inactive" },
			});
		});

		const creditsOf = async (customerId: string, transId: string) => ({
			credited: (
				await h.db.select("payment_receipts", {
					provider_transaction_id: transId,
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
		});

		const confirmWhileNoticeRepeats = async (
			senly: Payment<SenlyOptions>,
			notice: ReturnType<typeof c2bConfirmation>,
		) =>
			(
				await Promise.all([
					post(senly, STK_URL, transactionStatusResult(notice.TransID)),
					post(senly, C2B_URL, notice),
					post(senly, STK_URL, transactionStatusResult(notice.TransID)),
				])
			).map((response) => response.status);

		test("a held paybill notice to a customer account credits the balance exactly once after M-PESA turns active and a Transaction Status Result confirms it, even when the Result and a repeated notice race", async () => {
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTSTAT002"),
				BillRefNumber: customer.account_reference!,
				TransTime: formatDarajaTimestamp(Date.now()),
			};
			await holdNotices([notice]);
			enableTransactionStatus();

			const active = await restart();
			const queried = await runHeldCheck(active.context, "RKTSTAT002");
			const statuses = await confirmWhileNoticeRepeats(active.senly, notice);
			const rechecked = await runHeldCheck(active.context, "RKTSTAT002");

			expect({
				queried,
				statuses,
				rechecked,
				statusQueries,
				...(await creditsOf(customerId, "RKTSTAT002")),
			}).toEqual({
				queried: { state: "delayed", attempt: 1, delay: 30_000 },
				statuses: [200, 200, 200],
				rechecked: expect.objectContaining({ state: "completed" }),
				statusQueries: ["RKTSTAT002"],
				credited: [true],
				balance: 1000,
				credits: 1,
			});
		});

		test("a paybill notice to a customer account while M-PESA is active credits the balance exactly once after a Transaction Status Result confirms it, even when the Result and a repeated notice race", async () => {
			enableTransactionStatus();
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTLIVE001"),
				BillRefNumber: customer.account_reference!,
				TransTime: formatDarajaTimestamp(Date.now()),
			};

			const active = await boot(true);
			const received = (await post(active.senly, C2B_URL, notice)).status;
			const unconfirmed = await creditsOf(customerId, "RKTLIVE001");
			const queried = await runHeldCheck(active.context, "RKTLIVE001");
			const statuses = await confirmWhileNoticeRepeats(active.senly, notice);
			const rechecked = await runHeldCheck(active.context, "RKTLIVE001");

			expect({
				received,
				unconfirmed,
				queried,
				statuses,
				rechecked,
				statusQueries,
				...(await creditsOf(customerId, "RKTLIVE001")),
			}).toEqual({
				received: 200,
				unconfirmed: { credited: [false], balance: 0, credits: 0 },
				queried: { state: "delayed", attempt: 2, delay: 150_000 },
				statuses: [200, 200, 200],
				rechecked: expect.objectContaining({ state: "completed" }),
				statusQueries: ["RKTLIVE001"],
				credited: [true],
				balance: 1000,
				credits: 1,
			});
		});

		test("a paybill receipt whose untagged Transaction Status Result was logged before the deploy still sends a tagged query on its next check and credits the balance once", async () => {
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTUNTAG01"),
				BillRefNumber: customer.account_reference!,
				TransTime: formatDarajaTimestamp(Date.now()),
			};
			await holdNotices([notice]);
			enableTransactionStatus();

			const active = await restart();
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: "oc_untagged_01",
						ConversationID: "AG_untagged_01",
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				active.context.options.redis,
				{ transaction_id: "RKTUNTAG01" },
				{ signal: AbortSignal.timeout(5_000) },
			);
			const untagged = (
				await post(
					active.senly,
					STK_URL,
					transactionStatusResult("RKTUNTAG01", "oc_untagged_01"),
				)
			).status;
			const beforeCheck = await creditsOf(customerId, "RKTUNTAG01");
			const queried = await runHeldCheck(active.context, "RKTUNTAG01");
			const tagged = (
				await post(active.senly, STK_URL, transactionStatusResult("RKTUNTAG01"))
			).status;
			const rechecked = await runHeldCheck(active.context, "RKTUNTAG01");

			expect({
				untagged,
				beforeCheck,
				queried,
				tagged,
				rechecked,
				statusQueries,
				...(await creditsOf(customerId, "RKTUNTAG01")),
			}).toEqual({
				untagged: 200,
				beforeCheck: { credited: [false], balance: 0, credits: 0 },
				queried: { state: "delayed", attempt: 1, delay: 30_000 },
				tagged: 200,
				rechecked: expect.objectContaining({ state: "completed" }),
				statusQueries: ["RKTUNTAG01"],
				credited: [true],
				balance: 1000,
				credits: 1,
			});
		});

		test("a held paybill job left by an older build is converted at startup, and a tagged Transaction Status Result credits the balance once", async () => {
			enableTransactionStatus();
			const customer = await h.createCustomer();
			const customerId = stripPrefix(customer.id);
			const notice = {
				...c2bConfirmation("RKTLEGACY1"),
				BillRefNumber: customer.account_reference!,
				TransTime: formatDarajaTimestamp(Date.now()),
			};
			const before = await boot(true);
			await enqueueHeldC2BConfirmation(before.context.internalQueues!, {
				transaction_id: "RKTLEGACY1",
				confirmation: protectC2BConfirmation(notice, SECRET),
			});
			const upgradeRedis = new Redis({ host, port });
			clients.push(upgradeRedis);
			await upgradeRedis.del(LEGACY_CONVERSION_MARKER_KEY);

			const active = await restart();
			const queried = await runHeldCheck(active.context, "RKTLEGACY1");
			const result = (
				await post(active.senly, STK_URL, transactionStatusResult("RKTLEGACY1"))
			).status;
			const rechecked = await runHeldCheck(active.context, "RKTLEGACY1");

			expect({
				legacy: await active.context.internalQueues!.payment.getJob(
					"c2b-held-RKTLEGACY1",
				),
				queried,
				result,
				rechecked,
				statusQueries,
				...(await creditsOf(customerId, "RKTLEGACY1")),
			}).toEqual({
				legacy: undefined,
				queried: { state: "delayed", attempt: 1, delay: 30_000 },
				result: 200,
				rechecked: expect.objectContaining({ state: "completed" }),
				statusQueries: ["RKTLEGACY1"],
				credited: [true],
				balance: 1000,
				credits: 1,
			});
		});

		test("a second held notice with the same TransID and a different amount is refused as conflicting, keeps its conflicting_confirmations marker and never settles, even after a Transaction Status Result confirms the first", async () => {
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

			enableTransactionStatus();

			const active = await restart();
			const queried = await runHeldCheck(active.context, "RKTCONF001");
			const resultStatus = (
				await post(active.senly, STK_URL, transactionStatusResult("RKTCONF001"))
			).status;
			const rechecked = await runHeldCheck(active.context, "RKTCONF001");

			expect({
				statuses,
				held,
				queried,
				resultStatus,
				rechecked,
				statusQueries,
				receipt: await receiptReason("RKTCONF001"),
				balance: Number(
					(
						await h.db.select("customer_balances", {
							customer_id: stripPrefix(customer.id),
							currency: "KES",
						})
					)[0]?.balance ?? 0,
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
				queried: { state: "delayed", attempt: 1, delay: 30_000 },
				resultStatus: 200,
				rechecked: { state: "delayed", attempt: 2, delay: 150_000 },
				statusQueries: ["RKTCONF001", "RKTCONF001"],
				receipt: { credited: false, reason: "conflicting_confirmations" },
				balance: 0,
			});
		});

		test("a paybill notice that arrives with no business short code set is held, and stays uncredited after a restart that sets a short code", async () => {
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", undefined);
			const { statuses } = await holdNotices([c2bConfirmation("RKTCODE001")]);
			const held = await logRows("RKTCODE001");

			const active = await restart("600999");

			expect({
				statuses,
				held,
				check: await runHeldCheck(active.context, "RKTCODE001"),
				logged: await logRows("RKTCODE001"),
				receipt: await receiptReason("RKTCODE001"),
			}).toEqual({
				statuses: [200],
				held: ["received:provider_inactive"],
				check: { state: "delayed", attempt: 1, delay: 30_000 },
				logged: ["received:provider_inactive"],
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
