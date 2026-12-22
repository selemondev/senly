import { ApiError } from "@senly/errors";
import { Currency, Price, Product, TaxBehavior } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { X402_HEALTH_PROVIDER } from "@/core/payments/x402/network-health";
import { createX402Protect } from "@/core/payments/x402/protect";
import {
	authorizationMatchKey,
	createEvmTwin,
	EVM_PROVIDER_ID,
	findEvmNetworkById,
	type StablecoinTwinTransfer,
} from "@/core/providers/stablecoins";
import { createX402Authorization } from "@/core/providers/stablecoins/x402-authorization";
import { initializeRedis, resetRedis } from "@/core/redis";
import type { PaymentContext } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const PAYER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const RESOURCE = "https://merchant.example.com/api/premium";
const VALID_SIG = `0x${"1".repeat(130)}`;
const BOGUS_SIG = `0x${"0".repeat(130)}`;

const silentLogger = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

describe.skipIf(skip !== null)(
	"x402 retry authentication, signature binding, and validity dead-zone guards (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
			initializeRedis(
				partialFake<RedisClient>({
					consume: async () => ({ admitted: true }),
				}),
			);
		}, 120_000);

		afterAll(async () => {
			resetRedis();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const setupFixture = async () => {
			const transfers: StablecoinTwinTransfer[] = [];
			const baseNet = findEvmNetworkById("base")!;
			const usdc = baseNet.assets.find(
				(asset) => asset.symbol === "USDC" && asset.x402 !== undefined,
			)!;
			const baseTwin = createEvmTwin({
				initialHeight: 100n,
				networks: [baseNet],
				transfers,
			});
			const receivingAccount = baseTwin.describe().networks[0]!.accounts[0]!;
			const activeNonces = new Set<string>();
			const authorization = createX402Authorization({
				family: partialFake<
					Parameters<typeof createX402Authorization>[0]["family"]
				>({
					canonicalAddress: (_n: string, value: string) => value.toLowerCase(),
					authorizationState: async () => false,
				}),
				networks: [
					{ network: baseNet, assets: [usdc], receivingAccount, sources: 1 },
				],
				pool: partialFake<
					Parameters<typeof createX402Authorization>[0]["pool"]
				>({
					runAcrossSources: async (_network, fn, signal) => ({
						source: 0,
						value: await fn(0, signal),
					}),
				}),
			})!;
			const twin = {
				...baseTwin,
				collect: {
					...baseTwin.collect!,
					lookup: async (
						input: Parameters<
							NonNullable<typeof baseTwin.collect>["lookup"]
						>[0],
						signal: AbortSignal,
					) => {
						const result = await baseTwin.collect!.lookup(input, signal);
						const addNonceKeys = <T extends { matchKeys: readonly string[] }>(
							transfersList: readonly T[],
						): T[] =>
							transfersList.map((transfer) => ({
								...transfer,
								matchKeys: [
									...transfer.matchKeys,
									...[...activeNonces].map((nonce) =>
										authorizationMatchKey({
											assetId: usdc.id,
											payer: PAYER,
											nonce,
										}),
									),
								],
							}));
						if (result.status === "final") {
							return {
								...result,
								transfers: addNonceKeys(result.transfers),
							};
						}
						if (result.status === "pending") {
							return {
								...result,
								transfers: addNonceKeys(result.transfers),
							};
						}
						return result;
					},
				},
				authorization: {
					...authorization,
					check: async () => [
						{ id: "x402-token", status: "pass" as const, code: null },
					],
				},
			};
			const registry = new ProviderRegistry().register(twin);
			const nowDate = new Date();
			await kit.pool.query(
				`insert into provider_network_health (provider, network, status, hold_settlement, checked_at, healthy_since, updated_at)
				 values ($1, 'base', 'healthy', false, $2, $2, $2), ($3, 'eip155:8453', 'healthy', false, $2, $2, $2)`,
				[EVM_PROVIDER_ID, nowDate, X402_HEALTH_PROVIDER],
			);

			const createAgent = async (email: string, phoneNumber: string) => {
				const customer = await kit.internalAdapter.createCustomer({
					email,
					first_name: "Agent",
					phone_number: phoneNumber,
				});
				const identity = await kit.internalAdapter.createAgentIdentity({
					name: email,
					external_id: customer.id,
				});
				const policy = await kit.internalAdapter.createAgentAuthorizationPolicy(
					{
						agent_identity_id: identity.id,
						name: "Default policy",
						active: true,
						allowed_providers: [EVM_PROVIDER_ID],
						required_approvals: 1,
						approval_window_minutes: 60,
						limits: [
							{
								currency: Currency.USD,
								max_amount: 100_000,
							},
						],
					},
				);
				return {
					customer_id: customer.id,
					agent_identity_id: identity.id,
					authorization_policy_id: policy.id,
				};
			};

			const victim = await createAgent("victim@example.com", "+254700222333");
			const otherAgent = await createAgent(
				"other@example.com",
				"+254700222334",
			);

			const product = await kit.internalAdapter.createProduct({
				name: "Paid API",
				type: Product.SERVICE,
				active: true,
			});
			const price = await kit.internalAdapter.createPrice({
				product_id: product.id,
				unit_amount: 500,
				currency: Currency.USD,
				type: Price.ONE_TIME,
				pricing_model: "FLAT",
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});

			let verifyCalls = 0;
			let settleCalls = 0;
			let settleBehavior: "pending" | "reject" | "succeed" = "pending";
			const txHash = `0x${"b".repeat(64)}`;

			const facilitator = {
				origin: "https://facilitator.example.com",
				supported: async () => ({
					ok: true as const,
					value: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }],
				}),
				verify: async () => {
					verifyCalls += 1;
					return { ok: true as const, value: { isValid: true, payer: PAYER } };
				},
				settle: async () => {
					settleCalls += 1;
					if (settleBehavior === "reject") {
						return {
							ok: true as const,
							value: {
								success: false,
								errorReason: "invalid_signature",
								transaction: "",
								network: "eip155:8453",
							},
						};
					}
					if (settleBehavior === "pending") {
						return {
							ok: true as const,
							value: {
								success: false,
								errorReason: "settlement_pending",
								transaction: txHash,
								network: "eip155:8453",
							},
						};
					}
					return {
						ok: true as const,
						value: {
							success: true,
							transaction: txHash,
							network: "eip155:8453",
						},
					};
				},
				shutdown: () => undefined,
			};

			const context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION, rateLimit: { enabled: false } },
				version: DEFAULT_VERSION,
				appName: "x402-sec-test",
				secret: "x402-sec-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: registry,
				x402Facilitator: facilitator,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: silentLogger,
			});

			let handlerCalls = 0;
			const protect = createX402Protect(async () => context, {
				price: price.id,
				identify: async (request) => {
					const token = request.headers.get("authorization");
					if (token === "Bearer victim") return victim;
					if (token === "Bearer other") return otherAgent;
					throw new ApiError("Authentication required", "UNAUTHORIZED", 401);
				},
				handler: async () => {
					handlerCalls += 1;
					return Response.json({ secret: "paid-data" });
				},
			});

			const unpaidRes = await protect(
				new Request(RESOURCE, { method: "POST" }),
			);
			expect(unpaidRes.status).toBe(402);
			const requiredHeader = unpaidRes.headers.get("PAYMENT-REQUIRED")!;
			const requiredBody = z
				.object({ accepts: z.array(z.looseObject({})) })
				.parse(
					JSON.parse(Buffer.from(requiredHeader, "base64").toString("utf8")),
				);
			const accepted = requiredBody.accepts[0]!;

			const makeHeader = (input: {
				nonce: string;
				signature: string;
				validBeforeSec: number;
			}) =>
				Buffer.from(
					JSON.stringify({
						x402Version: 2,
						resource: { url: RESOURCE },
						accepted,
						payload: {
							signature: input.signature,
							authorization: {
								from: PAYER,
								to: receivingAccount,
								value: "5000000",
								validAfter: "0",
								validBefore: String(input.validBeforeSec),
								nonce: input.nonce,
							},
						},
					}),
				).toString("base64");

			const postPaid = (header: string, authHeader?: string) => {
				const headers = new Headers({
					"payment-signature": header,
				});
				if (authHeader !== undefined) headers.set("authorization", authHeader);
				return protect(new Request(RESOURCE, { method: "POST", headers }));
			};

			return {
				transfers,
				baseNet,
				usdc,
				receivingAccount,
				activeNonces,
				victim,
				otherAgent,
				txHash,
				makeHeader,
				postPaid,
				setSettleBehavior: (mode: "pending" | "reject" | "succeed") => {
					settleBehavior = mode;
				},
				counts: () => ({ verifyCalls, settleCalls, handlerCalls }),
			};
		};

		test("unauthenticated caller and different agent cannot hijack an UNCONFIRMED payment; victim still delivers 200", async () => {
			const fx = await setupFixture();
			const nonce = `0x${"a".repeat(64)}`;
			fx.activeNonces.add(nonce);
			const validBeforeSec = Math.floor(Date.now() / 1000) + 90;
			const victimHeader = fx.makeHeader({
				nonce,
				signature: VALID_SIG,
				validBeforeSec,
			});

			const first = await fx.postPaid(victimHeader, "Bearer victim");
			expect(first.status).toBe(503);

			fx.transfers.push({
				network: fx.baseNet.id,
				assetId: fx.usdc.id,
				txId: fx.txHash,
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 5_000_000n,
				references: [],
				blockRef: 102n,
				blockTime: new Date(),
				status: "final",
			});

			const unauthHeader = fx.makeHeader({
				nonce,
				signature: "",
				validBeforeSec,
			});
			const unauthRes = await fx.postPaid(unauthHeader);
			expect(unauthRes.status).toBe(401);

			const otherRes = await fx.postPaid(victimHeader, "Bearer other");
			expect(otherRes.status).toBe(409);

			const bogusSigRes = await fx.postPaid(
				fx.makeHeader({ nonce, signature: BOGUS_SIG, validBeforeSec }),
				"Bearer victim",
			);
			expect(bogusSigRes.status).toBe(400);
			expect(fx.counts().handlerCalls).toBe(1);

			const delivered = await fx.postPaid(victimHeader, "Bearer victim");
			expect(delivered.status).toBe(200);
			expect(await delivered.json()).toEqual({ secret: "paid-data" });
		});

		test("forged signature on a VERIFIED payment cannot grief-void it via facilitator /settle", async () => {
			const fx = await setupFixture();
			const nonce = `0x${"c".repeat(64)}`;
			fx.activeNonces.add(nonce);
			const validBeforeSec = Math.floor(Date.now() / 1000) + 90;
			const victimHeader = fx.makeHeader({
				nonce,
				signature: VALID_SIG,
				validBeforeSec,
			});
			fx.setSettleBehavior("pending");
			await fx.postPaid(victimHeader, "Bearer victim");

			await kit.pool.query(
				"update x402_payments set status = 'VERIFIED', send_status = 'not_sent', facilitator_transaction = null where nonce = $1",
				[nonce],
			);

			fx.setSettleBehavior("reject");
			const settlesBefore = fx.counts().settleCalls;
			const grief = await fx.postPaid(
				fx.makeHeader({ nonce, signature: BOGUS_SIG, validBeforeSec }),
				"Bearer victim",
			);
			expect(grief.status).toBe(400);
			expect(fx.counts().settleCalls).toBe(settlesBefore);

			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from x402_payments where nonce = $1",
				[nonce],
			);
			expect(rows[0]?.status).toBe("VERIFIED");
		});

		test("revoked agent identity cannot claim delivery on retry", async () => {
			const fx = await setupFixture();
			const nonce = `0x${"d".repeat(64)}`;
			fx.activeNonces.add(nonce);
			const validBeforeSec = Math.floor(Date.now() / 1000) + 90;
			const victimHeader = fx.makeHeader({
				nonce,
				signature: VALID_SIG,
				validBeforeSec,
			});

			const first = await fx.postPaid(victimHeader, "Bearer victim");
			expect(first.status).toBe(503);

			fx.transfers.push({
				network: fx.baseNet.id,
				assetId: fx.usdc.id,
				txId: fx.txHash,
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 5_000_000n,
				references: [],
				blockRef: 102n,
				blockTime: new Date(),
				status: "final",
			});

			await kit.pool.query(
				"update agent_identities set status = 'REVOKED' where id = $1",
				[stripPrefix(fx.victim.agent_identity_id)],
			);

			const retry = await fx.postPaid(victimHeader, "Bearer victim");
			expect(retry.status).toBe(409);
			expect(fx.counts().handlerCalls).toBe(1);
		});

		test("validBefore inside the 20s settle margin is rejected 400 before verify and leaves zero orphaned rows", async () => {
			const fx = await setupFixture();
			const nonce = `0x${"e".repeat(64)}`;
			const validBeforeSec = Math.floor(Date.now() / 1000) + 10;
			const header = fx.makeHeader({
				nonce,
				signature: VALID_SIG,
				validBeforeSec,
			});

			const response = await fx.postPaid(header, "Bearer victim");
			expect(response.status).toBe(400);
			const body = z
				.object({ error: z.object({ code: z.string().optional() }).optional() })
				.parse(await response.json());
			expect(body.error?.code).toBe("X402_PAYMENT_INVALID");
			expect(fx.counts().verifyCalls).toBe(0);

			const { rows: x402Rows } = await kit.pool.query(
				"select id from x402_payments",
			);
			const { rows: intentRows } = await kit.pool.query(
				"select id from payment_intents",
			);
			expect(x402Rows).toHaveLength(0);
			expect(intentRows).toHaveLength(0);
		});
	},
);
