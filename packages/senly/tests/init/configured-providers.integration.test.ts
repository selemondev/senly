import { setDefaultTimeout } from "bun:test";
import { createHmac } from "node:crypto";

import { createHttpCheckoutTransport } from "@senly/billing-core";
import type {
	PayoutInput,
	QueryInput,
	QueryResult,
	RefundInput,
	StartResult,
} from "@senly/provider";
import {
	definePaymentProvider,
	defineProviderError,
	env,
	type PaymentProvider,
} from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { paystack } from "@senly/provider/paystack";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { toSchemaIR } from "@senly/schema/engine";
import { CollectionMethod, Discount, DiscountDuration } from "@senly/shared";
import { Redis } from "ioredis";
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

import { toCallError } from "@/core/api";
import { buildOpenApiDocument } from "@/core/api/openapi/generate";
import { runWithEndpointContext } from "@/core/context/endpoint-context";
import { checkProviderNetworks } from "@/core/context/init";
import { creditBalance } from "@/core/customer-balance";
import { createSenly } from "@/core/init";
import { removePayer } from "@/core/payments/payer-identifier";
import { sweepStalePayouts } from "@/core/payouts/status";
import { cloudflare, createTunnelPlugin } from "@/core/plugins/tunnel";
import { runningRelays } from "@/core/plugins/tunnel/connectors";
import { describeProviders } from "@/core/providers/catalog";
import { inspectProviders } from "@/core/providers/load";
import {
	attemptCheckJobId,
	payoutCheckJobId,
	receiptVerifyJobId,
	refundCheckJobId,
} from "@/core/queue/queues/jobs";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import {
	handlePayoutCheck,
	handlePayoutSend,
} from "@/core/queue/workers/neutral-payouts";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import {
	handleRefundCheck,
	handleRefundSend,
} from "@/core/queue/workers/neutral-refunds";
import { closeRunningSenly } from "@/core/runtime/instance";
import { openSecret } from "@/core/security/secret-box";
import type { SenlyOptions } from "@/core/types/init";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { buy, checkout } from "@/test-support/hosted-checkout";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

