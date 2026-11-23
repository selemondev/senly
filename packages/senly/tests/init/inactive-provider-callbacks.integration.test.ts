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

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { sealCallbackIntake } from "@/core/providers/daraja/callback-replay";
import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { PaymentContext } from "@/core/types/context";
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

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"callback paths of an inactive M-PESA provider on %s",
	(engine) => {
		setDefaultTimeout(90_000);
		let h: StkHarness;
		let host: string;
		let port: number;
		const clients: Redis[] = [];
		const queried: string[] = [];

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
			queried.length = 0;
			vi.stubEnv("NODE_ENV", "test");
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

		const boot = async (active: boolean) => {
			if (active) stubDarajaCollectEnv(SHORT_CODE);
			else vi.stubEnv("DARAJA_PASS_KEY", undefined);
			const client = new Redis({ host, port, lazyConnect: true });
			await client.connect();
			clients.push(client);
			// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				appName: "inactive-callbacks",
				baseURL: BASE_URL,
				secret: SECRET,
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
				| ReturnType<typeof c2bConfirmation>,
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

		test("a paybill notice that arrives while the pass key is missing is acknowledged with its log row and receipt stored, a repeated notice stores nothing more, and a restart with the pass key credits it once", async () => {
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
					amount: receipt.amount,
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
					(await h.db.select("customers", { id: customerId }))[0]!.balance,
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
				settled: "recovered",
				redelivered: 200,
				receipts: [{ amount: 1000, credited: true }],
				logged: ["duplicate", "duplicate", "processed"],
				balance: 1000,
				credits: 1,
			});
		});
	},
);
