import { formatDarajaTimestamp } from "@senly/provider/daraja/protocol";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { senlySchema } from "@/core/db/schema";
import {
	latestProviderBalance,
	requestProviderBalance,
} from "@/core/payments/account-balance";
import { configuredCallbacks } from "@/core/payments/inbound/configured";
import type { PaymentContext } from "@/core/types/context";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import {
	MIGRATED_ENGINES,
	type MigratedDatabase,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { partialFake } from "@/test-support/partial-fake";

const requestSchema = z.object({
	ResultURL: z.url(),
	QueueTimeOutURL: z.url(),
	Initiator: z.string(),
});
type Query = z.infer<typeof requestSchema>;
const ids = {
	OriginatorConversationID: "515-5258085-1",
	ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
};
const report = {
	accounts: [{ name: "Utility Account", currency: "KES", available: 150000 }],
};
const empty = { accounts: [], read_at: null };

describe.each(MIGRATED_ENGINES)(
	"Daraja balance acknowledgements on %s",
	(engine) => {
		let db: MigratedDatabase;
		let ctx: PaymentContext;
		let shortcode = 600000;
		beforeAll(async () => {
			db = await startMigratedDatabase(engine, senlySchema);
		}, 180000);
		afterAll(async () => {
			await db?.teardown();
		});
		afterEach(async () => {
			await ctx?.paymentRegistry.configured?.shutdown();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		});

		async function merchant(app: "primary" | "b2c" = "primary") {
			const env = {
				...darajaFixtureEnv(),
				DARAJA_BUSINESS_SHORT_CODE: String(shortcode++),
				...(app === "b2c" && {
					DARAJA_INITIATOR_NAME: undefined,
					DARAJA_SECURITY_CREDENTIAL: undefined,
					DARAJA_B2C_INITIATOR_NAME: "payout",
					DARAJA_B2C_SECURITY_CREDENTIAL: "test-payout-credential",
				}),
			};
			const secret = "local-balance-integration-store-secret";
			const completed = Number(formatDarajaTimestamp(Date.now() - 1000));
			let query: Query | undefined;
			let beforeAck: (() => Promise<void>) | undefined;
			vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
				if (init.method === "GET")
					return Response.json({ access_token: "fixture", expires_in: 3600 });
				if (!url.endsWith("/mpesa/accountbalance/v1/query"))
					throw new Error("Unexpected payment request");
				query = requestSchema.parse(JSON.parse(String(init.body)));
				await beforeAck?.();
				return Response.json({
					ResponseCode: "0",
					ResponseDescription: "Accepted",
					...ids,
				});
			});
			async function connect() {
				const paymentRegistry = await createDarajaRegistry(env);
				ctx = partialFake<PaymentContext>({
					paymentRegistry,
					adapter: db.adapter,
					internalAdapter: createInternalAdapter(db.adapter, {
						instanceSecret: secret,
						paymentRegistry: () => paymentRegistry,
					}),
					options: {
						trustedIpHeaders: ["x-real-ip"],
						rateLimit: { enabled: false },
					},
					logger: { warn() {} },
					secret,
				});
			}
			await connect();
			async function restart() {
				await ctx.paymentRegistry.configured?.shutdown();
				await connect();
			}
			async function post(url: string, body: string) {
				const registry = ctx.paymentRegistry.configured;
				if (!registry) throw new Error("Missing configured registry");
				const response = await configuredCallbacks(registry)(
					ctx,
					new Request(url, {
						method: "POST",
						headers: {
							"x-real-ip": "203.0.113.8",
							"content-type": "application/json",
						},
						body,
					}),
				);
				return response?.status;
			}
			function sent() {
				if (!query) throw new Error("Missing Daraja balance query");
				return query;
			}
			function deliver(overrides: Partial<typeof ids> = {}) {
				return post(
					sent().ResultURL,
					JSON.stringify({
						Result: {
							ResultType: 0,
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							...ids,
							...overrides,
							TransactionID: "QBL0000000",
							ResultParameters: {
								ResultParameter: [
									{
										Key: "AccountBalance",
										Value: "Utility Account|KES|1500.00|1500.00|0.00|0.00",
									},
									{ Key: "BOCompletedTime", Value: completed },
								],
							},
						},
					}),
				);
			}
			function request(hook?: () => Promise<void>) {
				beforeAck = hook;
				return requestProviderBalance(ctx, "daraja");
			}
			return {
				request,
				sent,
				deliver,
				post,
				restart,
				latest: () => latestProviderBalance(ctx, "daraja"),
			};
		}
		test.each(["primary", "b2c"] as const)(
			"returns both identifiers issued for the %s app",
			async (app) => {
				const balance = await merchant(app);
				const ack = await balance.request();
				expect(balance.sent().Initiator).toBe(
					app === "primary" ? "test-initiator" : "payout",
				);
				expect(ack).toMatchObject({
					originator_conversation_id: ids.OriginatorConversationID,
					conversation_id: ids.ConversationID,
				});
				expect(await balance.deliver()).toBe(200);
				expect(await balance.latest()).toMatchObject(report);
			},
		);
		test.each([
			{ OriginatorConversationID: "unissued" },
			{ ConversationID: "AG_other" },
		])(
			"ignores mismatched %o through replay and still accepts the matching report",
			async (wrong) => {
				const balance = await merchant();
				await balance.request();
				expect(await balance.deliver(wrong)).toBe(200);
				expect(await balance.latest()).toMatchObject(empty);
				await balance.restart();
				expect(await balance.deliver(wrong)).toBe(200);
				expect(await balance.latest()).toMatchObject(empty);
				expect(await balance.deliver()).toBe(200);
				expect(await balance.latest()).toMatchObject(report);
			},
		);
		test("a retry with the same provider IDs cannot confirm a report whose reply was lost", async () => {
			const balance = await merchant();
			await expect(
				balance.request(async () => {
					throw new Error("socket hang up");
				}),
			).rejects.toMatchObject({ errorCode: "PAYMENT_NETWORK_UNAVAILABLE" });
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(empty);
			await balance.restart();
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(empty);
			await balance.request();
			expect(await balance.latest()).toMatchObject(empty);
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(report);
		});
		test("a failed acknowledgement write leaves an early callback unconfirmed after restart", async () => {
			const balance = await merchant();
			const failure = new Error("cannot store the acknowledgement");
			await expect(
				balance.request(async () => {
					expect(await balance.deliver()).toBe(200);
					vi.spyOn(
						ctx.internalAdapter,
						"createProviderEventRecord",
					).mockRejectedValueOnce(failure);
				}),
			).rejects.toThrow(failure.message);
			await balance.restart();
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(empty);
		});
		test("publishes a callback received before the reply only once the IDs are confirmed", async () => {
			const balance = await merchant();
			let pending: Awaited<ReturnType<typeof balance.latest>> | undefined;
			await balance.request(async () => {
				await balance.deliver();
				pending = await balance.latest();
			});
			expect(pending).toMatchObject(empty);
			await balance.restart();
			expect(await balance.latest()).toMatchObject(report);
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(report);
		});
		test("a timeout for an issued or unknown ID cannot publish or consume a report", async () => {
			const balance = await merchant("b2c");
			await balance.request();
			for (const id of ["unknown", ids.OriginatorConversationID]) {
				expect(
					await balance.post(
						balance.sent().QueueTimeOutURL,
						JSON.stringify({
							OriginatorConversationID: id,
							ResultDesc: "The service request timed out",
						}),
					),
				).toBe(200);
				expect(await balance.latest()).toMatchObject(empty);
			}
			expect(await balance.deliver()).toBe(200);
			expect(await balance.latest()).toMatchObject(report);
		});
	},
);