import {
	KEY,
	type RelayWorker,
	startWorker,
	until,
} from "../plugins/tunnel/relay-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
describe.skipIf(skip !== null)("explicit provider registrations", () => {
	setDefaultTimeout(60000);
	let database: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	const closed: string[] = [];
	const opened: string[] = [];
	const shop = definePaymentProvider({
		id: "shop",
		name: "Example shop",
		version: 1,
		config: {
			account: env.required("SHOP_ACCOUNT"),
			key: env.secret("SHOP_KEY"),
		},
		methods: {
			card: {
				type: "card",
				name: "Card",
				flow: "HOSTED",
				currencies: ["KES", "USD"],
			},
			bank: { type: "bank", name: "Bank", flow: "HOSTED", currencies: ["KES"] },
		},
		callbacks: {
			back: { type: "return", path: "/return", method: "GET" },
			event: { type: "event", path: "/event", method: "POST" },
			validate: { type: "validation", path: "/check", method: "POST" },
		},
		create({ config, key, mode }) {
			opened.push(key);
			if (config.key !== "test-key-12345")
				throw new Error("Unexpected credentials");
			return {
				account: config.account,
				shutdown() {
					closed.push(key);
				},
				collect: {
					async send() {
						throw new Error("A quote cannot charge the customer");
					},
					async query() {
						return { status: "pending" };
					},
				},
				callbacks: {
					event: {
						verify: async ({ headers }) => headers.get("x-verified") === "yes",
						handle: async ({ body }) => ({
							eventId: "event-1",
							response: new Response("received", { status: 202 }),
							facts: [
								{ type: "attempt_hint" as const, providerReference: "txn-1" },
							],
							evidence: new TextDecoder().decode(body),
						}),
					},
					validate: {
						verify: async ({ headers }) => headers.get("x-verified") === "yes",
						handle: async () => new Response("allowed"),
					},
					back: {
						handle: async () => new Response(mode),
					},
				},
			};
		},
	});
	beforeAll(async () => {
		[database, redis] = await Promise.all([
			createTestDatabase(),
			createTestRedis(),
		]);
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
	}, 180000);
	afterAll(async () => {
		client?.disconnect();
		await Promise.allSettled([database?.teardown(), redis?.teardown()]);
	});
	beforeEach(async () => {
		await database.reset();
		opened.length = 0;
		closed.length = 0;
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_STUDIO", "1");
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		stubDarajaCollectEnv();
		vi.stubEnv("SHOP_ACCOUNT", "store-one");
		vi.stubEnv("SHOP_KEY", "test-key-12345");
	});
	let stopRelay: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await stopRelay?.();
		stopRelay = undefined;
		await closeRunningSenly();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	const start = (
		providers: Record<string, PaymentProvider>,
		mode?: "test" | "live",
		plugins: SenlyOptions["plugins"] = [],
		baseURL = "https://merchant.example",
	) =>
		createSenly<SenlyOptions>({
			version: DEFAULT_VERSION,
			baseURL,
			basePath: "/billing",
			trustSocketAddress: true,
			database: () => database.adapter,
			redis: ioRedisAdapter({ client }),
			providers,
			plugins,
			...(mode && { mode }),
			telemetry: { enabled: false },
		});

	it("isolates discovery and shutdown across concurrent instances", async () => {
		const first = start({ alpha: shop() });
		const second = start({ beta: shop() });
		const [one, two] = await Promise.all([first.$context, second.$context]);
		expect(
			describeProviders(one.paymentRegistry.catalog).map((p) => p.key),
		).toEqual(["alpha"]);
		expect(
			describeProviders(two.paymentRegistry.catalog).map((p) => p.key),
		).toEqual(["beta"]);
		expect(describeProviders()).toEqual([]);
		expect(closed).toEqual([]);
		const active = () => describeProviders().map((p) => p.key);
		await Promise.all(
			[one, two].map(async (context, index) =>
				runWithEndpointContext({ context }, async () => {
					await Promise.resolve();
					const expected = index === 0 ? "alpha" : "beta";
					expect(active()).toEqual([expected]);
					await runWithEndpointContext(
						{ context: index === 0 ? two : one },
						async () => {
							expect(active()).toEqual([index === 0 ? "beta" : "alpha"]);
						},
					);
					expect(active()).toEqual([expected]);
				}),
			),
		);
		expect(active()).toEqual([]);
		await second.close();
		expect(closed).toEqual(["beta"]);
		expect(one.paymentRegistry.configured?.sources[0]?.registration).toBe(
			"alpha",
		);
		await first.close();
		expect(closed.sort()).toEqual(["alpha", "beta"]);
	});

	it("keeps phone registrations local to each billing instance", async () => {
		vi.stubEnv(
			"DARAJA_CALLBACK_TOKEN_SECRET",
			"test-only-secret-for-two-registrations",
		);
		const first = start({ mobile: daraja() });
		await first.$context;
		const second = start({ another: daraja() });
		await second.$context;
		const customer = await first.customers.create({
			first_name: "Test",
			last_name: "Customer",
			email: "local-registration@example.com",
		});
		const method = await first.paymentMethods.create({
			customer_id: customer.id,
			phone_number: "+254712345678",
		});
		expect(method.provider).toBe("mobile");
		const saved = await first.paymentMethods.retrieve({ id: method.id });
		expect(saved.provider).toBe("mobile");
	});

	const behindRelay = async (
		providers: Record<string, PaymentProvider>,
		respond: (url: string, init: RequestInit) => Promise<Response>,
	) => {
		const localFetch = fetch;
		vi.stubGlobal("fetch", respond);
		const hostname = "hooks.example.test";
		const workerName = "checkout-integration";
		vi.stubEnv("SENLY_STUDIO", undefined);
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", hostname);
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID", "local-account");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_TOKEN", "local-token");
		let worker: RelayWorker | undefined;
		const tunnel = createTunnelPlugin({
			async provision({ callbacks }) {
				worker = await startWorker({ callbacks });
				return {
					url: worker.url.origin,
					hostname,
					workerName,
					relayKey: KEY,
					uploaded: true,
					record: "migrated",
					route: "created",
				};
			},
		});
		const responses: number[] = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				const response = await billing.handler(request, {
					remoteAddress: "127.0.0.1",
				});
				responses.push(response.status);
				return response;
			},
		});
		stopRelay = async () => {
			const relays = runningRelays();
			await relays.get(workerName)?.stop();
			relays.delete(workerName);
			await server.stop(true);
			await worker?.dispose();
		};
		const billing: ReturnType<typeof start> = start(
			providers,
			"test",
			[tunnel],
			server.url.origin,
		);
		await billing.$context;
		const deliver = async (request: Request, ip: string) => {
			const url = new URL(request.url);
			expect(url.origin).toBe("https://" + hostname);
			if (!worker) throw new Error("Missing local Worker");
			const headers = new Headers(request.headers);
			headers.set("cf-connecting-ip", ip);
			return localFetch(new URL(url.pathname + url.search, worker.url), {
				method: request.method,
				headers,
				body: await request.arrayBuffer(),
			});
		};
		const delivered = async (count: number) => {
			await until(() => responses.length >= count);
			expect(responses).toEqual(Array(count).fill(200));
		};
		return { billing, deliver, delivered };
	};

	const purchase = async (
		flow: "HOSTED" | "POPUP" = "HOSTED",
		currency: "KES" | "JPY" = "KES",
		alias = "merchant",
		refund?: {
			send(input: RefundInput): Promise<StartResult>;
			query(input: QueryInput): Promise<QueryResult>;
		},
	) => {
		let sends = 0;
		let activeReference = "";
		let referenceOnly = false;
		let result: "started" | "unknown" | "refused" = "started";
		let outcome: "pending" | "wrong" | "paid" | "failed" | "outage" = "pending";
		const seen: string[] = [];
		const gateway = definePaymentProvider({
			id: "store",
			name: "Store",
			errors: defineProviderError("store", {
				declined: {
					code: "STORE_REFUND_DECLINED",
					message: "The store declined this refund.",
					action: "Check the original payment.",
					match: { refund: ["declined"] },
				},
			}),
			version: 1,
			config: {},
			methods: {
				card: { type: "card", name: "Card", flow, currencies: ["KES", "JPY"] },
			},
			callbacks: { event: { type: "event", path: "/event", method: "POST" } },
			create() {
				return {
					account: "merchant-1",
					refund,
					callbacks: {
						event: {
							verify: async ({ headers }) =>
								headers.get("x-verified") === "yes",
							handle: async ({ headers }) =>
								headers.has("refund-reference")
									? {
											eventId: headers.get("refund-event") ?? "refunded",
											reference: headers.get("refund-reference"),
											facts: headers.has("refund-hint")
												? [
														{
															type: "refund_hint" as const,
															providerReference: "return-1",
														},
													]
												: [],
											evidence: "refund-confirmed",
											response: new Response(null, { status: 202 }),
										}
									: {
											eventId: "paid-1",
											reference: referenceOnly ? activeReference : null,
											facts: referenceOnly
												? []
												: [
														{
															type: "attempt_hint" as const,
															providerReference: "ref1",
														},
													],
											evidence: "signed-proof",
											response: new Response(null, { status: 202 }),
										},
						},
					},
					collect: {
						async send({ reference }) {
							activeReference = reference;
							sends++;
							if (result === "unknown") throw new Error("socket closed");
							if (result === "refused")
								return { type: "refused", providerCode: "declined" };
							return {
								type: "started",
								providerReference: "ref1",
								evidence: "send-proof",
								nextAction:
									flow === "HOSTED"
										? { type: "redirect", url: "https://checkout.example/pay" }
										: { type: "popup", accessCode: "private-code" },
							};
						},
						async query({ reference, evidence }) {
							seen.push(...(evidence ?? []));
							if (outcome === "outage") throw new Error("offline");
							if (outcome === "pending") return { status: "pending" };
							const proof = {
								reference,
								providerReference: "ref1",
								channel: "card",
								account: "merchant-1",
								money: { amount: outcome === "wrong" ? 700 : 702, currency },
							};
							if (outcome === "failed")
								return { ...proof, status: "failed", providerCode: "declined" };
							return {
								...proof,
								status: "succeeded",
								transactionId: "receipt-1",
								occurredAt: new Date(),
							};
						},
					},
				};
			},
		});
		return {
			...(await buy(start({ [alias]: gateway() }), alias, currency)),
			gateway,
			seen,
			byReference: () => {
				referenceOnly = true;
			},
			sends: () => sends,
			sendAs: (value: "started" | "unknown" | "refused") => {
				result = value;
			},
			queryAs: (value: "wrong" | "paid" | "failed" | "outage") => {
				outcome = value;
			},
		};
	};

	const paidOrder = async (refund?: Parameters<typeof purchase>[3]) => {
		const p = await purchase("HOSTED", "JPY", "merchant", refund);
		await p.pay();
		p.queryAs("paid");
		await p.check();
		return { ...(await refundsFor(p)), gateway: p.gateway };
	};

	const refundsFor = async (
		p: Pick<Awaited<ReturnType<typeof buy>>, "billing" | "ctx" | "id">,
	) => {
		const payment_intent_id = (
			await p.billing.checkout.sessions.retrieve({ id: p.id })
		).payment_intent_id!;
		const { billing, ctx } = p;
		const deps = {
			context: ctx,
			adapter: ctx.adapter,
			internalAdapter: ctx.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		} as const;
		return {
			billing,
			ctx,
			payment_intent_id,
			create: (amount?: number) =>
				billing.refunds.create(
					{ payment_intent_id, amount },
					{ idempotencyKey: crypto.randomUUID() },
				),
			send: (refund_id: string) => handleRefundSend({ refund_id }, deps),
			check: (refund_id: string, attempt = 0) =>
				handleRefundCheck({ refund_id, attempt }, deps),
		};
	};
	it.each(["default", "provider"] as const)(
		"settles Paystack through the relay once with %s checkout",
		async (experience) => {
			const key = "sk_test_relay_checkout";
			vi.stubEnv("PAYSTACK_SECRET_KEY", key);
			vi.stubEnv("PAYSTACK_INTEGRATION_ID", "123");
			vi.stubEnv("PAYSTACK_WEBHOOK_SECRET", "");
			vi.stubEnv("PAYSTACK_CALLBACK_URL", "https://shop.example/return");
			const initialized: unknown[] = [];
			let reference = "";
			let metadata = {};
			let verified = false;
			const authorizationURL = "https://checkout.paystack.com/test-session";
			const relay = await behindRelay(
				{ shop: paystack({ checkout: { experience } }) },
				async (url, init) => {
					if (url === "https://api.paystack.co/transaction/initialize") {
						const body = JSON.parse(String(init.body));
						initialized.push(body);
						reference = body.reference;
						metadata = JSON.parse(body.metadata);
						return Response.json({
							status: true,
							data: { reference, authorization_url: authorizationURL },
						});
					}
					if (url === "https://api.paystack.co/transaction/verify/" + reference)
						return Response.json({
							status: true,
							data: {
								domain: "test",
								integration: 123,
								id: 31415,
								reference,
								metadata,
								channel: experience === "provider" ? "mobile_money" : "card",
								amount: 702,
								currency: "KES",
								status: verified ? "success" : "pending",
								paid_at: new Date().toISOString(),
							},
						});
					throw new Error("Unexpected request");
				},
			);
			const order = await buy(relay.billing, "shop", "KES");
			const { options } = await order.buyer.options();
			expect(options.map((option: { label: string }) => option.label)).toEqual(
				experience === "provider" ? ["Paystack"] : ["Card", "Mobile money"],
			);
			const card = { type: "card", name: "Card" };
			const mobile = { type: "mobile_money", name: "Mobile money" };
			expect(
				options.map((option: { provider: unknown }) => option.provider),
			).toEqual(
				(experience === "provider" ? [[card, mobile]] : [[card], [mobile]]).map(
					(methods) => ({ id: "paystack", name: "Paystack", methods }),
				),
			);
			for (let i = 0; i < 2; i++)
				expect(await order.pay()).toMatchObject({
					status: "pending",
					next_action: { type: "redirect", url: authorizationURL },
				});
			expect(initialized).toEqual([
				{
					reference,
					email: "pay@example.test",
					amount: "702",
					currency: "KES",
					channels:
						experience === "provider" ? ["card", "mobile_money"] : ["card"],
					callback_url: "https://shop.example/return",
					metadata: expect.any(String),
				},
			]);
			const webhook =
				order.ctx.paymentRegistry.activation!.providers[0]!.callbacks![0]!.url;
			const body = JSON.stringify({
				event: "charge.success",
				data: {
					domain: "test",
					integration: 123,
					reference,
					id: 31415,
					metadata,
				},
			});
			const signature = createHmac("sha512", key).update(body).digest("hex");
			const notify = (payload: string, signed = signature) =>
				relay.deliver(
					new Request(webhook, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-paystack-signature": signed,
						},
						body: payload,
					}),
					"203.0.113.5",
				);
			expect((await notify(body + " ")).status).toBe(403);
			const unrelated = JSON.stringify({
				event: "customer.create",
				data: { domain: "test", integration: 123 },
			});
			expect(
				(
					await notify(
						unrelated,
						createHmac("sha512", key).update(unrelated).digest("hex"),
					)
				).status,
			).toBe(200);
			expect(
				(await database.pool.query("select id from provider_event_records"))
					.rowCount,
			).toBe(0);
			for (let i = 0; i < 2; i++) expect((await notify(body)).status).toBe(200);
			expect(
				(
					await database.pool.query(
						"select id from provider_event_records where provider='shop'",
					)
				).rowCount,
			).toBe(1);
			await order.check();
			expect(
				(await database.pool.query("select id from payment_receipts")).rowCount,
			).toBe(0);
			verified = true;
			await Promise.all([order.check(), order.check()]);
			expect(
				(await order.billing.checkout.sessions.retrieve({ id: order.id }))
					.status,
			).toBe("COMPLETE");
			expect(
				(
					await database.pool.query(
						"select provider_transaction_id, amount::int, currency from payment_receipts",
					)
				).rows,
			).toEqual([
				{ provider_transaction_id: "31415", amount: 702, currency: "KES" },
			]);
			expect(
				(
					await database.pool.query(
						"select amount::int,currency,provider from ledger_entries where account='PROVIDER_CLEARING'",
					)
				).rows,
			).toEqual([{ provider: "shop", amount: 702, currency: "KES" }]);
			expect(initialized).toHaveLength(1);
		},
	);

	it.each(["processing", "failed"] as const)(
		"recovers a lost Paystack refund response after %s through a verified settlement",
		async (initial) => {
			const key = "sk_test_merchant";
			vi.stubEnv("PAYSTACK_SECRET_KEY", key);
			vi.stubEnv("PAYSTACK_INTEGRATION_ID", "123");
			vi.stubEnv("PAYSTACK_WEBHOOK_SECRET", "");
			vi.stubEnv("PAYSTACK_CALLBACK_URL", "");
			const sends: unknown[] = [];
			let payment = "";
			let metadata = "";
			let reference = "";
			let processed = false;
			let unavailable = false;
			vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
				const api = "https://api.paystack.co";
				if (url === api + "/transaction/initialize") {
					const body = JSON.parse(String(init.body));
					payment = body.reference;
					metadata = body.metadata;
					return Response.json({
						status: true,
						data: {
							reference: payment,
							authorization_url: "https://checkout.paystack.com/pay",
						},
					});
				}
				if (url === api + "/transaction/verify/" + payment)
					return Response.json({
						status: true,
						data: {
							id: 3245,
							reference: payment,
							metadata,
							domain: "test",
							integration: 123,
							channel: "card",
							currency: "KES",
							amount: 702,
							status: "success",
							paid_at: new Date().toISOString(),
						},
					});
				if (url === api + "/refund" && init.method === "POST") {
					const body = JSON.parse(String(init.body));
					sends.push(body);
					reference = body.reference;
					throw new Error("Lost acknowledgement");
				}
				if (url === api + "/refund?reference=" + reference && unavailable)
					return new Response(null, { status: 503 });
				if (url === api + "/refund?reference=" + reference)
					return Response.json({
						status: true,
						data: [
							{
								id: 678,
								reference,
								domain: "test",
								integration: 123,
								transaction: 3245,
								currency: "KES",
								amount: 321,
								status: processed ? "processed" : initial,
								createdAt: new Date().toISOString(),
							},
						],
					});
				throw new Error("Unexpected Paystack request");
			});
			const p = await buy(
				start({ shop: paystack({ channel: "card" }) }),
				"shop",
				"KES",
			);
			await p.pay();
			await p.check();
			const order = await refundsFor(p);
			const { id } = await order.create(321);
			await order.billing.refunds.process({ id });
			await Promise.all([order.send(id), order.send(id)]);
			expect(sends).toEqual([
				{
					transaction: "3245",
					currency: "KES",
					amount: 321,
					reference: expect.any(String),
				},
			]);
			const url = order.ctx.paymentRegistry.configured!.callbacks[0]!.url;
			const notify = (event: string) => {
				const body = JSON.stringify({
					event,
					data: { refund_reference: reference },
				});
				return order.billing.handler(
					new Request(url, {
						method: "POST",
						body,
						headers: {
							"x-paystack-signature": createHmac("sha512", key)
								.update(body)
								.digest("hex"),
						},
					}),
				);
			};
			expect(
				(
					await notify(
						initial === "failed" ? "refund.failed" : "refund.processed",
					)
				).status,
			).toBe(200);
			await order.check(id);
			const first = await order.billing.refunds.retrieve({ id });
			if (initial === "failed") {
				expect(first).toMatchObject({
					status: "FAILED",
					provider_reference: reference,
				});
			} else expect(first.status).toBe("PROCESSING");
			processed = true;
			expect((await notify("refund.processed")).status).toBe(200);
			if (initial === "failed") {
				const queues = order.ctx.internalQueues!;
				const job = await queues.payment.getJob(refundCheckJobId(id));
				if (job?.data.type !== "refund_check")
					throw new Error("Missing Paystack refund check");
				await job.remove();
				unavailable = true;
				expect(
					await handleRefundCheck(job.data.data, {
						context: order.ctx,
						adapter: order.ctx.adapter,
						internalAdapter: order.ctx.internalAdapter,
						queues,
						apiVersion: DEFAULT_VERSION,
					}),
				).toMatchObject({ status: "unavailable" });
				const retry = await queues.payment.getJob(refundCheckJobId(id));
				expect(retry?.data).toMatchObject({
					type: "refund_check",
					data: { refund_id: id, attempt: 1 },
				});
				expect(await retry?.getState()).toBe("delayed");
				unavailable = false;
				expect((await order.billing.refunds.retrieve({ id })).status).toBe(
					"FAILED",
				);
			}
			await Promise.all([order.check(id), order.check(id)]);
			expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
				status: "SUCCEEDED",
				provider: "shop",
				provider_receipt: "678",
				provider_reference: reference,
				amount: 321,
				currency: "KES",
			});
			expect(sends).toHaveLength(1);
			expect(
				(
					await database.pool.query(
						"select id from events where type='refund.succeeded'",
					)
				).rowCount,
			).toBe(1);
		},
	);

	it("refunds the original transaction once in its currency and accounts for the remaining amount", async () => {
		const sent: RefundInput[] = [];
		const order = await paidOrder({
			async send(input) {
				sent.push(input);
				return { type: "started", providerReference: "return-1" };
			},
			async query({ reference }) {
				return {
					status: "succeeded",
					reference,
					providerReference: "return-1",
					account: "merchant-1",
					money: { amount: 321, currency: "JPY" },
					transactionId: "refund-proof",
					originalTransactionId: "receipt-1",
					occurredAt: new Date(),
				};
			},
		});
		const { id } = await order.create(321);
		await order.billing.refunds.process({ id });
		await Promise.all([order.send(id), order.send(id)]);
		expect(sent).toMatchObject([
			{
				originalTransactionId: "receipt-1",
				money: { amount: 321, currency: "JPY" },
			},
		]);
		await Promise.all([order.check(id), order.check(id)]);
		expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
			status: "SUCCEEDED",
			provider: "merchant",
			provider_receipt: "refund-proof",
		});
		expect(
			(
				await database.pool.query(
					"select count(*)::int as count from events where type='refund.succeeded'",
				)
			).rows,
		).toEqual([{ count: 1 }]);
		expect(
			(
				await database.pool.query(
					"select amount::int,currency,provider from ledger_entries where account='PROVIDER_CLEARING' and amount=321",
				)
			).rows,
		).toEqual([{ amount: 321, currency: "JPY", provider: "merchant" }]);
		expect((await order.create()).amount).toBe(381);
	});
	it("rejects a refund before reserving funds when the original provider only collects", async () => {
		const order = await paidOrder();
		await expect(order.create(321)).rejects.toMatchObject({
			errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
		});
		expect((await database.pool.query("select id from refunds")).rowCount).toBe(
			0,
		);
	});
	it("checks a lost refund acknowledgement without resending and resolves a mismatched original only with fresh proof", async () => {
		const sent: RefundInput[] = [];
		const order = await paidOrder({
			async send(input) {
				sent.push(input);
				throw new Error("connection lost");
			},
			async query({ reference, evidence }) {
				return {
					status: "succeeded",
					reference,
					providerReference: "return-1",
					account: "merchant-1",
					money: { amount: 702, currency: "JPY" },
					transactionId: "refund-proof",
					originalTransactionId: evidence?.includes("refund-confirmed")
						? "receipt-1"
						: "other",
					occurredAt: new Date(),
				};
			},
		});
		const { id } = await order.create();
		await order.billing.refunds.process({ id });
		await order.send(id);
		await order.send(id);
		await order.check(id);
		expect(sent).toHaveLength(1);
		expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
			status: "PROCESSING",
			review_reason: "payment_mismatch",
		});
		await expect(order.billing.refunds.cancel({ id })).rejects.toMatchObject({
			errorCode: "REFUND_ALREADY_PROCESSING",
		});
		await expect(order.create()).rejects.toMatchObject({
			errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
		});
		const url = order.ctx.paymentRegistry.configured!.callbacks[0]!.url;
		const notify = () =>
			order.billing.handler(
				new Request(url, {
					method: "POST",
					headers: {
						"x-verified": "yes",
						"refund-reference": sent[0]!.reference,
					},
					body: "approved",
				}),
			);
		expect((await notify()).status).toBe(202);
		expect(
			(await order.ctx.internalQueues!.payment.getJob(refundCheckJobId(id)))
				?.data.type,
		).toBe("refund_check");
		await order.check(id);
		expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
			status: "SUCCEEDED",
			review_reason: null,
		});
		expect((await notify()).status).toBe(202);
		expect(sent).toHaveLength(1);
	});
	it("retries only a known unsent refund with the same key and isolates a later attempt after failure", async () => {
		const sent: RefundInput[] = [];
		const order = await paidOrder({
			async send(input) {
				sent.push(input);
				if (sent.length === 1)
					return { type: "not_sent", reason: "request_not_sent" };
				return {
					type: "started",
					providerReference: "return-" + sent.length,
					evidence: "private-ack",
				};
			},
			async query({ reference, providerReference, evidence }) {
				if (!evidence?.includes("private-ack")) return { status: "pending" };
				const proof = {
					reference,
					providerReference: providerReference!,
					account: "merchant-1",
					money: { amount: 702, currency: "JPY" as const },
					originalTransactionId: "receipt-1",
				};
				if (sent.length === 2)
					return { ...proof, status: "failed", providerCode: "declined" };
				return {
					...proof,
					status: "succeeded",
					transactionId: "replacement",
					occurredAt: new Date(),
				};
			},
		});
		const { id } = await order.create();
		await order.billing.refunds.process({ id });
		await order.send(id);
		await order.send(id);
		expect(sent[0]).toEqual(sent[1]);
		await order.check(id);
		const failed = await order.billing.refunds.retrieve({ id });
		expect(failed).toMatchObject({
			status: "FAILED",
			last_error: { code: "STORE_REFUND_DECLINED" },
		});
		expect(JSON.stringify(failed)).not.toContain("configured_refund");
		expect(JSON.stringify(failed)).not.toContain("private-ack");
		await order.billing.refunds.process({ id });
		await order.send(id);
		expect(sent[2]!.reference).not.toBe(sent[1]!.reference);
		await order.check(id);
		expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
			status: "SUCCEEDED",
			provider_receipt: "replacement",
			last_error: null,
		});
	});
	it("holds a refund when checks run out and never sends a second request", async () => {
		const send = vi.fn(async () => ({ type: "outcome_unknown" as const }));
		const order = await paidOrder({
			send,
			async query() {
				return { status: "not_found" };
			},
		});
		const { id } = await order.create();
		await order.billing.refunds.process({ id });
		await order.send(id);
		await order.check(id, 23);
		await order.send(id);
		expect(await order.billing.refunds.retrieve({ id })).toMatchObject({
			status: "PROCESSING",
			review_reason: "refund_checks_exhausted",
		});
		expect(send).toHaveBeenCalledTimes(1);
	});
	it("holds a second partial refund when a provider reuses the first receipt", async () => {
		let sends = 0;
		const order = await paidOrder({
			async send() {
				return { type: "started", providerReference: "return-" + ++sends };
			},
			async query({ reference, providerReference }) {
				return {
					status: "succeeded",
					reference,
					providerReference: providerReference!,
					account: "merchant-1",
					money: { amount: 351, currency: "JPY" },
					transactionId: "same-refund-receipt",
					originalTransactionId: "receipt-1",
					occurredAt: new Date(),
				};
			},
		});
		const refund = async () => {
			const { id } = await order.create(351);
			await order.billing.refunds.process({ id });
			await order.send(id);
			await order.check(id);
			return order.billing.refunds.retrieve({ id });
		};
		expect(await refund()).toMatchObject({ status: "SUCCEEDED" });
		expect(await refund()).toMatchObject({
			status: "PROCESSING",
			review_reason: "refund_receipt_conflict",
		});
		expect(
			(
				await database.pool.query(
					"select count(*)::int as count from ledger_entries where account='PROVIDER_CLEARING' and amount=351",
				)
			).rows,
		).toEqual([{ count: 1 }]);
	});
	it("does not resend an acknowledged refund when the send columns are reset", async () => {
		const send = vi.fn(async () => ({
			type: "started" as const,
			providerReference: "return-ack",
		}));
		const order = await paidOrder({
			send,
			async query() {
				return { status: "pending" };
			},
		});
		const { id } = await order.create(321);
		await order.billing.refunds.process({ id });
		await order.send(id);
		expect(send).toHaveBeenCalledTimes(1);
		await database.pool.query(
			"update refunds set send_status='not_sent', sent_at=null, provider_reference=null",
		);
		await order.send(id);
		expect(send).toHaveBeenCalledTimes(1);
	});
	it("refuses a contradictory not-sent row before dispatching a refund", async () => {
		const send = vi.fn(async () => ({ type: "outcome_unknown" as const }));
		const order = await paidOrder({
			send,
			async query() {
				return { status: "pending" };
			},
		});
		const { id } = await order.create(321);
		await order.billing.refunds.process({ id });
		await database.pool.query("update refunds set sent_at=current_timestamp");
		await order.send(id);
		expect(send).not.toHaveBeenCalled();
	});
	it("refuses an altered refund before asking the provider to send", async () => {
		const send = vi.fn(async () => ({ type: "outcome_unknown" as const }));
		const order = await paidOrder({
			send,
			async query() {
				return { status: "pending" };
			},
		});
		const { id } = await order.create(321);
		await order.billing.refunds.process({ id });
		await database.pool.query("update refunds set amount=322");
		await expect(order.send(id)).rejects.toMatchObject({
			errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
		});
		expect(send).not.toHaveBeenCalled();
	});
	it("uses a signed refund hint after restart without repeating a transfer", async () => {
		let active = "";
		const send = vi.fn(async (input: RefundInput) => {
			active = input.reference;
			return { type: "started" as const, providerReference: "return-1" };
		});
		const order = await paidOrder({
			send,
			async query({ reference, evidence }) {
				if (!evidence?.includes("refund-confirmed"))
					return { status: "pending" };
				return {
					status: "succeeded",
					reference,
					providerReference: "return-1",
					account: "merchant-1",
					money: { amount: 702, currency: "JPY" },
					transactionId: "after-restart",
					originalTransactionId: "receipt-1",
					occurredAt: new Date(),
				};
			},
		});
		const { id } = await order.create();
		await order.billing.refunds.process({ id });
		await order.send(id);
		await closeRunningSenly();
		const resumed = start({
			merchant: order.gateway({ checkout: { experience: "provider" } }),
		});
		const context = await resumed.$context;
		const url = context.paymentRegistry.configured!.callbacks[0]!.url;
		expect(
			(
				await resumed.handler(
					new Request(url, {
						method: "POST",
						headers: {
							"x-verified": "yes",
							"refund-reference": active,
							"refund-hint": "yes",
						},
						body: "approved",
					}),
				)
			).status,
		).toBe(202);
		expect(
			(await context.internalQueues!.payment.getJob(refundCheckJobId(id)))?.data
				.type,
		).toBe("refund_check");
		const deps = {
			context,
			adapter: context.adapter,
			internalAdapter: context.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		} as const;
		await handleRefundSend({ refund_id: id }, deps);
		await handleRefundCheck({ refund_id: id, attempt: 0 }, deps);
		expect(await resumed.refunds.retrieve({ id })).toMatchObject({
			status: "SUCCEEDED",
			provider_receipt: "after-restart",
		});
		expect(send).toHaveBeenCalledTimes(1);
	});
	it("completes a fully discounted provider checkout without sending money", async () => {
		const billing = start({ shop: shop() });
		const product = await billing.products.create({ name: "Course" });
		const price = await billing.prices.create({
			product_id: product.id,
			currency: "KES",
			unit_amount: 1000,
		});
		const discount = await billing.discounts.create(
			{
				code: "FREECOURSE",
				type: Discount.PERCENTAGE,
				percent_off: 100,
				duration: DiscountDuration.ONCE,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				max_uses: 1,
				max_uses_per_customer: 1,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			},
			{ idempotencyKey: "free-discount" },
		);
		const session = await billing.checkout.sessions.create(
			{
				mode: "PAYMENT",
				customer_email: "buyer@example.test",
				line_items: [{ price_id: price.id }],
				checkout: { base_url: "https://shop.example" },
				discounts: [{ discount_id: discount.id }],
				success_url: "/ok",
				cancel_url: "/cancel",
			},
			{ idempotencyKey: "free-session" },
		);
		const buyer = checkout(billing, session.public_token);
		expect(await buyer.options()).toMatchObject({
			amount_total: 0,
			options: [{ type: "free" }],
		});
		expect(
			await buyer.pay({ selection: { type: "free" } }, "free"),
		).toMatchObject({
			status: "not_required",
			checkout_session_status: "COMPLETE",
		});
		expect(
			(await database.pool.query("select id from payment_attempts")).rowCount,
		).toBe(0);
	});

	const hostedInvoice = async (flow: "HOSTED" | "POPUP") => {
		const p = await purchase(flow);
		const { ctx, billing } = p;
		const store = ctx.internalAdapter;
		const customer = await billing.customers.create({
			first_name: "Invoice",
			last_name: "Customer",
			email: "invoice@example.com",
			phone_number: "+254712345678",
		});
		const draft = await store.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});
		await store.createInvoiceItem({
			invoice_id: draft.id,
			description: "Consulting",
			quantity: 1,
			unit_amount: 702,
			currency: "KES",
		});
		await store.finalizeInvoice(draft.id);
		const token = await store.ensureInvoicePaymentToken(draft.id);
		if (!token) throw new Error("Expected invoice link");
		const buyer = createHttpCheckoutTransport({
			kind: "pay",
			apiURL: "https://merchant.example/billing",
			token,
			fetch: (url, init) => billing.handler(new Request(url, init)),
		});
		const signal = new AbortController().signal;
		const { options } = await buyer.paymentOptions(signal);
		const card = options.find((option) => option.type === "hosted");
		if (!card) throw new Error("Expected hosted invoice option");
		const pay = (id: string, key = "invoice") =>
			buyer.pay(
				{ selection: { type: "hosted", id }, idempotencyKey: key },
				signal,
			);
		return { p, ctx, billing, store, draft, token, buyer, signal, card, pay };
	};

	it("allows a safe invoice retry if the provider account check fails before dispatch", async () => {
		const { p, store, draft, pay, card } = await hostedInvoice("HOSTED");
		const listAccounts = store.listProviderNetworkAccounts.bind(store);
		const outage = vi
			.spyOn(store, "listProviderNetworkAccounts")
			.mockImplementation(async () => {
				const intents = await store.findPaymentIntentsByInvoice(draft.id);
				if (intents.some((intent) => intent.status === "PROCESSING")) {
					throw new Error("Provider accounts unavailable");
				}
				return listAccounts();
			});
		try {
			await expect(pay(card.id)).rejects.toThrow();
		} finally {
			outage.mockRestore();
		}
		expect(p.sends()).toBe(0);
		const retry = await pay(card.id);
		expect(retry.nextAction.type).toBe("redirect");
		expect(await pay(card.id)).toEqual(retry);
		expect(p.sends()).toBe(1);
	});

	it("keeps an invoice locked when the provider might have received the charge", async () => {
		const { p, pay, card } = await hostedInvoice("POPUP");
		p.sendAs("unknown");
		const pending = await pay(card.id);
		expect(pending.nextAction.type).toBe("processing");
		expect(await pay(card.id)).toEqual(pending);
		await expect(pay(card.id, "another")).rejects.toThrow(
			"This invoice already has a payment attempt in progress.",
		);
		expect(p.sends()).toBe(1);
	});

	it.each(["HOSTED", "POPUP"] as const)(
		"collects a hosted invoice once after a decline, retries and repeated confirmations (%s)",
		async (flow) => {
			const { p, ctx, billing, store, draft, token, buyer, signal, card, pay } =
				await hostedInvoice(flow);
			const invalid = await billing.handler(
				new Request("https://merchant.example/billing/pay/" + token, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"Idempotency-Key": "partial",
					},
					body: JSON.stringify({
						selection: { type: "hosted", id: card.id },
						amount: 1,
					}),
				}),
			);
			expect(invalid.status).toBe(400);
			await expect(pay(p.input.selection.id)).rejects.toThrow(
				"This payment option is unavailable for this invoice.",
			);
			expect(p.sends()).toBe(0);
			p.sendAs("refused");
			const declined = await pay(card.id, "declined");
			expect(declined.nextAction.type).toBe("failed");
			p.sendAs("started");
			expect(await pay(card.id, "declined")).toEqual(declined);
			expect(p.sends()).toBe(1);
			const first = await pay(card.id);
			expect(first).toMatchObject({
				nextAction:
					flow === "HOSTED"
						? { type: "redirect", url: "https://checkout.example/pay" }
						: { type: "popup", provider: "store", accessCode: "private-code" },
			});
			expect(await pay(card.id)).toEqual(first);
			await expect(pay(card.id, "another")).rejects.toThrow(
				"This invoice already has a payment attempt in progress.",
			);
			expect(await buyer.paymentOptions(signal)).toMatchObject({
				pending: { label: "Card" },
			});
			expect(p.sends()).toBe(2);
			const invoice = await store.findInvoiceById(draft.id);
			const intent = await store.findPaymentIntentById(
				invoice!.payment_intent_id!,
			);
			expect(intent?.invoice_id).toBe(draft.id);
			expect(await buyer.attempt(signal)).toMatchObject({
				type: "hosted",
				stage: "pending",
			});
			p.queryAs("paid");
			for (let i = 0; i < 2; i++)
				await handleAttemptCheck(
					{ attempt_id: intent!.latest_attempt!.id, network: "card" },
					{
						context: ctx,
						internalAdapter: store,
						adapter: ctx.adapter,
						apiVersion: ctx.options.version,
					},
				);
			expect(await buyer.attempt(signal)).toMatchObject({
				type: "hosted",
				stage: "succeeded",
			});
			expect(await store.findInvoiceById(draft.id)).toMatchObject({
				status: "PAID",
				amount_paid: 702,
				amount_due: 0,
			});
			expect(
				(await database.pool.query("select id from payment_receipts")).rowCount,
			).toBe(1);
		},
	);

	it("restores pending checkout on return without issuing another payment", async () => {
		const p = await purchase();
		const signal = new AbortController().signal;
		const { options } = await p.buyer.transport.paymentOptions(signal);
		const card = options.find((option) => option.type === "hosted");
		if (!card) throw new Error("Expected a card");
		expect(
			await p.buyer.transport.pay(
				{
					selection: { type: "hosted", id: card.id },
					idempotencyKey: "redirect",
				},
				signal,
			),
		).toEqual({
			nextAction: { type: "redirect", url: "https://checkout.example/pay" },
		});
		expect(await p.buyer.transport.paymentOptions(signal)).toMatchObject({
			pending: { label: "Card" },
		});
		expect(p.sends()).toBe(1);
	});

	it("claims a hosted checkout once and captures only a matching verified receipt", async () => {
		const p = await purchase();
		const results = await Promise.allSettled([p.pay(), p.pay("other")]);
		if (results[0].status === "rejected" && results[1].status === "rejected")
			throw results[0].reason;
		expect(p.sends()).toBe(1);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const winner = results[0]?.status === "fulfilled" ? "first" : "other";
		expect(await p.pay(winner)).toMatchObject({
			status: "pending",
			next_action: { type: "redirect", url: "https://checkout.example/pay" },
		});
		await expect(
			p.buyer.pay(
				{ ...p.input, customer: { email: "somebody@example.test" } },
				winner,
			),
		).rejects.toMatchObject({ statusCode: 422 });
		const callback = p.ctx.paymentRegistry.configured!.callbacks[0]!.url;
		const notify = () =>
			p.billing.handler(
				new Request(callback, {
					method: "POST",
					headers: { "x-verified": "yes" },
					body: "ok",
				}),
			);
		expect((await notify()).status).toBe(202);
		p.queryAs("wrong");
		await p.check();
		expect(p.seen).toEqual(["send-proof", "signed-proof"]);
		expect(
			(await database.pool.query("select id from payment_receipts")).rowCount,
		).toBe(0);
		p.queryAs("paid");
		await Promise.all([p.check(), p.check()]);
		expect(await p.pay(winner)).toMatchObject({ status: "succeeded" });
		expect(p.sends()).toBe(1);
		expect(
			(
				await database.pool.query(
					"select amount::int,currency,status from payment_receipts",
				)
			).rows,
		).toEqual([{ amount: 702, currency: "KES", status: "SETTLED" }]);
		expect(
			(
				await database.pool.query(
					"select amount::int,currency,provider from ledger_entries where account='PROVIDER_CLEARING'",
				)
			).rows,
		).toEqual([{ amount: 702, currency: "KES", provider: "merchant" }]);
		expect(
			(await database.pool.query("select status from checkout_sessions")).rows,
		).toEqual([{ status: "COMPLETE" }]);
		expect(
			(
				await database.pool.query(
					"select status from provider_event_records where provider='merchant'",
				)
			).rows,
		).toEqual([{ status: "processed" }]);
	});

	it("keeps one receipt for a provider transaction across registration renames", async () => {
		const first = await purchase();
		await first.pay();
		first.queryAs("paid");
		await first.check();
		await first.billing.close();
		const second = await purchase("HOSTED", "KES", "renamed");
		await second.pay();
		second.queryAs("paid");
		await expect(second.check()).rejects.toMatchObject({ statusCode: 409 });
		expect(
			(await database.pool.query("select id from payment_receipts")).rowCount,
		).toBe(1);
		expect(
			(
				await database.pool.query(
					"select id from ledger_entries where account='PROVIDER_CLEARING'",
				)
			).rowCount,
		).toBe(1);
	});

	it("refunds a verified late checkout through the original configured account exactly once", async () => {
		const sends: RefundInput[] = [];
		const p = await purchase("HOSTED", "JPY", "merchant", {
			async send(input) {
				sends.push(input);
				return { type: "started", providerReference: "late-return" };
			},
			async query() {
				return { status: "pending" };
			},
		});
		await p.pay();
		p.queryAs("failed");
		await p.check();
		await p.billing.checkout.sessions.expire(
			{ id: p.id },
			{ idempotencyKey: "expire-late" },
		);
		p.queryAs("paid");
		await p.check();
		await p.check();
		const refunds = (
			await database.pool.query(
				"select id,amount::int,currency,provider from refunds",
			)
		).rows;
		expect(refunds).toHaveLength(1);
		expect(refunds[0]).toMatchObject({
			amount: 702,
			currency: "JPY",
			provider: "merchant",
		});
		const order = await refundsFor(p);
		await order.send(refunds[0].id);
		await order.send(refunds[0].id);
		expect(sends).toHaveLength(1);
		expect(sends[0]).toMatchObject({
			money: { amount: 702, currency: "JPY" },
			originalTransactionId: "receipt-1",
		});
	});

	it("settles an in-flight payment once while the checkout is still open past its deadline", async () => {
		const p = await purchase();
		await p.pay();
		await database.pool.query(
			"update checkout_sessions set expires_at=now()-interval '1 second'",
		);
		p.queryAs("paid");
		await p.check();
		await p.check();
		expect(
			(await database.pool.query("select status from checkout_sessions")).rows,
		).toEqual([{ status: "COMPLETE" }]);
		expect(
			(
				await database.pool.query(
					"select amount::int,currency,status from payment_receipts",
				)
			).rows,
		).toEqual([{ amount: 702, currency: "KES", status: "SETTLED" }]);
		expect((await database.pool.query("select id from refunds")).rows).toEqual(
			[],
		);
	});

	it("keeps a verified late receipt for review after a failed payment", async () => {
		const p = await purchase();
		await p.pay();
		p.queryAs("failed");
		await p.check();
		expect(await p.pay()).toMatchObject({ status: "failed" });
		p.queryAs("paid");
		await p.check();
		expect(
			(
				await database.pool.query(
					"select amount::int,currency,status from payment_receipts",
				)
			).rows,
		).toEqual([{ amount: 702, currency: "KES", status: "NEEDS_REVIEW" }]);
		expect(
			(await database.pool.query("select id from ledger_entries")).rowCount,
		).toBe(0);
	});

	it("moves a failing query out of the due sweep without losing the pending payment", async () => {
		const p = await purchase();
		await p.pay();
		p.queryAs("outage");
		await expect(p.check()).rejects.toThrow();
		expect(
			await p.ctx.internalAdapter.findDuePaymentAttemptChecks(new Date(), 10),
		).toEqual([]);
		p.queryAs("paid");
		await p.check();
		expect(await p.pay()).toMatchObject({ status: "succeeded" });
	});

	it("keeps the current database target when an instance pins the November wire contract", async () => {
		const billing = createSenly({
			version: "2026-11-26",
			baseURL: "https://merchant.example",
			basePath: "/billing",
			database: () => database.adapter,
			redis: ioRedisAdapter({ client }),
			providers: { merchant: shop() },
			telemetry: { enabled: false },
		});
		const res = await billing.handler(
			new Request(
				"https://merchant.example/billing/checkout/sessions/public/token/payment",
			),
		);
		expect(res.status).toBe(404);
		expect("pay" in billing.checkout.sessions).toBe(false);
		const table = toSchemaIR(billing.$schema).tables.find(
			(t) => t.name === "payment_attempts",
		);
		expect(table?.columns.flow?.enumValues).toContain("HOSTED");
	});

	it("keeps one checkout API across provider configurations", async () => {
		const { ctx, billing } = await purchase();
		for (const method of ["options", "pay", "payment"])
			expect(billing.checkout.sessions).not.toHaveProperty(method);
		for (const version of ["2026-11-26", "2026-12-27"] as const) {
			const doc = await buildOpenApiDocument({ ctx, version });
			const prefix = "/checkout/sessions/public/{token}/";
			for (const path of ["options", "payment"])
				expect(doc.paths[prefix + path]).toBeUndefined();
			expect(doc.paths[prefix + "payment_options"]?.get).toBeDefined();
			expect(doc.paths[prefix + "pay"]?.post).toBeDefined();
			const payment = JSON.stringify(doc.paths[prefix + "pay"]?.post);
			expect(payment.includes("hosted")).toBe(version === "2026-12-27");
			expect(payment.includes("access_code")).toBe(version === "2026-12-27");
			expect(doc.paths[prefix + "attempt"]?.get).toBeDefined();
			expect(doc.components.schemas.CheckoutPaymentRequest).toBeUndefined();
		}
	});

	it("collects signed evidence keyed by the merchant reference alone", async () => {
		const p = await purchase();
		p.byReference();
		await p.pay();
		const url = p.ctx.paymentRegistry.configured!.callbacks[0]!.url;
		expect(
			(
				await p.billing.handler(
					new Request(url, {
						method: "POST",
						headers: { "x-verified": "yes" },
						body: "ok",
					}),
				)
			).status,
		).toBe(202);
		const attempt = (await p.buyer.attempt()).payment_attempt;
		const job = await p.ctx.internalQueues!.payment.getJob(
			attemptCheckJobId(attempt.id),
		);
		expect(job?.data).toMatchObject({
			type: "attempt_check",
			data: { attempt_id: attempt.id },
		});
		await p.check();
		expect(p.seen).toEqual(["send-proof", "signed-proof"]);
	});

	it("removes encrypted payer data when the payer is erased", async () => {
		const p = await purchase();
		await p.pay();
		p.queryAs("paid");
		await p.check();
		const id = (await database.pool.query("select id from payment_attempts"))
			.rows[0].id;
		await removePayer(p.ctx.adapter, {
			attemptIds: [id],
			receiptIds: [],
			refundIds: [],
			instanceSecret: p.ctx.secret,
		});
		const { rows } = await database.pool.query(
			"select raw from payment_attempts where id=$1",
			[id],
		);
		expect(rows[0].raw?.configured_charge).toBeUndefined();
	});

	it("stops serving a pending redirect after the checkout expires", async () => {
		const p = await purchase();
		await p.pay();
		await database.pool.query(
			"update checkout_sessions set expires_at=now()-interval '1 second'",
		);
		expect(await p.buyer.attempt()).toMatchObject({
			payment_attempt: { type: "hosted", stage: "expired" },
		});
		await expect(p.pay()).rejects.toMatchObject({ statusCode: 410 });
	});

	it("publishes only the selected popup action and rejects untrusted totals and card fields", async () => {
		const { billing, base, input, sends, check, queryAs } = await purchase(
			"POPUP",
			"JPY",
		);
		const call = (path: string, body?: JsonValue, key?: string) =>
			billing.handler(
				new Request(
					base + path,
					body === undefined
						? {}
						: {
								method: "POST",
								body: JSON.stringify(body),
								headers: {
									"content-type": "application/json",
									...(key && { "idempotency-key": key }),
								},
							},
				),
			);
		const quote = await call("/payment_options");
		expect(quote.status).toBe(200);
		expect(quote.headers.get("x-senly-version")).toBe("2026-12-27");
		expect(await quote.json()).toMatchObject({
			amount_total: 702,
			currency: "JPY",
			options: [{ type: "hosted", id: input.selection.id, label: "Card" }],
		});
		const body = { selection: input.selection };
		expect((await call("/pay", body)).status).toBe(400);
		expect(
			(await call("/pay", { ...body, amount: 1 }, "reject-total")).status,
		).toBe(400);
		expect(
			(await call("/pay", { ...body, payer: { card: "1234" } }, "reject-pan"))
				.status,
		).toBe(400);
		expect(
			(
				await call(
					"/pay",
					{ selection: { type: "hosted", id: "0".repeat(64) } },
					"stale",
				)
			).status,
		).toBe(400);
		expect(sends()).toBe(0);
		const result = await call("/pay", body, "popup");
		expect(await result.json()).toMatchObject({
			status: "pending",
			next_action: { type: "popup", access_code: "private-code" },
		});
		expect(result.headers.get("cache-control")).toContain("no-store");
		const raw = await database.pool.query(
			"select raw,next_action from payment_attempts",
		);
		expect(JSON.stringify(raw.rows)).not.toContain("private-code");
		queryAs("paid");
		await check();
		expect(await (await call("/attempt")).json()).toMatchObject({
			payment_attempt: { stage: "succeeded" },
		});
		expect(
			(
				await database.pool.query(
					"select currency,amount::int from payment_receipts",
				)
			).rows,
		).toEqual([{ currency: "JPY", amount: 702 }]);
	});

	it("recovers a lost reply by reference without a second dispatch", async () => {
		const p = await purchase();
		p.sendAs("unknown");
		expect(await p.pay()).toMatchObject({
			status: "pending",
			next_action: { type: "processing" },
		});
		await expect(p.pay("new-key")).rejects.toMatchObject({ statusCode: 409 });
		await p.check();
		p.queryAs("paid");
		await p.check();
		expect(await p.buyer.attempt()).toMatchObject({
			payment_attempt: { type: "hosted", stage: "succeeded" },
		});
		expect(p.sends()).toBe(1);
	});

	it("makes definitive refusals replayable without retrying the charge", async () => {
		const p = await purchase();
		p.sendAs("refused");
		const refused = await p.pay();
		expect(refused).toMatchObject({
			status: "failed",
			error: { code: "PROVIDER_REFUSED" },
		});
		expect(await p.pay()).toEqual(refused);
		expect(p.sends()).toBe(1);
		expect(
			(await database.pool.query("select id from ledger_entries")).rowCount,
		).toBe(0);
	});

	it("keeps the app local and publishes the same scoped HTTPS callbacks in inspection and at runtime", async () => {
		const key = "sk_test_example";
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", "hooks.example.test");
		vi.stubEnv(
			"DARAJA_CALLBACK_TOKEN_SECRET",
			"a-test-secret-unique-to-the-store",
		);
		vi.stubEnv("PAYSTACK_SECRET_KEY", key);
		vi.stubEnv("PAYSTACK_INTEGRATION_ID", "123");
		vi.stubEnv("PAYSTACK_WEBHOOK_SECRET", "");
		vi.stubEnv("PAYSTACK_CALLBACK_URL", "");
		const plugins = [cloudflare()];
		const providers = {
			cards: paystack({ channel: "card" }),
			mobile: daraja(),
		};
		const baseURL = "http://localhost:3200";
		const direct = await inspectProviders({ providers, baseURL });
		for (const provider of direct.providers) {
			expect(provider.status).toBe("inactive");
			expect(provider.callbacks).toEqual([]);
			expect(provider.networks[0]?.reasons).toMatchObject([
				{ code: "CALLBACK_URL_NOT_HTTPS" },
			]);
		}
		const inspection = await inspectProviders({
			providers,
			baseURL,
			basePath: "/billing",
			plugins,
		});
		const billing = start(providers, "test", plugins, baseURL);
		const ctx = await billing.$context;
		expect(ctx.baseURL).toBe(baseURL + "/billing");
		const exposed = inspection.providers.flatMap((p) => p.callbacks ?? []);
		expect(exposed).toHaveLength(3);
		expect(
			exposed
				.filter((c) => c.automatic)
				.map((c) => c.name)
				.sort(),
		).toEqual(["reversal", "stk"]);
		expect(exposed).toEqual(
			ctx.paymentRegistry.activation!.providers.flatMap(
				(p) => p.callbacks ?? [],
			),
		);
		expect(exposed.map((c) => c.name).sort()).toEqual([
			"reversal",
			"stk",
			"webhook",
		]);
		for (const { url, method } of exposed) {
			expect(method).toBe("POST");
			expect(url).toMatch(
				/^https:\/\/hooks\.example\.test\/billing\/scopes\/[a-f0-9]+\/providers\/(cards\/webhook|mobile\/(stk|reversal))$/,
			);
		}
		const webhook = exposed.find((c) => c.name === "webhook")!;
		const body = '{ "event": "ignored" }';
		const signature = createHmac("sha512", key).update(body).digest("hex");
		const receive = (payload: string) =>
			billing.handler(
				new Request(webhook.url, {
					method: webhook.method,
					body: payload,
					headers: { "x-paystack-signature": signature },
				}),
			);
		expect((await receive(body + " ")).status).toBe(403);
		expect((await receive(body)).status).toBe(200);
	});

	it("blocks a callback-dependent checkout before workers start if relay provisioning fails", async () => {
		vi.stubEnv("SENLY_STUDIO", undefined);
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", "hooks.example.test");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID", "local-test");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_TOKEN", "fake-token");
		const tunnel = createTunnelPlugin({
			provision: async () => {
				throw new Error("Relay unavailable");
			},
		});
		const billing = start(
			{ store: shop({ channel: "card" }) },
			"test",
			[tunnel],
			"http://localhost:3000",
		);
		await expect(billing.$context).rejects.toThrow(/Relay unavailable/);
		expect(closed).toEqual(["store"]);
	});

	it("inspects only configured registrations without connecting and closes the doctor's connections", async () => {
		const options = {
			providers: { store: shop({ channel: "card" }) },
			baseURL: "https://example.test",
		};
		const report = await inspectProviders(options);
		expect(report.providers.map((p) => p.key)).toEqual(["store"]);
		expect(opened).toEqual([]);
		const result = await checkProviderNetworks(options);
		expect(result.networks).toMatchObject([
			{ provider: "store", network: "card", outcome: "inconclusive" },
		]);
		expect(closed).toEqual(["store"]);
		vi.stubEnv("SHOP_KEY", "");
		const missing = await checkProviderNetworks(options);
		expect(missing.report.providers[0]?.status).toBe("inactive");
		expect(missing.networks).toEqual([]);
		expect(opened).toEqual(["store"]);
	});

	it("captures credentials, selected channels and callback URLs once per instance", async () => {
		const providers = { merchant: shop({ channel: "card" }) };
		const billing = start(providers);
		vi.stubEnv("SHOP_ACCOUNT", "another-store");
		vi.stubEnv("SHOP_KEY", "other-key");
		providers.merchant = shop({ channel: "bank" });
		const { paymentRegistry } = await billing.$context;
		expect(paymentRegistry.activation?.mode).toBe("test");
		expect(paymentRegistry.activation?.providers.map((p) => p.key)).toEqual([
			"merchant",
		]);
		expect(paymentRegistry.networkAccount("merchant", "card")).toBe(
			"store-one",
		);
		expect(paymentRegistry.networkAccount("merchant", "bank")).toBeNull();
		const registry = paymentRegistry.configured!;
		expect(registry.callbacks[0]?.url).toMatch(
			/^https:\/\/merchant\.example\/billing\/scopes\/[a-f0-9]+\/providers\/merchant\/return$/,
		);
		expect(JSON.stringify(billing.options)).not.toContain("test-key-12345");
		const quote = {
			sessionId: "order",
			money: { amount: 543, currency: "KES" as const },
		};
		expect(registry.payments.options(quote)).toEqual([
			{ id: expect.any(String), label: "Card" },
		]);
		await Promise.all([billing.close(), billing.close()]);
		expect(closed).toEqual(["merchant"]);
		expect(() => registry.payments.options(quote)).toThrow("closed");
	});
	it("an empty map disables all implicit providers even with ambient credentials", async () => {
		const { paymentRegistry } = await start({}).$context;
		expect(paymentRegistry.activation?.mode).toBe("none");
		expect(
			paymentRegistry
				.router()
				.options({ currency: "KES", alternateCurrencies: [], testClock: true }),
		).toEqual([]);
		expect(paymentRegistry.configured?.sources).toEqual([]);
	});
	it("refuses a different payment mode before opening connections", async () => {
		await database.internalAdapter.stampPaymentInstanceMode("live");
		await expect(start({ shop: shop() }).$context).rejects.toMatchObject({
			errorCode: "INSTANCE_MODE_CHANGED",
		});
		expect(opened).toEqual([]);
	});
	it("refuses a changed receiving account and closes the connected provider", async () => {
		await database.internalAdapter.pinProviderNetworkAccount({
			provider: "shop",
			network: "card",
			account: "old-store",
		});
		await expect(start({ shop: shop() }).$context).rejects.toMatchObject({
			errorCode: "RECEIVING_ACCOUNT_CHANGED",
		});
		expect(closed).toEqual(["shop"]);
	});
	it("rejects overlapping channels before opening either connection", async () => {
		await expect(
			start({ first: shop(), second: shop() }).$context,
		).rejects.toMatchObject({ code: "AMBIGUOUS_PAYMENT_CHANNEL" });
		expect(opened).toEqual([]);
	});

	it("detects a shared KES mobile money channel during inspection even before credentials are set", async () => {
		vi.stubEnv("PAYSTACK_SECRET_KEY", "");
		for (const baseURL of ["https://example.test", undefined]) {
			const settings = {
				baseURL,
				providers: { mobile: daraja(), cards: paystack() },
			};
			await expect(inspectProviders(settings)).rejects.toMatchObject({
				code: "AMBIGUOUS_PAYMENT_CHANNEL",
			});
			await expect(checkProviderNetworks(settings)).rejects.toMatchObject({
				code: "AMBIGUOUS_PAYMENT_CHANNEL",
			});
		}
		const valid = await inspectProviders({
			baseURL: "https://example.test",
			providers: { mobile: daraja(), cards: paystack({ channel: "card" }) },
		});
		expect(valid.providers.flatMap((p) => p.networks.map((n) => n.id))).toEqual(
			["mpesa", "card"],
		);
	});
	it("reports missing variables without opening a provider", async () => {
		vi.stubEnv("SHOP_KEY", undefined);
		await expect(start({ shop: shop() }).$context).rejects.toThrow("SHOP_KEY");
		expect(opened).toEqual([]);
	});

	it("prices the saved session, isolates choices by session and rejects expired sessions", async () => {
		const billing = start({
			shop: shop({ checkout: { experience: "provider" } }),
		});
		const product = await billing.products.create({ name: "Guide" });
		const price = await billing.prices.create({
			product_id: product.id,
			unit_amount: 351,
			currency: "KES",
		});
		const newSession = (key: string) =>
			billing.checkout.sessions.create(
				{
					mode: "PAYMENT",
					checkout: { base_url: "https://shop.example" },
					customer_email: "buyer@example.test",
					line_items: [{ price_id: price.id, quantity: 2 }],
					success_url: "/thanks",
					cancel_url: "/cancel",
				},
				{ idempotencyKey: key },
			);
		const first = await newSession("order-1");
		const second = await newSession("order-2");
		const quote = await checkout(billing, first.public_token).options();
		expect(quote).toMatchObject({
			currency: "KES",
			amount_total: 702,
			options: [{ id: expect.any(String), label: "Example shop" }],
		});
		expect(await checkout(billing, first.public_token).options()).toEqual(
			quote,
		);
		const other = await checkout(billing, second.public_token).options();
		expect(other.options[0]?.id).not.toBe(quote.options[0]?.id);
		await billing.checkout.sessions.expire(
			{ id: first.id },
			{ idempotencyKey: "expire-1" },
		);
		await expect(
			checkout(billing, first.public_token).options(),
		).rejects.toMatchObject({
			errorCode: "CHECKOUT_SESSION_NOT_PAYABLE",
		});
	});

	it("checks the provider ID pin even with a different registration name", async () => {
		await database.internalAdapter.pinProviderNetworkAccount({
			provider: "shop",
			network: "card",
			account: "old-store",
		});
		await expect(start({ merchant: shop() }).$context).rejects.toMatchObject({
			errorCode: "RECEIVING_ACCOUNT_CHANGED",
		});
	});

	it("refuses plugin ownership of a registered callback", async () => {
		const plugins = [
			{
				id: "checkout-hook",
				callbackIntake: [
					{ path: "providers/store/return", verifyVia: "collect" as const },
				],
			},
		];
		await expect(
			start({ store: shop() }, "live", plugins).$context,
		).rejects.toThrow(/conflicts with a core callback/);
	});
	it("rejects inline credentials from untyped callers", () => {
		const bad = Object.assign(
			{},
			shop(),
			JSON.parse('{"apiKey":"literal-key"}'),
		);
		expect(() => start({ shop: bad })).toThrow(/providers.shop.apiKey/);
	});
	it("keeps provider exceptions out of HTTP startup errors", async () => {
		const broken = {
			...shop(),
			async connect() {
				throw new Error("test-key-12345");
			},
		};
		const billing = start({ shop: broken });
		const result = await billing.handler(
			new Request("https://merchant.example/billing/test"),
		);
		expect(result.status).toBe(500);
		expect(await result.text()).not.toContain("test-key-12345");
	});

	it("serves return and validation callbacks without recording a payment event", async () => {
		const billing = start({ store: shop() }, "live");
		const base = "https://merchant.example/billing/providers/store";
		const returned = await billing.handler(
			new Request(base + "/return?paid=true"),
		);
		expect(await returned.text()).toBe("live");
		const validation = () => new Request(base + "/check", { method: "POST" });
		expect((await billing.handler(validation())).status).toBe(403);
		const trusted = validation();
		trusted.headers.set("x-verified", "yes");
		expect(await (await billing.handler(trusted)).text()).toBe("allowed");
		expect(
			(await database.pool.query("select id from provider_event_records"))
				.rowCount,
		).toBe(0);
	});
	const payoutBank = (input: {
		send: (request: PayoutInput) => Promise<StartResult>;
		query: (evidence?: readonly string[]) => Promise<QueryResult>;
		account?: string;
		network?: string;
		hosted?: boolean;
	}) =>
		definePaymentProvider({
			id: "bank",
			name: "Example bank",
			version: 1,
			methods: {
				wire: {
					name: "Wire",
					type: "bank",
					network: input.network ?? "transfer",
					flow: "HOSTED",
					currencies: ["KES"],
				},
			},
			errors: defineProviderError("bank", {
				refused: {
					code: "BANK_REFUSED",
					message: "Transfer declined.",
					action: "Contact the bank.",
					match: { payout: ["46"] },
				},
			}),
			callbacks: { result: { type: "event", path: "/result", method: "POST" } },
			create() {
				return {
					account: input.account ?? "operating",
					payoutCurrencies: ["JPY"],
					payout: {
						send: input.send,
						query: async ({ evidence }) => input.query(evidence),
					},
					collect: {
						async send() {
							throw new Error("unexpected charge");
						},
						async query() {
							return { status: "pending" };
						},
					},
					callbacks: {
						result: {
							verify: async ({ headers }) =>
								headers.get("x-verified") === "yes",
							handle: async ({ body }) => ({
								eventId: new TextDecoder().decode(body),
								evidence: "private-proof",
								response: new Response("ok"),
								facts: [
									{ type: "payout_hint" as const, providerReference: "remote" },
								],
							}),
						},
					},
				};
			},
		})(input.hosted ? { checkout: { experience: "provider" } } : {});
	const createTransfer = async (
		billing: ReturnType<typeof start>,
		currency: "JPY" | "KES" = "JPY",
		from_balance = false,
	) => {
		const customer = await billing.customers.create({
			first_name: "Test",
			last_name: "Customer",
			email: "transfer@example.com",
			phone_number: "+254712345678",
		});
		if (from_balance) {
			const ctx = await billing.$context;
			await creditBalance(
				ctx.internalAdapter,
				ctx.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 500,
					currency,
					idempotencyKey: "seed",
					description: "Seed balance",
				},
				{ apiVersion: DEFAULT_VERSION, requestId: "seed" },
			);
		}
		return billing.payouts.create(
			{ customer_id: customer.id, amount: 321, currency, from_balance },
			{ idempotencyKey: "payout-one" },
		);
	};
	const payoutWorkers = async (
		billing: ReturnType<typeof start>,
		id: string,
	) => {
		const context = await billing.$context;
		const deps = {
			context,
			internalAdapter: context.internalAdapter,
			adapter: context.adapter,
			apiVersion: DEFAULT_VERSION,
		} as const;
		return {
			send: () => handlePayoutSend({ payout_id: id }, deps),
			check: (attempt = 0) =>
				handlePayoutCheck({ payout_id: id, attempt }, deps),
			read: () => billing.payouts.retrieve({ id }),
		};
	};
	it("binds the phone payout to one provider, sends once and settles only matching proof", async () => {
		const sends: PayoutInput[] = [];
		let answer: QueryResult = { status: "pending" };
		const provider = payoutBank({
			send: async (request) => {
				sends.push(request);
				return { type: "started", providerReference: "remote" };
			},
			query: async (evidence) =>
				evidence?.includes("private-proof") ? answer : { status: "pending" },
		});
		const billing = start({ treasury: provider });
		const payout = await createTransfer(billing);
		expect(payout).toMatchObject({
			status: "PENDING",
			provider: "treasury",
			currency: "JPY",
			amount: 321,
			provider_metadata: null,
		});
		await billing.payouts.process({ id: payout.id });
		const workers = await payoutWorkers(billing, payout.id);
		await Promise.all([workers.send(), workers.send()]);
		await workers.send();
		expect(sends).toEqual([
			{
				reference: payout.originator_conversation_id,
				idempotencyKey: payout.originator_conversation_id,
				money: { amount: 321, currency: "JPY" },
				destination: payout.phone_number,
			},
		]);
		const url = (await billing.$context).paymentRegistry.configured!
			.callbacks[0]!.url;
		const post = (body = "receipt") =>
			billing.handler(
				new Request(url, {
					method: "POST",
					headers: { "x-verified": "yes" },
					body,
				}),
			);
		expect((await post()).status).toBe(200);
		expect((await post()).status).toBe(200);
		for (let i = 0; i < 33; i++)
			expect((await post("event-" + i)).status).toBe(200);
		const proof = {
			status: "succeeded" as const,
			account: "operating",
			reference: payout.originator_conversation_id,
			providerReference: "remote",
			transactionId: "paid-1",
			destination: payout.phone_number,
			money: { currency: "JPY" as const, amount: 321 },
			occurredAt: new Date(),
		};
		answer = { ...proof, destination: "+254700000000" };
		await workers.check();
		expect(await workers.read()).toMatchObject({
			status: "PROCESSING",
			provider_metadata: {
				reconciliation: { pending: true, reason: "payment_mismatch" },
			},
		});
		answer = proof;
		await Promise.all([workers.check(), workers.check()]);
		expect(await workers.read()).toMatchObject({
			status: "SUCCEEDED",
			provider_reference: "paid-1",
		});
		expect(
			(
				await database.pool.query(
					"select count(*)::int as count from events where type='payout.succeeded'",
				)
			).rows[0].count,
		).toBe(1);
		expect(JSON.stringify(await workers.read())).not.toContain("private-proof");
	});
	it("keeps an uncertain payout reserved until the provider verifies failure and returns funds once", async () => {
		let answer: QueryResult = { status: "not_found" };
		const sends: PayoutInput[] = [];
		const billing = start({
			treasury: payoutBank({
				send: async (request) => {
					sends.push(request);
					throw new Error("lost acknowledgement");
				},
				query: async () => answer,
			}),
		});
		const payout = await createTransfer(billing, "JPY", true);
		const balance = async () =>
			Number(
				(
					await database.pool.query(
						"select balance from customer_balances where currency='JPY'",
					)
				).rows[0].balance,
			);
		expect(await balance()).toBe(179);
		await billing.payouts.process({ id: payout.id });
		const workers = await payoutWorkers(billing, payout.id);
		expect((await workers.send()).status).toBe("outcome_unknown");
		await workers.send();
		await workers.check();
		expect(sends).toHaveLength(1);
		expect((await workers.read()).status).toBe("PROCESSING");
		expect(await balance()).toBe(179);
		const proof = {
			status: "failed" as const,
			account: "operating",
			reference: payout.originator_conversation_id,
			providerReference: "remote",
			destination: payout.phone_number,
			money: { currency: "JPY" as const, amount: 321 },
			providerCode: "46",
		};
		answer = { ...proof, money: { currency: "KES", amount: 321 } };
		await workers.check();
		expect(await balance()).toBe(179);
		answer = proof;
		await Promise.all([workers.check(), workers.check()]);
		expect(await workers.read()).toMatchObject({
			status: "FAILED",
			last_error: { code: "BANK_REFUSED", action: "Contact the bank." },
		});
		expect(await balance()).toBe(500);
		expect(sends).toHaveLength(1);
	});
	it("recovers an accepted payout after restart and a checkout change without sending it again", async () => {
		const send = vi.fn(async () => ({
			type: "started" as const,
			providerReference: "remote",
			evidence: "start-proof",
		}));
		const original = start({
			treasury: payoutBank({
				send,
				query: async () => ({ status: "pending" }),
			}),
		});
		const payout = await createTransfer(original);
		await original.payouts.process({ id: payout.id });
		await (await payoutWorkers(original, payout.id)).send();
		await original.close();
		const billing = start({
			treasury: payoutBank({
				send,
				hosted: true,
				query: async (evidence) =>
					evidence?.includes("start-proof")
						? {
								status: "succeeded",
								account: "operating",
								reference: payout.originator_conversation_id,
								providerReference: "remote",
								destination: payout.phone_number,
								money: { currency: "JPY", amount: 321 },
								transactionId: "after-restart",
								occurredAt: new Date(),
							}
						: { status: "pending" },
			}),
		});
		const context = await billing.$context;
		const workers = await payoutWorkers(billing, payout.id);
		await database.pool.query(
			"update payouts set updated_at=now()-interval '1 hour'",
		);
		const sweep = await sweepStalePayouts(
			context,
			context.internalAdapter,
			context.internalQueues!,
			{
				limit: 10,
				onError: (_, error) => {
					throw error;
				},
			},
		);
		expect(sweep).toMatchObject({ queried: 1, reenqueued: 0 });
		expect(
			(
				await context.internalQueues!.payment.getJob(
					payoutCheckJobId(payout.id),
				)
			)?.data.type,
		).toBe("payout_check");

		await workers.send();
		await workers.check();
		expect(await workers.read()).toMatchObject({
			status: "SUCCEEDED",
			provider_reference: "after-restart",
		});
		expect(send).toHaveBeenCalledTimes(1);
	});
	it("holds the second payout for review if a provider reuses a receipt", async () => {
		let proof: QueryResult = { status: "pending" };
		const billing = start({
			treasury: payoutBank({
				send: async ({ reference }) => ({
					type: "started",
					providerReference: reference,
				}),
				query: async () => proof,
			}),
		});
		const first = await createTransfer(billing);
		const second = await billing.payouts.create(
			{ customer_id: first.customer_id, amount: 321, currency: "JPY" },
			{ idempotencyKey: "payout-two" },
		);
		for (const payout of [first, second]) {
			await billing.payouts.process({ id: payout.id });
			const workers = await payoutWorkers(billing, payout.id);
			await workers.send();
			proof = {
				status: "succeeded",
				account: "operating",
				reference: payout.originator_conversation_id,
				providerReference: payout.originator_conversation_id,
				destination: payout.phone_number,
				money: { currency: "JPY", amount: 321 },
				transactionId: "reused",
				occurredAt: new Date(),
			};
			await workers.check();
		}
		expect((await billing.payouts.retrieve({ id: first.id })).status).toBe(
			"SUCCEEDED",
		);
		expect(await billing.payouts.retrieve({ id: second.id })).toMatchObject({
			status: "PROCESSING",
			provider_metadata: {
				reconciliation: { pending: true, reason: "payout_receipt_conflict" },
			},
		});
		expect(
			(
				await database.pool.query(
					"select id from events where type='payout.succeeded'",
				)
			).rowCount,
		).toBe(1);
	});
	it("returns a reservation once when a provider refuses the send", async () => {
		const send = vi.fn(async () => ({
			type: "refused" as const,
			providerCode: "46",
		}));
		const billing = start({
			treasury: payoutBank({
				send,
				query: async () => ({ status: "pending" }),
			}),
		});
		const payout = await createTransfer(billing, "JPY", true);
		await billing.payouts.process({ id: payout.id });
		const workers = await payoutWorkers(billing, payout.id);
		await Promise.all([workers.send(), workers.send()]);
		expect(await workers.read()).toMatchObject({
			status: "FAILED",
			last_error: { code: "BANK_REFUSED" },
		});
		expect(
			Number(
				(
					await database.pool.query(
						"select balance from customer_balances where currency='JPY'",
					)
				).rows[0].balance,
			),
		).toBe(500);
		expect(send).toHaveBeenCalledTimes(1);
	});
	it("only resends after a confirmed non-send and preserves the reservation when checks run out", async () => {
		const sends: PayoutInput[] = [];
		const billing = start({
			treasury: payoutBank({
				send: async (request) => {
					sends.push(request);
					return sends.length === 1
						? { type: "not_sent", reason: "request_not_sent" }
						: { type: "outcome_unknown" };
				},
				query: async () => ({ status: "not_found" }),
			}),
		});
		const payout = await createTransfer(billing, "JPY", true);
		await billing.payouts.process({ id: payout.id });
		const workers = await payoutWorkers(billing, payout.id);
		expect((await workers.send()).status).toBe("not_sent");
		expect((await workers.send()).status).toBe("outcome_unknown");
		await workers.check(23);
		await workers.send();
		expect(await workers.read()).toMatchObject({
			status: "PROCESSING",
			provider_metadata: {
				reconciliation: { pending: true, reason: "payout_checks_exhausted" },
			},
		});
		expect(
			Number(
				(
					await database.pool.query(
						"select balance from customer_balances where currency='JPY'",
					)
				).rows[0].balance,
			),
		).toBe(179);
		expect(sends).toHaveLength(2);
		expect(sends[0]).toEqual(sends[1]);
	});
	it("refuses collection-only registrations before reserving a payout", async () => {
		const billing = start({ store: shop() });
		await expect(createTransfer(billing, "KES", true)).rejects.toMatchObject({
			errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
		});
		expect((await database.pool.query("select id from payouts")).rowCount).toBe(
			0,
		);
		expect(
			Number(
				(
					await database.pool.query(
						"select balance from customer_balances where currency='KES'",
					)
				).rows[0].balance,
			),
		).toBe(500);
	});
	it("rejects ambiguous payout ownership before reserving funds", async () => {
		const ops = {
			send: async () => {
				throw new Error("unexpected transfer");
			},
			query: async () => ({ status: "pending" as const }),
		};
		const billing = start({
			first: payoutBank(ops),
			second: payoutBank({ ...ops, network: "second", account: "reserve" }),
		});
		await expect(createTransfer(billing, "JPY", true)).rejects.toMatchObject({
			errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
		});
		expect((await database.pool.query("select id from payouts")).rowCount).toBe(
			0,
		);
		expect(
			Number(
				(
					await database.pool.query(
						"select balance from customer_balances where currency='JPY'",
					)
				).rows[0].balance,
			),
		).toBe(500);
	});
	it("does not send an approved payout after a recipient change in storage", async () => {
		const send = vi.fn(async () => ({
			type: "started" as const,
			providerReference: "remote",
		}));
		const billing = start({
			treasury: payoutBank({
				send,
				query: async () => ({ status: "pending" }),
			}),
		});
		const payout = await createTransfer(billing);
		await billing.payouts.process({ id: payout.id });
		await database.pool.query(
			"update payouts set recipient_identifier='+254700000001'",
		);
		const workers = await payoutWorkers(billing, payout.id);
		await expect(workers.send()).rejects.toMatchObject({
			errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
		});
		expect(send).not.toHaveBeenCalled();
	});
	it("returns the provider's defined balance error and never retries an uncertain request", async () => {
		const sends: string[] = [];
		const bank = definePaymentProvider({
			id: "bank",
			name: "Bank",
			version: 1,
			errors: defineProviderError("bank", {
				denied: {
					code: "REPORTS_DISABLED",
					action: "Enable reporting.",
					message: "Reporting is disabled.",
					statusCode: 403,
					match: { balance: ["46"] },
				},
			}),
			methods: {
				wire: {
					name: "Bank",
					type: "bank",
					flow: "HOSTED",
					currencies: ["JPY"],
				},
			},
			callbacks: { report: { type: "event", path: "/report", method: "POST" } },
			create() {
				return {
					account: "Operating",
					maintenance: {
						async balance({ reference }) {
							sends.push(reference);
							if (sends.length === 1)
								return { type: "refused", providerCode: "46" };
							throw new Error("private credentials");
						},
					},
					collect: {
						async send() {
							throw new Error("unexpected charge");
						},
						async query() {
							return { status: "pending" };
						},
					},
					callbacks: {
						report: {
							verify: async () => false,
							handle: async () => {
								throw new Error("unexpected callback");
							},
						},
					},
				};
			},
		});
		const billing = start({ treasury: bank() });
		await billing.$context;
		const request = () =>
			billing.$api.accountBalance({ body: {} }).catch(toCallError);
		expect(await request()).toMatchObject({
			errorCode: "REPORTS_DISABLED",
			statusCode: 403,
			providerId: "bank",
			guidance: { action: "Enable reporting." },
		});
		const unknown = await request();
		expect(unknown).toMatchObject({
			errorCode: "PAYMENT_NETWORK_UNAVAILABLE",
			statusCode: 503,
		});
		expect(String(unknown)).not.toContain("private credentials");
		expect(new Set(sends).size).toBe(2);
		expect(sends).toHaveLength(2);
	});

	it("requests a configured balance once and isolates signed reports from payment callbacks", async () => {
		const sends: string[] = [];
		const balances = (id: string, channel: string) =>
			definePaymentProvider({
				id,
				name: "Example bank",
				version: 1,
				methods: {
					[channel]: {
						name: "Bank",
						type: "bank",
						network: channel,
						flow: "HOSTED",
						currencies: ["JPY", "KWD"],
					},
				},
				callbacks: {
					reports: { type: "event", path: "/reports", method: "POST" },
				},
				create() {
					return {
						account: "Operating",
						maintenance: {
							async balance({ reference }) {
								sends.push(reference);
								return { type: "started", providerReference: "remote-1" };
							},
						},
						collect: {
							async send() {
								throw new Error("unexpected charge");
							},
							async query() {
								return { status: "pending" };
							},
						},
						callbacks: {
							reports: {
								verify: async ({ headers }) =>
									headers.get("x-verified") === "yes",
								handle: async ({ body }) => {
									const [eventId, amount, currency, at, account = "Operating"] =
										new TextDecoder().decode(body).split(",");
									return {
										eventId: eventId!,
										reference: "balance-only",
										response: new Response("ok"),
										facts: [
											...(eventId === "other" || eventId === "refund"
												? [
														{
															type:
																eventId === "refund"
																	? ("refund_hint" as const)
																	: ("attempt_hint" as const),
															providerReference: "remote-1",
														},
													]
												: []),
											{
												type: "balance" as const,
												account,
												money: {
													amount: Number(amount),
													currency:
														currency === "JPY"
															? ("JPY" as const)
															: ("KWD" as const),
												},
												asOf: new Date(Number(at)),
											},
										],
									};
								},
							},
						},
					};
				},
			});
		const billing = start({
			treasury: balances("bank", "wire")(),
			store: shop(),
		});
		const ctx = await billing.$context;
		expect(ctx.paymentRegistry.accountBalanceApps()).toEqual({
			provider: "treasury",
			payout: "treasury",
			collect: null,
		});
		const url = ctx.paymentRegistry.configured!.callbacks.find(
			(c) => c.name === "reports",
		)!.url;
		const post = (body: string, verified = true) =>
			billing.handler(
				new Request(url, {
					method: "POST",
					headers: { "x-verified": verified ? "yes" : "no" },
					body,
				}),
			);
		const latest = () => billing.$api.latestAccountBalance({ query: {} });
		expect(await latest()).toMatchObject({
			app: "treasury",
			read_at: null,
			accounts: [],
		});
		const ack = await billing.$api.accountBalance({
			body: { app: "treasury" },
		});
		expect(sends).toHaveLength(1);
		expect(ack).toMatchObject({
			app: "treasury",
			originator_conversation_id: sends[0],
			conversation_id: "remote-1",
		});
		const now = Date.now() - 1000;
		expect((await post(["refund", 999, "JPY", now + 1].join(","))).status).toBe(
			200,
		);
		expect(await latest()).toMatchObject({ accounts: [] });
		const first = ["first", 321, "JPY", now].join(",");
		expect((await post(first, false)).status).toBe(403);
		expect(await latest()).toMatchObject({ accounts: [] });
		expect((await post(first + ",wrong-account")).status).toBe(403);
		expect((await post(first)).status).toBe(200);
		expect((await post(first)).status).toBe(200);
		expect((await post(first.replace("321", "123"))).status).toBe(409);
		expect(
			(await post(["earlier", 444, "JPY", now - 1].join(","))).status,
		).toBe(200);
		expect((await post(["other", -10025, "KWD", now].join(","))).status).toBe(
			200,
		);
		expect(
			(await post(["expired", 999, "JPY", now - 86400000].join(","))).status,
		).toBe(200);
		expect(
			(await post(["future", 999, "JPY", now + 86400000].join(","))).status,
		).toBe(200);
		const result = await latest();
		expect(result).toMatchObject({
			app: "treasury",
			completed_at: Math.floor(now / 1000),
			accounts: [
				{ name: "Operating", available: 321, currency: "JPY" },
				{ name: "Operating", available: -10025, currency: "KWD" },
			],
		});
		expect(sends).toHaveLength(1);
		await expect(
			billing.$api.accountBalance({ body: { app: "store" } }),
		).rejects.toThrow();
		expect(sends).toHaveLength(1);
		await closeRunningSenly();
		const multi = start({
			treasury: balances("bank", "wire")(),
			reserve: balances("other", "transfer")(),
		});
		const multiContext = await multi.$context;
		expect(multiContext.paymentRegistry.accountBalanceApps()).toBeNull();
		await expect(multi.$api.accountBalance({ body: {} })).rejects.toThrow();
		await expect(
			multi.$api.latestAccountBalance({ query: {} }),
		).rejects.toThrow();
		expect(sends).toHaveLength(1);
		expect(
			await multi.$api.latestAccountBalance({ query: { app: "reserve" } }),
		).toMatchObject({ app: "reserve", accounts: [] });
		expect(
			await multi.$api.latestAccountBalance({ query: { app: "treasury" } }),
		).toEqual(result);
		expect(
			await multi.$api.accountBalance({ body: { app: "reserve" } }),
		).toMatchObject({ app: "reserve" });
		expect(sends).toHaveLength(2);
		const submit = async (id: string, amount: number, at: number) =>
			multi.handler(
				new Request(url, {
					method: "POST",
					headers: { "x-verified": "yes" },
					body: [id, amount, "JPY", at].join(","),
				}),
			);
		expect((await submit("conflict", 222, now)).status).toBe(200);
		await expect(
			multi.$api.latestAccountBalance({ query: { app: "treasury" } }),
		).rejects.toThrow();
		expect((await submit("corrected", 333, now + 1)).status).toBe(200);
		expect(
			await multi.$api.latestAccountBalance({ query: { app: "treasury" } }),
		).toMatchObject({
			accounts: [
				{ currency: "JPY", available: 333 },
				{ currency: "KWD", available: -10025 },
			],
		});
	});

	it("accepts a verified event only after storage, deduplicates races and rejects conflicting replays", async () => {
		const billing = start({ store: shop() });
		const ctx = await billing.$context;
		const url = ctx.paymentRegistry.configured!.callbacks.find(
			(c) => c.name === "event",
		)!.url;
		const post = (body: string, verified = true) =>
			billing.handler(
				new Request(url, {
					method: "POST",
					headers: { "x-verified": verified ? "yes" : "no" },
					body,
				}),
			);
		const payload = "private-provider-evidence";
		expect((await post(payload, false)).status).toBe(403);
		expect((await post("x".repeat(65537))).status).toBe(413);
		const persistence = vi
			.spyOn(ctx.internalAdapter, "createProviderEventRecord")
			.mockRejectedValueOnce(new Error("database down"));
		try {
			expect((await post(payload)).status).toBe(503);
		} finally {
			persistence.mockRestore();
		}
		expect(
			(await database.pool.query("select id from provider_event_records"))
				.rowCount,
		).toBe(0);
		const replies = await Promise.all([
			post(payload),
			post(payload),
			post(payload),
		]);
		expect(replies.map((r) => r.status)).toEqual([202, 202, 202]);
		expect((await post("different")).status).toBe(409);
		const { rows } = await database.pool.query(
			"select status,raw_payload from provider_event_records",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0].status).toBe("processing");
		expect(rows[0].raw_payload).not.toContain(payload);
		expect(
			JSON.parse(openSecret(rows[0].raw_payload, ctx.secret)),
		).toMatchObject({
			source: { registration: "store", account: "store-one", mode: "test" },
			evidence: payload,
			facts: [{ kind: "attempt_hint", providerReference: "txn-1" }],
		});
		expect(
			(await database.pool.query("select id from payment_receipts")).rowCount,
		).toBe(0);
	});
	it("blocks checkout and readiness when a pin changes after startup", async () => {
		const billing = start({ merchant: shop() });
		const product = await billing.products.create({ name: "Order" });
		const price = await billing.prices.create({
			product_id: product.id,
			unit_amount: 500,
			currency: "KES",
		});
		const session = await billing.checkout.sessions.create(
			{
				mode: "PAYMENT",
				checkout: { base_url: "https://shop.example" },
				customer_email: "buyer@example.test",
				line_items: [{ price_id: price.id }],
				success_url: "/thanks",
				cancel_url: "/cancel",
			},
			{ idempotencyKey: "order-drift" },
		);
		await database.internalAdapter.pinProviderNetworkAccount({
			provider: "shop",
			network: "card",
			account: "changed",
		});
		const ready = await billing.handler(
			new Request("https://merchant.example/billing/ready"),
		);
		await expect(
			checkout(billing, session.public_token).options(),
		).rejects.toMatchObject({ errorCode: "RECEIVING_ACCOUNT_CHANGED" });
		expect(ready.status).toBe(503);
		expect(await ready.json()).toMatchObject({ reasons: ["account_guard"] });
	});

	const settleDaraja = async (useRelay: boolean) => {
		vi.stubEnv("SENLY_STUDIO", undefined);
		vi.stubEnv(
			"DARAJA_CALLBACK_TOKEN_SECRET",
			"a-test-secret-unique-to-the-store",
		);
		vi.stubEnv("DARAJA_INITIATOR_NAME", "tester");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "test-credential");
		vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
		const reversal = {
			ConversationID: "conversation",
			OriginatorConversationID: "originator",
		};
		const reversals: unknown[] = [];
		let resultUrl = "";
		let callback = "";
		const ids = {
			MerchantRequestID: "merchant-1",
			CheckoutRequestID: "checkout-1",
		};
		const providers = { mobile: daraja(), shop: shop({ channel: "card" }) };
		const respond = async (url: string, init: RequestInit) => {
			if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
				throw new Error("Unexpected network destination");
			if (init.method === "GET")
				return Response.json({ access_token: "token", expires_in: 3600 });
			if (url.endsWith("/query"))
				return Response.json({ ...ids, ResponseCode: "0", ResultCode: "0" });
			if (url.endsWith("/reversal/v1/request")) {
				const body = JSON.parse(String(init.body));
				resultUrl = body.ResultURL;
				reversals.push(body);
				return Response.json({
					...reversal,
					ResponseCode: "0",
					ResponseDescription: "Accepted",
				});
			}
			callback = JSON.parse(String(init.body)).CallBackURL;
			return Response.json({ ...ids, ResponseCode: "0" });
		};
		const relay = useRelay ? await behindRelay(providers, respond) : null;
		if (!relay) vi.stubGlobal("fetch", respond);
		const billing = relay?.billing ?? start(providers);
		const deliver = (request: Request, remoteAddress: string) =>
			relay
				? relay.deliver(request, remoteAddress)
				: billing.handler(request, { remoteAddress });
		const { paymentRegistry } = await billing.$context;
		const { payments } = paymentRegistry.configured!;
		const quote = {
			sessionId: "session",
			money: { amount: 15000, currency: "KES" as const },
		};
		const [mobile, card] = payments.options(quote);
		expect([mobile?.label, card?.label]).toEqual(["M-PESA", "Card"]);
		expect(
			payments
				.options({ ...quote, money: { amount: 151, currency: "KES" } })
				.map((o) => o.label),
		).toEqual(["Card"]);
		const product = await billing.products.create({ name: "Test purchase" });
		const price = await billing.prices.create({
			product_id: product.id,
			unit_amount: 15000,
			currency: "KES",
		});
		const { id, public_token } = await billing.checkout.sessions.create(
			{
				mode: "PAYMENT",
				checkout: { base_url: "https://shop.example" },
				customer_email: "buyer@example.test",
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/ok",
				cancel_url: "/cancel",
			},
			{ idempotencyKey: "mobile" },
		);
		const buyer = checkout(billing, public_token);
		const signal = new AbortController().signal;
		const { options } = await buyer.transport.paymentOptions(signal);
		expect(options[0]).toMatchObject({
			type: "mobile_money",
			networks: [{ id: "mpesa", name: "M-PESA" }],
		});
		await expect(
			buyer.pay(
				{
					selection: {
						type: "mobile_money",
						channel: "prompt",
						network: "mpesa",
						phone: "0712 345 678",
					},
				},
				"unquoted",
			),
		).rejects.toMatchObject({ statusCode: 400 });
		expect(callback).toBe("");
		const result = await buyer.transport.pay(
			{
				selection: {
					type: "mobile_money",
					network: "mpesa",
					channel: "prompt",
					phone: "0712 345 678",
				},
				idempotencyKey: "mobile-checkout",
			},
			signal,
		);
		expect(result.nextAction).toEqual({ type: "approve_on_phone" });
		expect(await buyer.transport.attempt(signal)).toMatchObject({
			type: "mobile_money",
			stage: "awaiting_approval",
		});
		expect(new URL(callback).pathname).toMatch(
			/^\/billing\/scopes\/[a-f0-9]+\/providers\/mobile\/stk$/,
		);
		const notify = (remoteAddress: string) =>
			deliver(
				new Request(callback, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						Body: {
							stkCallback: {
								...ids,
								ResultCode: 0,
								ResultDesc: "Success",
								CallbackMetadata: {
									Item: [
										{ Name: "PhoneNumber", Value: "254712345678" },
										{ Name: "TransactionDate", Value: 20261223123456 },
										{ Name: "Amount", Value: 150 },
										{ Name: "MpesaReceiptNumber", Value: "ABC1234567" },
									],
								},
							},
						},
					}),
				}),
				remoteAddress,
			);
		expect((await notify("203.0.113.1")).status).toBe(403);
		for (let i = 0; i < 2; i++)
			expect(await (await notify("196.201.214.200")).json()).toMatchObject({
				ResultCode: 0,
			});
		await relay?.delivered(2);
		expect(
			(
				await database.pool.query(
					"select id from provider_event_records where provider='mobile'",
				)
			).rowCount,
		).toBe(1);
		const ctx = await billing.$context;
		const current = await billing.checkout.sessions.retrieve({ id });
		const intent = await ctx.internalAdapter.findPaymentIntentById(
			current.payment_intent_id!,
		);
		await handleAttemptCheck(
			{ attempt_id: intent!.latest_attempt!.id, network: "mpesa" },
			{
				context: ctx,
				internalAdapter: ctx.internalAdapter,
				adapter: ctx.adapter,
				apiVersion: ctx.options.version,
			},
		);
		expect(await buyer.transport.attempt(signal)).toMatchObject({
			type: "mobile_money",
			stage: "succeeded",
		});
		expect(
			(
				await database.pool.query(
					"select provider_transaction_id,amount::int,currency from payment_receipts",
				)
			).rows,
		).toEqual([
			{ provider_transaction_id: "ABC1234567", amount: 15000, currency: "KES" },
		]);
		const order = await refundsFor({ billing, ctx, id });
		const refund = await order.create();
		await billing.refunds.process({ id: refund.id });
		await order.send(refund.id);
		expect(reversals).toMatchObject([
			{ TransactionID: "ABC1234567", Amount: 150 },
		]);
		await order.check(refund.id);
		expect((await billing.refunds.retrieve({ id: refund.id })).status).toBe(
			"PROCESSING",
		);
		const reversed = (remoteAddress: string) =>
			deliver(
				new Request(resultUrl, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						Result: {
							...reversal,
							ResultCode: 0,
							ResultType: 0,
							ResultDesc: "Success",
							TransactionID: "REV1234567",
							ResultParameters: {
								ResultParameter: [
									{ Key: "OriginalTransactionID", Value: "ABC1234567" },
									{ Key: "Amount", Value: 150 },
									{ Key: "TransCompletedTime", Value: 20261223123556 },
								],
							},
						},
					}),
				}),
				remoteAddress,
			);
		expect((await reversed("203.0.113.1")).status).toBe(403);
		for (let i = 0; i < 2; i++)
			expect((await reversed("196.201.214.200")).status).toBe(200);
		await relay?.delivered(4);
		await order.check(refund.id);
		expect(await billing.refunds.retrieve({ id: refund.id })).toMatchObject({
			status: "SUCCEEDED",
			provider: "mobile",
			provider_receipt: "REV1234567",
			amount: 15000,
			currency: "KES",
		});
	};

	it("settles Daraja prompts and reversals once and refuses untrusted callbacks", () =>
		settleDaraja(false));
	it("settles signed Daraja prompts and reversals once through the relay", () =>
		settleDaraja(true));

	it("rejects a registration that cannot fit in the event store before it opens a connection", () => {
		expect(() => start({ ["g".repeat(51)]: shop() })).toThrow(/50/);
		expect(opened).toEqual([]);
	});
	it("rejects oversized encrypted callback evidence before writing the event", async () => {
		const billing = start({ ["g".repeat(50)]: shop() });
		const ctx = await billing.$context;
		const url = ctx.paymentRegistry.configured!.callbacks.find(
			(c) => c.name === "event",
		)!.url;
		const result = await billing.handler(
			new Request(url, {
				method: "POST",
				headers: { "x-verified": "yes" },
				body: "x".repeat(50000),
			}),
		);
		expect(result.status).toBe(413);
		expect(
			(await database.pool.query("select id from provider_event_records"))
				.rowCount,
		).toBe(0);
	});

	it.each([15000, 15100])(
		"verifies a Daraja Paybill receipt against the invoice amount %i before applying it",
		async (amount) => {
			vi.stubEnv(
				"DARAJA_CALLBACK_TOKEN_SECRET",
				"a-test-secret-unique-to-the-store",
			);
			vi.stubEnv("DARAJA_C2B_ENABLED", "true");
			vi.stubEnv("DARAJA_C2B_VERIFICATION", "pull");
			let pulls = 0;
			vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
				if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
					throw new Error("Unexpected network destination");
				if (init.method === "GET")
					return Response.json({ access_token: "test", expires_in: 3599 });
				if (!url.includes("pulltransactions"))
					throw new Error("Unexpected operation");
				pulls++;
				return Response.json(
					JSON.parse(String(init.body)).OffSetValue === "0"
						? {
								ResponseCode: "1000",
								ResponseMessage: "Success",
								Response: [
									[
										{
											transactionId: receipt,
											billreference: reference,
											amount: "150.00",
											trxDate: time.toISOString(),
											transactiontype: "c2b-pay-bill-debit",
										},
									],
								],
							}
						: {
								ResponseCode: "1001",
								ResponseMessage: "No transactions",
								Response: "[[]]",
							},
				);
			});
			const billing = start({ mobile: daraja() });
			const ctx = await billing.$context;
			const store = ctx.internalAdapter;
			const customer = await billing.customers.create({
				first_name: "Invoice",
				last_name: "Customer",
				email: "invoice@example.com",
				phone_number: "+254712345678",
			});
			const draft = await store.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await store.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: amount,
				currency: "KES",
			});
			await store.finalizeInvoice(draft.id);
			const invoice = await store.findInvoiceById(draft.id);
			const reference = invoice!.number;
			const time = new Date(Math.floor(Date.now() / 1000) * 1000);
			const receipt = "RKL51ZDR4F";
			const route = ctx.paymentRegistry.configured!.callbacks.find(
				(c) => c.name === "c2bConfirmation",
			)!;
			const post = () =>
				billing.handler(
					new Request(route.url, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							TransactionType: "Pay Bill",
							TransID: receipt,
							TransTime: new Date(time.getTime() + 10800000)
								.toISOString()
								.replace(/\D/g, "")
								.slice(0, 14),
							TransAmount: "150.00",
							BusinessShortCode: "600000",
							BillRefNumber: reference,
							InvoiceNumber: "",
							OrgAccountBalance: "150.00",
							ThirdPartyTransID: "",
							MSISDN: "2547 ***** 126",
							FirstName: "Test",
						}),
					}),
					{ remoteAddress: "196.201.214.200" },
				);
			const queue = ctx.internalQueues!.payment;
			await queue.pause();
			try {
				expect((await post()).status).toBe(200);
				expect(pulls).toBe(0);
				const incoming = await store.findPaymentReceiptByProviderTransactionId(
					"mobile",
					"mpesa",
					receipt,
				);
				expect(incoming?.review_reason).toBe("unverified");
				const job = await queue.getJob(receiptVerifyJobId(incoming!.id));
				if (!job || job.data.type !== "receipt_verify")
					throw new Error("Missing receipt verification job");
				const data = job.data.data;
				await job.remove();
				const verify = () =>
					handleReceiptVerify(data, {
						context: ctx,
						internalAdapter: store,
						adapter: ctx.adapter,
						apiVersion: ctx.options.version,
					});
				await verify();
				expect(pulls).toBe(2);
				const saved = await store.findPaymentReceiptById(incoming!.id);
				const updated = await store.findInvoiceById(draft.id);
				expect(saved?.status).toBe("SETTLED");
				expect(updated?.status).toBe(amount === 15000 ? "PAID" : "OPEN");
				expect(updated?.amount_paid).toBe(15000);
				expect(updated?.amount_due).toBe(amount === 15000 ? 0 : 100);
				await verify();
				expect(pulls).toBe(2);
			} finally {
				await queue.resume();
			}
		},
	);

	it.each([
		"disabled",
		"mismatch",
		"unknown",
		"account_drift",
		"tampered",
		"lowercase",
		"confirmed",
	] as const)(
		"records an unsolicited transfer once and requires independent proof (%s)",
		async (scenario) => {
			let reference = "bill-1";
			let receipt = "transfer-1";
			const bank = definePaymentProvider({
				id: "inbound",
				name: "Inbound",
				version: 1,
				methods: {
					bank: {
						type: "bank",
						name: "Bank",
						network: "bank",
						flow: "HOSTED",
						currencies: ["KES"],
					},
				},
				callbacks: {
					incoming: { type: "event", method: "POST", path: "/incoming" },
				},
				create() {
					return {
						account: "merchant",
						verifyTransfer:
							scenario === "disabled"
								? undefined
								: async (transfer) => {
										if (scenario === "account_drift")
											await database.internalAdapter.pinProviderNetworkAccount({
												provider: "inbound",
												network: "bank",
												account: "different",
											});
										if (scenario === "mismatch")
											Reflect.set(
												transfer.value,
												"baseUnits",
												transfer.value.baseUnits + 1n,
											);
										return { ...transfer, trust: "final" };
									},
						collect: {
							async send() {
								throw new Error("unexpected send");
							},
							async query() {
								return { status: "pending" };
							},
						},
						callbacks: {
							incoming: {
								verify: async ({ headers }) =>
									headers.get("x-verified") === "yes",
								handle: async ({ body }) => ({
									eventId: receipt,
									response: new Response(null, { status: 202 }),
									facts: [
										{
											type: "transfer",
											transactionId: "transfer-1",
											account: "merchant",
											network: "bank",
											receipt,
											asset: "KES",
											trust: "seen",
											reference,
											occurredAt,
											value: {
												baseUnits: BigInt(new TextDecoder().decode(body)),
												currency: "KES",
												decimals: 2,
											},
										},
									],
								}),
							},
						},
					};
				},
			});
			const app = start({ bank: bank() }, "live");
			const ctx = await app.$context;
			const customer = await app.customers.create({
				first_name: "Incoming",
				last_name: "Customer",
				email: "incoming@example.com",
				phone_number: "+254712345678",
			});
			const occurredAt = new Date();
			if (scenario !== "unknown") reference = customer.account_reference!;
			if (scenario === "lowercase") reference = reference.toLowerCase();
			const url = ctx.paymentRegistry.configured!.callbacks[0]!.url;
			const post = (body: string) =>
				app.handler(
					new Request(url, {
						method: "POST",
						headers: { "x-verified": "yes" },
						body,
					}),
				);
			expect((await post("1200")).status).toBe(202);
			expect((await post("1200")).status).toBe(202);
			const rows = (
				await database.pool.query(
					"select id,provider,network,status,review_reason,amount,currency,payment_intent_id from payment_receipts",
				)
			).rows;
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				provider: "bank",
				network: "bank",
				status: "NEEDS_REVIEW",
				review_reason: "unverified",
				currency: "KES",
				payment_intent_id: null,
			});
			expect(Number(rows[0].amount)).toBe(1200);
			expect(
				(await database.pool.query("select id from transactions")).rowCount,
			).toBe(0);
			const jobs = (
				await ctx.internalQueues!.payment.getJobs(["waiting", "delayed"])
			).filter(
				(job) =>
					job.data.type === "receipt_verify" &&
					job.data.data.receipt_id.endsWith(rows[0].id),
			);
			expect(jobs).toHaveLength(scenario === "disabled" ? 0 : 1);
			if (scenario === "disabled") return;
			if (scenario === "tampered")
				await database.pool.query("update payment_receipts set amount = 9999");
			const verify = (id = rows[0].id) =>
				handleReceiptVerify(
					{ receipt_id: id, network: "bank", flow: "UNSOLICITED" },
					{
						context: ctx,
						internalAdapter: ctx.internalAdapter,
						adapter: ctx.adapter,
						apiVersion: ctx.options.version,
					},
				);
			if (scenario === "account_drift") {
				await expect(verify()).rejects.toMatchObject({
					errorCode: "RECEIVING_ACCOUNT_CHANGED",
				});
				expect(
					(await database.pool.query("select id from transactions")).rowCount,
				).toBe(0);
				expect(
					(await ctx.internalAdapter.findPaymentReceiptById(rows[0].id))
						?.review_reason,
				).toBe("unverified");
				return;
			}
			await Promise.all([verify(), verify()]);
			await verify();
			const saved = await ctx.internalAdapter.findPaymentReceiptById(
				rows[0].id,
			);
			const transactions = await database.pool.query(
				"select * from transactions",
			);
			if (scenario === "confirmed" || scenario === "lowercase") {
				expect(saved?.payment_intent_id).toBeTruthy();
				expect(saved?.status).toBe("SETTLED");
				expect(transactions.rowCount).toBe(1);
				const intent = await ctx.internalAdapter.findPaymentIntentById(
					saved!.payment_intent_id!,
				);
				expect(intent).toMatchObject({
					customer_id: customer.id,
					amount: 1200,
					currency: "KES",
				});
				expect((await post("1201")).status).toBe(409);
				receipt = "reissued-receipt";
				expect((await post("1200")).status).toBe(202);
				const duplicate =
					await ctx.internalAdapter.findPaymentReceiptByProviderTransactionId(
						"bank",
						"bank",
						receipt,
					);
				if (!duplicate) throw new Error("Missing second receipt");
				await verify(duplicate.id);
				const held = await ctx.internalAdapter.findPaymentReceiptById(
					duplicate.id,
				);
				expect(held).toMatchObject({
					status: "NEEDS_REVIEW",
					review_reason: "unverified",
					payment_intent_id: null,
				});
				expect(
					(await database.pool.query("select id from transactions")).rowCount,
				).toBe(1);
				expect(
					(await database.pool.query("select id from payment_intents"))
						.rowCount,
				).toBe(1);
			} else {
				expect(saved?.payment_intent_id).toBeNull();
				expect(saved?.status).toBe("NEEDS_REVIEW");
				expect(transactions.rowCount).toBe(0);
			}
		},
	);

	it("keeps verified events through migration, then replays only to the original account", async () => {
		vi.stubEnv("SENLY_INTAKE", "1");
		const intake = start({ store: shop() }, "live");
		const ctx = await intake.$context;
		const queue = ctx.internalQueues!.callbackIntake;
		const url = "https://merchant.example/billing/providers/store/event";
		const post = (verified: string) =>
			intake.handler(
				new Request(url, {
					method: "POST",
					headers: { "x-verified": verified },
					body: "evidence-at-migration",
				}),
			);
		expect((await post("no")).status).toBe(403);
		expect((await post("yes")).status).toBe(202);
		const jobs = await queue.getJobs(["waiting"]);
		expect(jobs).toHaveLength(1);
		expect(JSON.stringify(jobs[0]!.data)).not.toContain(
			"evidence-at-migration",
		);
		expect(
			(await database.pool.query("select id from provider_event_records"))
				.rowCount,
		).toBe(0);
		await intake.close();
		vi.stubEnv("SENLY_INTAKE", undefined);
		vi.stubEnv("SHOP_ACCOUNT", "different");
		const other = start({ store: shop() }, "live");
		await expect(
			replayCallbackIntake(await other.$context)(jobs[0]!),
		).rejects.toThrow(/account/);
		await other.close();
		vi.stubEnv("SHOP_ACCOUNT", "store-one");
		const live = start({ store: shop() }, "live");
		const replay = replayCallbackIntake(await live.$context);
		await replay(jobs[0]!);
		await replay(jobs[0]!);
		expect(
			(await database.pool.query("select id from provider_event_records"))
				.rowCount,
		).toBe(1);
	});
});
