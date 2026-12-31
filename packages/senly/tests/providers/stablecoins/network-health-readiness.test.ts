import { ProviderUnavailableError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { createProviderRegistry } from "@senly/provider";
import {
	createEvmAdapter,
	createEvmFamily,
	EVM_PROVIDER_ID,
	type HexString,
	type ViemModule,
	type ViemPublicClient,
} from "@senly/provider/evm";
import {
	createChainAdapter,
	foldSourceChecks,
	findEvmNetworkById,
} from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { Currency, EventsEnum } from "@senly/shared";
import { describe, expect, it, vi } from "vitest";

import { checkoutOptions } from "@/core/api/routes/checkout-sessions/configured";
import {
	buildBuyerAttemptView,
	buildBuyerPaymentOptions,
} from "@/core/api/routes/pay/buyer-views";
import { now, runWithClock } from "@/core/context/clock";
import type {
	ProviderNetworkHealthRecord,
	RecordProviderNetworkHealthInput,
} from "@/core/db/adapters/internal/provider-network-health";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { PAYMENT_NETWORK_STALLED } from "@/core/payments/contract";
import { filterBuyerPaymentOptions } from "@/core/payments/observe/network-availability";
import {
	DROPPED_RECEIPT_WATCH_GRACE_MS,
	NETWORK_CHECK_HEALTHY_EVERY_MS,
	NETWORK_CHECK_UNHEALTHY_EVERY_MS,
	RECEIPT_RECHECK_AFTER_MS,
	UNAVAILABLE_CHECK_RETRY_MS,
	UNAVAILABLE_CHECKS_ALERT_AFTER_MS,
	WORKER_HEARTBEAT_TTL_MS,
} from "@/core/payments/observe/thresholds";
import {
	hasWorkerHeartbeat,
	startWorkerHeartbeats,
	workerHeartbeatKey,
} from "@/core/payments/observe/worker-heartbeat";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { loadProviders } from "@/core/providers/load";
import { providerScope } from "@/core/providers/scope";
import {
	handleAttemptExpire,
	type NeutralJobDependencies,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	applyDroppedReceiptGrace,
	handleNetworkCheck,
	handleObserve,
	handleReceiptRecheck,
	handleReceiptVerify,
} from "@/core/queue/workers/neutral-receipts";
import type { CheckoutSessionResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";

const RECEIVING_ADDRESS = "0x1111111111111111111111111111111111111111";
const PAYER_ADDRESS = "0x2222222222222222222222222222222222222222";
const BLOCK_HASH_1: HexString =
	"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TX_HASH_1: HexString =
	"0x1111111111111111111111111111111111111111111111111111111111111111";
const IMPL_WORD_A: HexString =
	"0x000000000000000000000000abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const IMPL_WORD_B: HexString =
	"0x000000000000000000000000fedcbafedcbafedcbafedcbafedcbafedcbafedc";
const DEFAULT_RUNTIME_CODE: HexString = "0x6000";

const uint256Word = (value: bigint): HexString =>
	`0x${value.toString(16).padStart(64, "0")}`;

const baseNetwork = () => {
	const found = findEvmNetworkById("base");
	if (!found) throw new Error("Missing base registry network");
	return found;
};

const ethereumNetwork = () => {
	const found = findEvmNetworkById("ethereum");
	if (!found) throw new Error("Missing ethereum registry network");
	return found;
};

const createMemoryRedis = () => {
	const store = new Map<string, { value: unknown; expiresAt: number | null }>();
	let currentNowMs = Date.now();

	const getLive = (key: string) => {
		const entry = store.get(key);
		if (!entry) return null;
		if (entry.expiresAt !== null && entry.expiresAt <= currentNowMs) {
			store.delete(key);
			return null;
		}
		return entry.value;
	};

	const redis: RedisClient = {
		prefixKey: (key) => `senly:${key}`,
		get: async <T>(key: string) => {
			// SAFETY: in-memory test Redis returns the value stored by the caller for this key.
			return getLive(key) as T | null;
		},
		set: async (key, value, ttlMs) => {
			store.set(key, {
				value,
				expiresAt: ttlMs !== undefined ? currentNowMs + ttlMs : null,
			});
		},
		delIfValue: async (key, value) => {
			if (getLive(key) !== value) return false;
			store.delete(key);
			return true;
		},
		del: async (key) => {
			store.delete(key);
		},
		consume: async () => ({
			admitted: true,
			count: 1,
			remaining: 99,
			reset: currentNowMs + 60_000,
		}),
		consumeAll: async () => [],
		getRawClient: () => ({}),
	};

	return {
		redis,
		store,
		setNowMs: (ms: number) => {
			currentNowMs = ms;
		},
		advanceMs: (ms: number) => {
			currentNowMs += ms;
		},
	};
};

const createHealthStore = () => {
	const rows = new Map<string, ProviderNetworkHealthRecord>();
	const keyOf = (provider: string, network: string) => `${provider}:${network}`;

	return {
		rows,
		findProviderNetworkHealth: async (provider: string, network: string) =>
			rows.get(keyOf(provider, network)) ?? null,
		listProviderNetworkHealth: async () => [...rows.values()],
		listPaymentReceiptsInReview: async () => [],
		recordProviderNetworkHealth: async (
			input: RecordProviderNetworkHealthInput,
		) => {
			const key = keyOf(input.provider, input.network);
			const existing = rows.get(key) ?? null;
			if (input.outcome === "inconclusive") {
				if (!existing) {
					return {
						record: null,
						previousStatus: null,
						previousOutageStartedAt: null,
						transition: "unchanged" as const,
						outageDurationMs: 0,
					};
				}
				const updated: ProviderNetworkHealthRecord = {
					...existing,
					checked_at: input.checkedAt,
					updated_at: input.checkedAt,
				};
				rows.set(key, updated);
				return {
					record: updated,
					previousStatus: existing.status,
					previousOutageStartedAt: existing.outage_started_at,
					transition: "unchanged" as const,
					outageDurationMs: 0,
				};
			}
			if (input.outcome === "passed") {
				if (!existing) {
					const created: ProviderNetworkHealthRecord = {
						provider: input.provider,
						network: input.network,
						status: "healthy",
						code: null,
						checked_at: input.checkedAt,
						healthy_since: input.checkedAt,
						outage_started_at: null,
						updated_at: input.checkedAt,
					};
					rows.set(key, created);
					return {
						record: created,
						previousStatus: null,
						previousOutageStartedAt: null,
						transition: "became_healthy" as const,
						outageDurationMs: 0,
					};
				}
				const wasUnhealthy = existing.status === "unhealthy";
				const outageDurationMs =
					wasUnhealthy && existing.outage_started_at
						? Math.max(
								0,
								input.checkedAt.getTime() -
									existing.outage_started_at.getTime(),
							)
						: 0;
				const updated: ProviderNetworkHealthRecord = {
					...existing,
					status: "healthy",
					code: null,
					checked_at: input.checkedAt,
					healthy_since: wasUnhealthy
						? input.checkedAt
						: (existing.healthy_since ?? input.checkedAt),
					outage_started_at: null,
					updated_at: input.checkedAt,
				};
				rows.set(key, updated);
				return {
					record: updated,
					previousStatus: existing.status,
					previousOutageStartedAt: existing.outage_started_at,
					transition: wasUnhealthy
						? ("recovered" as const)
						: ("unchanged" as const),
					outageDurationMs,
				};
			}
			const wasHealthy = existing?.status === "healthy";
			const updated: ProviderNetworkHealthRecord = {
				provider: input.provider,
				network: input.network,
				status: "unhealthy",
				code: input.code,
				hold_settlement: input.holdSettlement ?? false,
				checked_at: input.checkedAt,
				healthy_since: null,
				outage_started_at:
					!existing || wasHealthy
						? input.checkedAt
						: (existing.outage_started_at ?? input.checkedAt),
				updated_at: input.checkedAt,
			};
			rows.set(key, updated);
			return {
				record: updated,
				previousStatus: existing?.status ?? null,
				previousOutageStartedAt: existing?.outage_started_at ?? null,
				transition:
					!existing || wasHealthy
						? ("became_unhealthy" as const)
						: ("unchanged" as const),
				outageDurationMs: 0,
			};
		},
	};
};

const createFakeViemForClients = (
	clients: readonly ViemPublicClient[],
): ViemModule => {
	let index = 0;
	return {
		createPublicClient: () => {
			const client = clients[index] ?? clients[0]!;
			index += 1;
			return client;
		},
		http: () => ({}),
		parseAbiItem: () => ({ type: "event", name: "Transfer" }),
		decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
	};
};

const createHealthyEvmClient = (overrides?: {
	chainId?: number;
	latestTimestamp?: bigint;
	finalizedTimestamp?: bigint;
	finalizedNumber?: bigint;
	historyError?: Error;
	code?: HexString;
	decimals?: bigint;
	paused?: bigint;
	blacklisted?: bigint;
	basisPointsRate?: bigint;
	eip1967Slot?: HexString;
	onCall?: (data: HexString) => HexString | undefined;
}): ViemPublicClient => {
	const nowSec = BigInt(Math.floor(Date.now() / 1000));
	const finalizedNumber = overrides?.finalizedNumber ?? 500n;
	return {
		getChainId: async () => overrides?.chainId ?? 8453,
		getBlock: async (args) => {
			if ("blockTag" in args && args.blockTag === "finalized") {
				return {
					number: finalizedNumber,
					hash: BLOCK_HASH_1,
					timestamp: overrides?.finalizedTimestamp ?? nowSec - 60n,
				};
			}
			if ("blockTag" in args && args.blockTag === "latest") {
				return {
					number: finalizedNumber + 10n,
					hash: BLOCK_HASH_1,
					timestamp: overrides?.latestTimestamp ?? nowSec - 5n,
				};
			}
			if ("blockNumber" in args && overrides?.historyError) {
				throw overrides.historyError;
			}
			return {
				number: "blockNumber" in args ? args.blockNumber : finalizedNumber,
				hash: BLOCK_HASH_1,
				timestamp: nowSec - 120n,
			};
		},
		getLogs: async () => [],
		getTransactionReceipt: async () => ({
			status: "success",
			blockNumber: finalizedNumber,
			blockHash: BLOCK_HASH_1,
			transactionHash: TX_HASH_1,
			logs: [],
		}),
		getCode: async () => overrides?.code ?? DEFAULT_RUNTIME_CODE,
		call: async ({ data }) => {
			if (overrides?.onCall) {
				return { data: overrides.onCall(data) };
			}
			const selector = data.slice(0, 10).toLowerCase();
			if (selector === "0x313ce567") {
				return { data: uint256Word(overrides?.decimals ?? 6n) };
			}
			if (selector === "0x5c975abb") {
				return { data: uint256Word(overrides?.paused ?? 0n) };
			}
			if (selector === "0xfe575a87" || selector === "0xe47d6060") {
				return { data: uint256Word(overrides?.blacklisted ?? 0n) };
			}
			if (selector === "0xdd644f72") {
				return { data: uint256Word(overrides?.basisPointsRate ?? 0n) };
			}
			return { data: uint256Word(0n) };
		},
		getStorageAt: async () => overrides?.eip1967Slot ?? IMPL_WORD_A,
	};
};

const createTransactionalDbAdapter = (): DBAdapter =>
	partialFake<DBAdapter>({
		transaction: async (callback) =>
			callback(partialFake<DBTransactionAdapter>({})),
	});

const createCapturingLogger = () => {
	const entries: Array<{ level: string; message: string; fields?: object }> =
		[];
	const info: PublicLogger["info"] = (message, fields) => {
		entries.push({ level: "info", message, fields });
	};
	const warn: PublicLogger["warn"] = (message, fields) => {
		entries.push({ level: "warn", message, fields });
	};
	const error: PublicLogger["error"] = (message, fields) => {
		entries.push({
			level: "error",
			message: message instanceof Error ? message.message : String(message),
			fields,
		});
	};
	const logger = partialFake<PublicLogger>({
		info,
		warn,
		error,
	});
	return { logger, entries };
};

describe("Stablecoin network health, worker heartbeat, outage recovery, and post-settle recheck", () => {
	it("keeps NetworkReport status-free", async () => {
		const report = await loadProviders({
			catalog: STABLECOIN_CATALOG,
			env: {},
			baseURL: null,
			storedMode: null,
		});
		for (const provider of report.providers) {
			for (const network of provider.networks) {
				expect("status" in network).toBe(false);
			}
		}
	});

	it("offers registered transfers only while workers and network checks are healthy", async () => {
		const net = baseNetwork();
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([createHealthyEvmClient()]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc.base-1.internal"],
					assets: net.assets,
				},
			],
		});
		const payments = await createProviderRegistry({
			providers: {},
			mode: "test",
			baseURL: "https://merchant.example",
		});
		const registry = new ProviderRegistry(null, {}, payments).register(adapter);
		expect(registry.networkAccount(EVM_PROVIDER_ID, "base")).toBe(
			RECEIVING_ADDRESS,
		);
		const { redis } = createMemoryRedis();
		const health = createHealthStore();
		const ctx = partialFake<PaymentContext>({
			version: "2026-12-27",
			paymentRegistry: registry,
			options: { walletConnectProjectId: "project" },
			internalAdapter: {
				findAgentOrderByCheckoutSessionId: async () => null,
				findProviderNetworkHealth: health.findProviderNetworkHealth,
			},
		});
		const session = partialFake<CheckoutSessionResponse>({
			id: "cs_merchant",
			status: "OPEN",
			mode: "PAYMENT",
			currency: Currency.USD,
			alternate_currencies: [],
			expires_at: 4_102_444_800,
		});
		const options = () =>
			providerScope.run({ catalog: [], redis }, () =>
				checkoutOptions(ctx, session, Currency.USD, 500),
			);
		const stop = await startWorkerHeartbeats({
			redis,
			paymentRegistry: registry,
		});
		try {
			expect(await options()).toEqual([]);
			await health.recordProviderNetworkHealth({
				provider: EVM_PROVIDER_ID,
				network: "base",
				outcome: "passed",
				code: null,
				checkedAt: new Date(),
			});
			expect(await options()).toMatchObject([
				{
					type: "stablecoin",
					currency: "USD",
					networks: [{ id: "base", wallet_connect_project_id: "project" }],
				},
			]);
		} finally {
			await stop();
			await registry.shutdown();
		}
	});

	it("AC 1: hides an unchecked network from payment_options and refuses confirm with PAYMENT_NETWORK_UNAVAILABLE and no attempt row", async () => {
		const net = baseNetwork();
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([createHealthyEvmClient()]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc.base-1.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);
		const healthStore = createHealthStore();
		const { redis } = createMemoryRedis();
		const createAttemptSpy = vi.fn();

		const internalAdapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			findProviderNetworkHealth: healthStore.findProviderNetworkHealth,
			createPaymentAttempt: createAttemptSpy,
		});

		const stopHeartbeat = await startWorkerHeartbeats({
			redis,
			paymentRegistry: registry,
		});
		try {
			const router = registry.router();
			const rawOptions = buildBuyerPaymentOptions(router, {
				currency: Currency.USD,
				alternateCurrencies: [],
				testClock: false,
			});
			const uncheckedOptions = await filterBuyerPaymentOptions(
				{ internalAdapter, redis },
				router,
				rawOptions,
				{ testClock: false },
			);
			expect(uncheckedOptions).toEqual([]);

			await expect(
				resolveConfirm(
					{ paymentRegistry: registry, internalAdapter, redis },
					{
						intent: { id: "pi_unchecked", amount: 500, currency: Currency.USD },
						paymentMethod: {
							type: "stablecoin",
							network: "base",
							asset: "USDC",
						},
					},
				),
			).rejects.toMatchObject({ errorCode: "PAYMENT_NETWORK_UNAVAILABLE" });
			expect(createAttemptSpy).not.toHaveBeenCalled();

			await healthStore.recordProviderNetworkHealth({
				provider: EVM_PROVIDER_ID,
				network: "base",
				outcome: "passed",
				code: null,
				checkedAt: new Date(),
			});

			const healthyOptions = await filterBuyerPaymentOptions(
				{ internalAdapter, redis },
				router,
				rawOptions,
				{ testClock: false },
			);
			expect(healthyOptions).toHaveLength(1);
			expect(healthyOptions[0]?.type).toBe("stablecoin");

			const confirmed = await resolveConfirm(
				{ paymentRegistry: registry, internalAdapter, redis },
				{
					intent: { id: "pi_healthy", amount: 500, currency: Currency.USD },
					paymentMethod: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				},
			);
			expect(confirmed.network.id).toBe("base");
		} finally {
			await stopHeartbeat();
		}
	});

	it("AC 2: marks the network unhealthy with STABLECOIN_CHAIN_MISMATCH when one of two sources reports another chain id", async () => {
		const net = baseNetwork();
		const nowMs = 1_760_000_000_000;
		const nowSec = BigInt(Math.floor(nowMs / 1000));
		const goodClient = createHealthyEvmClient({
			chainId: 8453,
			latestTimestamp: nowSec - 5n,
			finalizedTimestamp: nowSec - 60n,
		});
		const wrongChainClient = createHealthyEvmClient({
			chainId: 1,
			latestTimestamp: nowSec - 5n,
			finalizedTimestamp: nowSec - 60n,
		});

		const family = createEvmFamily({
			viem: createFakeViemForClients([goodClient, wrongChainClient]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: net.id,
					chainId: net.chainId,
					rpcUrls: ["https://rpc-a.internal", "https://rpc-b.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family,
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets,
					sources: 2,
				},
			],
		});

		const checkResult = await adapter.check(
			{ network: "base" },
			new AbortController().signal,
		);
		expect(checkResult.outcome).toBe("failed");
		expect(checkResult.code).toBe("STABLECOIN_CHAIN_MISMATCH");

		const healthStore = createHealthStore();
		const emittedEvents: Array<{ type: string; data: unknown }> = [];
		const upsertSpy = vi.fn(async () => ({}));
		const { logger } = createCapturingLogger();
		const registry = new ProviderRegistry().register(adapter);
		const internalAdapter = partialFake<InternalAdapter>({
			...healthStore,
			createEvent: async (event) => {
				emittedEvents.push({ type: event.type, data: event.data });
				return partialFake({ id: "evt_1", type: event.type, data: event.data });
			},
		});

		const runResult = await runWithClock(
			{ now: () => new Date(nowMs), testClockId: null },
			() =>
				handleNetworkCheck(
					{ provider: EVM_PROVIDER_ID, network: "base", slug: "base" },
					{
						context: partialFake<PaymentContext>({
							paymentRegistry: registry,
							logger,
						}),
						adapter: createTransactionalDbAdapter(),
						internalAdapter,
						queues: partialFake<InternalQueues>({
							payment: partialFake({ upsertJobScheduler: upsertSpy }),
						}),
						apiVersion: DEFAULT_VERSION,
					},
				),
		);

		expect(runResult.status).toBe("unhealthy");
		expect(runResult.code).toBe("STABLECOIN_CHAIN_MISMATCH");
		expect(runResult.nextEveryMs).toBe(NETWORK_CHECK_UNHEALTHY_EVERY_MS);
		expect(emittedEvents).toContainEqual(
			expect.objectContaining({
				type: EventsEnum.PROVIDER_NETWORK_UNHEALTHY,
				data: expect.objectContaining({
					provider: EVM_PROVIDER_ID,
					network: "base",
					code: "STABLECOIN_CHAIN_MISMATCH",
				}),
			}),
		);
		expect(upsertSpy).toHaveBeenCalledWith(
			"network-check-evm-base",
			{ every: NETWORK_CHECK_UNHEALTHY_EVERY_MS },
			expect.anything(),
		);
	});

	it("holds settlement only when a failing check result asks for it", () => {
		const held = foldSourceChecks([
			{
				source: 0,
				ok: true,
				results: [
					{ id: "source_0_head", status: "pass", code: null },
					{
						id: "source_0_asset",
						status: "fail",
						code: "ASSET_HELD_BY_ISSUER",
						holdSettlement: true,
					},
				],
			},
		]);
		expect(held).toMatchObject({ outcome: "failed", holdSettlement: true });

		const stalled = foldSourceChecks([
			{
				source: 0,
				ok: true,
				results: [
					{
						id: "source_0_head",
						status: "fail",
						code: PAYMENT_NETWORK_STALLED,
					},
				],
			},
		]);
		expect(stalled).toMatchObject({
			outcome: "failed",
			code: PAYMENT_NETWORK_STALLED,
			holdSettlement: false,
		});
	});

	it("AC 3: leaves health row status unchanged on an inconclusive check", async () => {
		const foldInconclusive = foldSourceChecks([
			{
				source: 0,
				ok: true,
				results: [{ id: "source_0_chain_id", status: "pass", code: null }],
			},
			{ source: 1, ok: false },
		]);
		expect(foldInconclusive.outcome).toBe("inconclusive");

		const net = baseNetwork();
		const unreachableClient = createHealthyEvmClient();
		unreachableClient.getChainId = async () => {
			throw new ProviderUnavailableError({ source: 0 });
		};
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([unreachableClient]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-down.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);
		const healthStore = createHealthStore();
		const { logger } = createCapturingLogger();
		const internalAdapter = partialFake<InternalAdapter>({
			...healthStore,
			createEvent: vi.fn(),
		});
		const deps: NeutralJobDependencies = {
			context: partialFake<PaymentContext>({
				paymentRegistry: registry,
				logger,
			}),
			adapter: createTransactionalDbAdapter(),
			internalAdapter,
			apiVersion: DEFAULT_VERSION,
		};

		const uncheckedResult = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: "base", slug: "base" },
			deps,
		);
		expect(uncheckedResult.outcome).toBe("inconclusive");
		expect(
			await healthStore.findProviderNetworkHealth(EVM_PROVIDER_ID, "base"),
		).toBeNull();

		await healthStore.recordProviderNetworkHealth({
			provider: EVM_PROVIDER_ID,
			network: "base",
			outcome: "passed",
			code: null,
			checkedAt: new Date("2026-11-27T10:00:00.000Z"),
		});
		const stillHealthy = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: "base", slug: "base" },
			deps,
		);
		expect(stillHealthy.outcome).toBe("inconclusive");
		expect(
			(await healthStore.findProviderNetworkHealth(EVM_PROVIDER_ID, "base"))
				?.status,
		).toBe("healthy");

		await healthStore.recordProviderNetworkHealth({
			provider: EVM_PROVIDER_ID,
			network: "base",
			outcome: "failed",
			code: PAYMENT_NETWORK_STALLED,
			checkedAt: new Date("2026-11-27T10:05:00.000Z"),
		});
		const stillUnhealthy = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: "base", slug: "base" },
			deps,
		);
		expect(stillUnhealthy.outcome).toBe("inconclusive");
		const storedUnhealthy = await healthStore.findProviderNetworkHealth(
			EVM_PROVIDER_ID,
			"base",
		);
		expect(storedUnhealthy?.status).toBe("unhealthy");
		expect(storedUnhealthy?.code).toBe(PAYMENT_NETWORK_STALLED);
	});

	it("AC 4: does not report stalled when finalized lags but latest block is fresh; reports stalled when latest is stale", async () => {
		const net = baseNetwork();
		const nowMs = 1_760_000_000_000;
		const nowSec = BigInt(Math.floor(nowMs / 1000));

		const laggingFinalFreshLatest = createHealthyEvmClient({
			chainId: net.chainId,
			finalizedTimestamp: nowSec - 7_200n,
			latestTimestamp: nowSec - 5n,
		});
		const freshFamily = createEvmFamily({
			viem: createFakeViemForClients([laggingFinalFreshLatest]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: net.id,
					chainId: net.chainId,
					rpcUrls: ["https://rpc-lag-final.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const freshChecks = await freshFamily.check(
			{ network: net.id, source: 0 },
			new AbortController().signal,
		);
		expect(
			freshChecks.find((entry) => entry.id === "source_0_latest_head"),
		).toMatchObject({
			id: "source_0_latest_head",
			status: "pass",
			code: null,
			latestBlockTime: new Date(Number(nowSec - 5n) * 1000),
		});
		expect(freshChecks.some((entry) => entry.status === "fail")).toBe(false);

		const staleLatest = createHealthyEvmClient({
			chainId: net.chainId,
			finalizedTimestamp: nowSec - 60n,
			latestTimestamp: nowSec - 600n,
		});
		const staleFamily = createEvmFamily({
			viem: createFakeViemForClients([staleLatest]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: net.id,
					chainId: net.chainId,
					rpcUrls: ["https://rpc-stale.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const staleChecks = await staleFamily.check(
			{ network: net.id, source: 0 },
			new AbortController().signal,
		);
		expect(
			staleChecks.find((entry) => entry.id === "source_0_latest_head"),
		).toMatchObject({
			id: "source_0_latest_head",
			status: "fail",
			code: PAYMENT_NETWORK_STALLED,
			latestBlockTime: new Date(Number(nowSec - 600n) * 1000),
		});
	});

	it("checks decimals, paused, blacklist, USDT basisPointsRate, history, and treats USDC EIP-1967 slot as warning only", async () => {
		const eth = ethereumNetwork();
		const nowMs = 1_760_000_000_000;
		const nowSec = BigInt(Math.floor(nowMs / 1000));
		let usdcImpl = IMPL_WORD_A;

		const usdcWarnClient = createHealthyEvmClient({
			chainId: eth.chainId,
			latestTimestamp: nowSec - 5n,
			finalizedTimestamp: nowSec - 60n,
		});
		usdcWarnClient.getStorageAt = async () => usdcImpl;

		const warnFamily = createEvmFamily({
			viem: createFakeViemForClients([usdcWarnClient]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: eth.id,
					chainId: eth.chainId,
					rpcUrls: ["https://rpc-eth.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: eth.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const warnAdapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: warnFamily,
			networks: [
				{
					network: eth,
					receivingAccount: RECEIVING_ADDRESS,
					assets: eth.assets,
					sources: 1,
				},
			],
		});

		const first = await warnAdapter.check(
			{ network: "ethereum" },
			new AbortController().signal,
		);
		expect(first.outcome).toBe("passed");

		usdcImpl = IMPL_WORD_B;
		const changed = await warnAdapter.check(
			{ network: "ethereum" },
			new AbortController().signal,
		);
		expect(changed.outcome).toBe("passed");
		expect(changed.results).toContainEqual(
			expect.objectContaining({
				status: "warn",
				code: "STABLECOIN_USDC_IMPLEMENTATION_CHANGED",
			}),
		);

		const badClient = createHealthyEvmClient({
			chainId: eth.chainId,
			latestTimestamp: nowSec - 5n,
			finalizedTimestamp: nowSec - 60n,
			historyError: new Error("missing trie node for historical state"),
			decimals: 18n,
			paused: 1n,
			blacklisted: 1n,
			basisPointsRate: 10n,
		});
		const badFamily = createEvmFamily({
			viem: createFakeViemForClients([badClient]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: eth.id,
					chainId: eth.chainId,
					rpcUrls: ["https://rpc-eth-bad.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: eth.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const badResults = await badFamily.check(
			{ network: "ethereum", source: 0 },
			new AbortController().signal,
		);
		const codes = badResults.map((entry) => entry.code);
		expect(codes).toContain("STABLECOIN_HISTORY_UNAVAILABLE");
		expect(codes).toContain("STABLECOIN_DECIMALS_MISMATCH");
		expect(codes).toContain("STABLECOIN_TOKEN_PAUSED");
		expect(codes).toContain("STABLECOIN_ADDRESS_BLACKLISTED");
		expect(codes).toContain("STABLECOIN_USDT_FEE_ENABLED");
		for (const holdCode of [
			"STABLECOIN_TOKEN_PAUSED",
			"STABLECOIN_ADDRESS_BLACKLISTED",
			"STABLECOIN_USDT_FEE_ENABLED",
		]) {
			const matching = badResults.filter((entry) => entry.code === holdCode);
			expect(matching.length).toBeGreaterThan(0);
			expect(matching.every((entry) => entry.holdSettlement === true)).toBe(
				true,
			);
		}
	});

	it("AC 5: freezes attempt expiry during a 10-minute outage and extends expires_at and watch_until by 10 minutes on recovery", async () => {
		const net = baseNetwork();
		const outageStart = new Date("2026-11-27T12:00:00.000Z");
		const duringOutage = new Date("2026-11-27T12:08:00.000Z");
		const recoveredAt = new Date("2026-11-27T12:10:00.000Z");
		const originalExpiresAt = new Date("2026-11-27T12:05:00.000Z");
		const originalWatchUntil = new Date("2026-11-27T12:50:00.000Z");

		const liveAttempt: PaymentAttemptRecord = partialFake<PaymentAttemptRecord>(
			{
				id: "pat_outage_1",
				payment_intent_id: "pi_outage_1",
				provider: EVM_PROVIDER_ID,
				network: "base",
				account: RECEIVING_ADDRESS,
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				reference: "ref_outage_1",
				amount: 1000,
				currency: Currency.USD,
				asset_id: net.assets[0]!.id,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: "USD",
				asset_amount: 10_000_000n,
				asset_offset: 0n,
				asset_amount_received: 0n,
				next_action: {
					type: "send_transfer",
					network: "base",
					asset_id: net.assets[0]!.id,
					recipient: RECEIVING_ADDRESS,
					amount: "10000000",
					payment_uri: null,
					reference: null,
					expires_at: Math.floor(originalExpiresAt.getTime() / 1000),
				},
				expires_at: originalExpiresAt,
				watch_until: originalWatchUntil,
				created_at: new Date("2026-11-27T11:50:00.000Z"),
				updated_at: new Date("2026-11-27T11:50:00.000Z"),
			},
		);

		const nowSec = BigInt(Math.floor(recoveredAt.getTime() / 1000));
		const adapter = createEvmAdapter({
			now,
			viem: createFakeViemForClients([
				createHealthyEvmClient({
					chainId: net.chainId,
					latestTimestamp: nowSec - 5n,
					finalizedTimestamp: nowSec - 60n,
				}),
			]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);
		const healthStore = createHealthStore();
		await healthStore.recordProviderNetworkHealth({
			provider: EVM_PROVIDER_ID,
			network: "base",
			outcome: "failed",
			code: PAYMENT_NETWORK_STALLED,
			checkedAt: outageStart,
		});

		const emittedEvents: Array<{ type: string; data: unknown }> = [];
		const addedJobs: Array<{ name: string; data: unknown; opts: unknown }> = [];
		const { logger } = createCapturingLogger();

		let recordedCreatedBefore: Date | null = null;
		const internalAdapter = partialFake<InternalAdapter>({
			...healthStore,
			findPaymentAttempt: async () => liveAttempt,
			findPaymentIntentById: async () => null,
			findPaymentReceiptById: async () => null,
			extendLivePayerTransferAttemptsForNetwork: async (
				provider,
				network,
				durationMs,
				createdBefore,
			) => {
				recordedCreatedBefore = createdBefore;
				if (
					provider === liveAttempt.provider &&
					network === liveAttempt.network
				) {
					liveAttempt.expires_at = new Date(
						liveAttempt.expires_at!.getTime() + durationMs,
					);
					liveAttempt.watch_until = new Date(
						liveAttempt.watch_until!.getTime() + durationMs,
					);
					return [liveAttempt];
				}
				return [];
			},
			createEvent: async (event) => {
				emittedEvents.push({ type: event.type, data: event.data });
				return partialFake({
					id: "evt_rec",
					type: event.type,
					data: event.data,
				});
			},
		});

		const deps: NeutralJobDependencies = {
			context: partialFake<PaymentContext>({
				paymentRegistry: registry,
				internalAdapter,
				logger,
			}),
			adapter: createTransactionalDbAdapter(),
			internalAdapter,
			queues: partialFake<InternalQueues>({
				payment: partialFake<InternalQueues["payment"]>({
					upsertJobScheduler: async () => partialFake({}),
					getJobState: async () => "unknown",
					remove: async () => 1,
					add: async (name, data, opts) => {
						addedJobs.push({ name, data, opts });
						return partialFake({});
					},
				}),
			}),
			apiVersion: DEFAULT_VERSION,
		};

		const expireDuringOutage = await runWithClock(
			{ now: () => duringOutage, testClockId: null },
			() =>
				handleAttemptExpire(
					{ attempt_id: liveAttempt.id, network: "base" },
					deps,
				),
		);
		expect(expireDuringOutage).toEqual({
			status: "delayed_for_outage",
			attemptId: liveAttempt.id,
		});
		expect(liveAttempt.status).toBe("PENDING");

		const buyerViewDuringOutage = await buildBuyerAttemptView(
			{ internalAdapter, paymentRegistry: registry },
			liveAttempt,
			{ testClock: false, currentTime: duringOutage },
		);
		expect(buyerViewDuringOutage).toMatchObject({
			type: "stablecoin",
			stage: "awaiting_transfer",
			network_delayed: true,
		});

		const recovery = await runWithClock(
			{ now: () => recoveredAt, testClockId: null },
			() =>
				handleNetworkCheck(
					{ provider: EVM_PROVIDER_ID, network: "base", slug: "base" },
					deps,
				),
		);
		expect(recovery.transition).toBe("recovered");
		expect(recovery.outageDurationMs).toBe(10 * 60_000);
		expect(recovery.extendedAttempts).toBe(1);
		expect(recovery.nextEveryMs).toBe(NETWORK_CHECK_HEALTHY_EVERY_MS);
		expect(recordedCreatedBefore).toEqual(recoveredAt);
		expect(liveAttempt.expires_at?.toISOString()).toBe(
			new Date(originalExpiresAt.getTime() + 10 * 60_000).toISOString(),
		);
		expect(liveAttempt.watch_until?.toISOString()).toBe(
			new Date(originalWatchUntil.getTime() + 10 * 60_000).toISOString(),
		);
		expect(emittedEvents).toContainEqual(
			expect.objectContaining({
				type: EventsEnum.PROVIDER_NETWORK_RECOVERED,
				data: expect.objectContaining({
					provider: EVM_PROVIDER_ID,
					network: "base",
					outage_duration_ms: 10 * 60_000,
				}),
			}),
		);
		expect(addedJobs).toContainEqual(
			expect.objectContaining({
				name: "payment:attempt_expire",
			}),
		);
	});

	it("moves watch_until at least 600s later when a receipt is dropped", async () => {
		const net = baseNetwork();
		const currentTime = new Date("2026-11-27T13:00:00.000Z");
		const liveAttempt: PaymentAttemptRecord = partialFake<PaymentAttemptRecord>(
			{
				id: "pat_drop_1",
				payment_intent_id: "pi_drop_1",
				provider: EVM_PROVIDER_ID,
				network: "base",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				watch_until: new Date("2026-11-27T13:02:00.000Z"),
			},
		);
		const droppedReceipt = partialFake<PaymentReceiptRecord>({
			id: "prc_drop_1",
			provider: EVM_PROVIDER_ID,
			network: "base",
			provider_transaction_id: `${TX_HASH_1}:0`,
			payment_intent_id: "pi_drop_1",
			payment_reference: "ref_drop",
		});

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptByProviderTransactionId: async () => droppedReceipt,
			listUnverifiedPaymentReceipts: async () => [droppedReceipt],
			listPaymentAttemptsForIntent: async () => [liveAttempt],
			extendAttemptWatchUntil: async (attemptId, minWatchUntil) => {
				if (attemptId === liveAttempt.id) {
					liveAttempt.watch_until = minWatchUntil;
					return liveAttempt;
				}
				return null;
			},
			findProviderWatchCursor: async () => null,
			advanceProviderWatchCursor: async (key, position) =>
				partialFake({
					...key,
					id: "pwc_1",
					status: "ACTIVE",
					position,
					created_at: currentTime,
					updated_at: currentTime,
				}),
			failProviderWatchCursor: async (key, position) =>
				partialFake({
					...key,
					id: "pwc_1",
					status: "FAILING",
					position,
					created_at: currentTime,
					updated_at: currentTime,
				}),
		});

		const extended = await applyDroppedReceiptGrace(
			{
				internalAdapter,
				context: partialFake<PaymentContext>({}),
			},
			EVM_PROVIDER_ID,
			"base",
			[`${TX_HASH_1}:0`],
			currentTime,
		);
		expect(extended).toBe(1);
		expect(liveAttempt.watch_until?.getTime()).toBe(
			currentTime.getTime() + DROPPED_RECEIPT_WATCH_GRACE_MS,
		);

		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([createHealthyEvmClient()]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const customAdapter = {
			...adapter,
			observe: {
				streams: adapter.observe!.streams,
				head: async () => ({
					position: { order: 10n, token: "10" },
					headTime: currentTime,
					latestTime: currentTime,
				}),
				scan: async () => ({
					facts: [],
					dropped: [`${TX_HASH_1}:0`],
					next: { order: 10n, token: "10" },
					nextTime: currentTime,
				}),
			},
		};
		const registry = new ProviderRegistry().register(customAdapter);
		const laterTime = new Date(currentTime.getTime() + 120_000);
		await runWithClock({ now: () => laterTime, testClockId: null }, () =>
			handleObserve(
				{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
				{
					context: partialFake<PaymentContext>({
						paymentRegistry: registry,
						logger: createCapturingLogger().logger,
					}),
					adapter: createTransactionalDbAdapter(),
					internalAdapter,
					apiVersion: DEFAULT_VERSION,
				},
			),
		);
		expect(liveAttempt.watch_until?.getTime()).toBe(
			laterTime.getTime() + DROPPED_RECEIPT_WATCH_GRACE_MS,
		);
	});

	it("AC 6: offers Base only while the process with Base variables holds a live Redis heartbeat", async () => {
		const net = baseNetwork();
		const memory = createMemoryRedis();
		const baseAdapter = createEvmAdapter({
			viem: createFakeViemForClients([createHealthyEvmClient()]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});

		const processARegistry = new ProviderRegistry().register(baseAdapter);
		const processBRegistry = new ProviderRegistry();
		const healthStore = createHealthStore();
		await healthStore.recordProviderNetworkHealth({
			provider: EVM_PROVIDER_ID,
			network: "base",
			outcome: "passed",
			code: null,
			checkedAt: new Date(),
		});

		const sharedInternalAdapter = partialFake<InternalAdapter>({
			...healthStore,
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
		});

		const stopProcessA = await startWorkerHeartbeats({
			redis: memory.redis,
			paymentRegistry: processARegistry,
			ttlMs: WORKER_HEARTBEAT_TTL_MS,
			refreshMs: 60_000,
		});
		const stopProcessB = await startWorkerHeartbeats({
			redis: memory.redis,
			paymentRegistry: processBRegistry,
			ttlMs: WORKER_HEARTBEAT_TTL_MS,
			refreshMs: 60_000,
		});

		try {
			expect(
				await hasWorkerHeartbeat(memory.redis, EVM_PROVIDER_ID, "base"),
			).toBe(true);
			expect(
				memory.store.has(workerHeartbeatKey(EVM_PROVIDER_ID, "base")),
			).toBe(true);

			const router = processARegistry.router();
			const rawOptions = buildBuyerPaymentOptions(router, {
				currency: Currency.USD,
				alternateCurrencies: [],
				testClock: false,
			});

			const whileProcessAAlive = await filterBuyerPaymentOptions(
				{ internalAdapter: sharedInternalAdapter, redis: memory.redis },
				router,
				rawOptions,
				{ testClock: false },
			);
			expect(whileProcessAAlive).toHaveLength(1);

			await stopProcessA();
			expect(
				await hasWorkerHeartbeat(memory.redis, EVM_PROVIDER_ID, "base"),
			).toBe(false);

			const afterProcessAStops = await filterBuyerPaymentOptions(
				{ internalAdapter: sharedInternalAdapter, redis: memory.redis },
				router,
				rawOptions,
				{ testClock: false },
			);
			expect(afterProcessAStops).toEqual([]);

			await expect(
				resolveConfirm(
					{
						paymentRegistry: processARegistry,
						internalAdapter: sharedInternalAdapter,
						redis: memory.redis,
					},
					{
						intent: { id: "pi_no_hb", amount: 500, currency: Currency.USD },
						paymentMethod: {
							type: "stablecoin",
							network: "base",
							asset: "USDC",
						},
					},
				),
			).rejects.toMatchObject({ errorCode: "PAYMENT_NETWORK_UNAVAILABLE" });
		} finally {
			await stopProcessA();
			await stopProcessB();
		}
	});

	it("AC 8: flags a settled transfer removed from chain after 24h on another source with settled_transfer_missing and writes no ledger entry", async () => {
		const net = baseNetwork();
		const lookedUpSources: number[] = [];

		const family = createEvmFamily({
			viem: createFakeViemForClients([
				createHealthyEvmClient(),
				createHealthyEvmClient(),
			]),
			networks: [
				{
					id: net.id,
					chainId: net.chainId,
					rpcUrls: ["https://rpc-0.internal", "https://rpc-1.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const wrappedFamily = {
			...family,
			lookup: async (
				input: { network: string; txId: string; source: number },
				_signal: AbortSignal,
			) => {
				lookedUpSources.push(input.source);
				return { status: "not_found" as const };
			},
		};
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: wrappedFamily,
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					assets: net.assets,
					sources: 2,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);

		const settledAt = new Date("2026-11-27T10:00:00.000Z");
		const recheckAt = new Date(settledAt.getTime() + RECEIPT_RECHECK_AFTER_MS);
		const receipt = partialFake<PaymentReceiptRecord>({
			id: "prc_recheck_1",
			provider: EVM_PROVIDER_ID,
			network: "base",
			status: "SETTLED",
			provider_transaction_id: `${TX_HASH_1}:0`,
			asset_id: net.assets[0]!.id,
			asset_amount: "5000000",
			amount: 500,
			payment_intent_id: "pi_recheck_1",
			raw: {
				transaction: TX_HASH_1,
				origin: { source: 0, sources: 2, blockId: BLOCK_HASH_1 },
			},
		});
		const settledAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_recheck_1",
			status: "SUCCEEDED",
			receipt_id: receipt.id,
		});

		const flagSpy = vi.fn(async () => receipt);
		const updateAttemptSpy = vi.fn(async () => settledAttempt);
		const dbCreateSpy = vi.fn();
		const { logger } = createCapturingLogger();

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptById: async () => receipt,
			findPaymentIntentById: async () => null,
			flagSettledPaymentReceiptNeedsReview: flagSpy,
			listPaymentAttemptsForIntent: async () => [settledAttempt],
			updatePaymentAttemptStatusIfCurrent: updateAttemptSpy,
		});

		const outcome = await runWithClock(
			{ now: () => recheckAt, testClockId: null },
			() =>
				handleReceiptRecheck(
					{ receipt_id: receipt.id, network: "base" },
					{
						context: partialFake<PaymentContext>({
							paymentRegistry: registry,
							logger,
						}),
						adapter: partialFake<DBAdapter>({ create: dbCreateSpy }),
						internalAdapter,
						apiVersion: DEFAULT_VERSION,
					},
				),
		);

		expect(outcome).toEqual({
			status: "flagged_missing",
			receiptId: receipt.id,
			reviewReason: "settled_transfer_missing",
		});
		expect(lookedUpSources).toEqual([1]);
		expect(flagSpy).toHaveBeenCalledWith(
			receipt.id,
			"settled_transfer_missing",
		);
		expect(updateAttemptSpy).toHaveBeenCalledWith(
			settledAttempt.id,
			["SUCCEEDED"],
			expect.objectContaining({ reconciliation_required_at: recheckAt }),
		);
		expect(dbCreateSpy).not.toHaveBeenCalled();
	});

	it("AC 9: counts unavailable checks apart from failures and raises an alert after 30 minutes", async () => {
		const net = baseNetwork();
		const failingClient = createHealthyEvmClient();
		failingClient.getTransactionReceipt = async () => {
			throw new ProviderUnavailableError({ source: 0 });
		};
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([failingClient]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-unavailable.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry(null, {
			settings: { retries: 0 },
		}).register(adapter);
		const receipt = partialFake<PaymentReceiptRecord>({
			id: "prc_unavail_1",
			provider: EVM_PROVIDER_ID,
			network: "base",
			status: "DETECTED",
			provider_transaction_id: `${TX_HASH_1}:0`,
			asset_id: net.assets[0]!.id,
			asset_amount: "5000000",
			amount: 500,
			payment_intent_id: null,
			raw: { transaction: TX_HASH_1 },
		});

		const { logger, entries } = createCapturingLogger();
		const scheduledJobs: Array<{ data: unknown; opts: unknown }> = [];
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptById: async () => receipt,
		});
		const deps: NeutralJobDependencies = {
			context: partialFake<PaymentContext>({
				paymentRegistry: registry,
				logger,
			}),
			adapter: createTransactionalDbAdapter(),
			internalAdapter,
			queues: partialFake<InternalQueues>({
				payment: partialFake<InternalQueues["payment"]>({
					getJobState: async () => "unknown",
					remove: async () => 1,
					add: async (_name, data, opts) => {
						scheduledJobs.push({ data, opts });
						return partialFake({});
					},
				}),
			}),
			apiVersion: DEFAULT_VERSION,
		};

		const t0 = new Date("2026-11-27T14:00:00.000Z");
		const first = await runWithClock({ now: () => t0, testClockId: null }, () =>
			handleReceiptVerify(
				{ receipt_id: receipt.id, attempt: 0, flow: "PAYER_TRANSFER" },
				deps,
			),
		);
		expect(first).toMatchObject({
			status: "unavailable_retry_scheduled",
			alert: false,
			nextDelayMs: UNAVAILABLE_CHECK_RETRY_MS,
		});
		if (first.status !== "unavailable_retry_scheduled") {
			throw new Error("Expected unavailable_retry_scheduled");
		}
		expect(first.counts.unavailable_checks).toBe(1);
		expect(first.counts.failed_checks).toBe(0);
		expect(entries.filter((e) => e.level === "error")).toHaveLength(0);

		const t30 = new Date(t0.getTime() + UNAVAILABLE_CHECKS_ALERT_AFTER_MS);
		const after30Min = await runWithClock(
			{ now: () => t30, testClockId: null },
			() =>
				handleReceiptVerify(
					{
						receipt_id: receipt.id,
						attempt: 0,
						flow: "PAYER_TRANSFER",
						checks: first.counts,
						retry: true,
					},
					deps,
				),
		);
		expect(after30Min).toMatchObject({
			status: "unavailable_retry_scheduled",
			alert: true,
		});
		if (after30Min.status !== "unavailable_retry_scheduled") {
			throw new Error("Expected unavailable_retry_scheduled");
		}
		expect(after30Min.counts.unavailable_checks).toBe(2);
		expect(after30Min.counts.failed_checks).toBe(0);
		expect(entries).toContainEqual(
			expect.objectContaining({
				level: "error",
				fields: expect.objectContaining({
					details: expect.objectContaining({
						code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
						unavailable_checks: 2,
						failed_checks: 0,
					}),
				}),
			}),
		);
	});

	it("keeps the network heartbeat active immediately when one replica shuts down cleanly during a rolling deploy", async () => {
		const net = baseNetwork();
		const nowMs = Date.parse("2026-11-27T15:00:00.000Z");
		const hashes = new Map<string, Map<string, number>>();
		const redis: RedisClient = {
			prefixKey: (key) => `senly:${key}`,
			get: async () => null,
			set: async () => {},
			del: async () => {},
			consume: async () => ({
				admitted: true,
				count: 1,
				remaining: 99,
				reset: nowMs + 60_000,
			}),
			consumeAll: async () => [],
			getRawClient: () => ({}),
			heartbeatSet: async (key, instanceId, expiresAtMs) => {
				const bucket = hashes.get(key) ?? new Map<string, number>();
				bucket.set(instanceId, expiresAtMs);
				hashes.set(key, bucket);
			},
			heartbeatDel: async (key, instanceId) => {
				const bucket = hashes.get(key);
				if (!bucket) return;
				bucket.delete(instanceId);
				if (bucket.size === 0) hashes.delete(key);
			},
			heartbeatActive: async (key, currentNowMs) => {
				const bucket = hashes.get(key);
				if (!bucket) return false;
				let active = false;
				for (const [id, exp] of bucket.entries()) {
					if (exp > currentNowMs) {
						active = true;
					} else {
						bucket.delete(id);
					}
				}
				return active;
			},
		};

		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([
				createHealthyEvmClient({ chainId: net.chainId }),
			]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);

		await runWithClock(
			{ now: () => new Date(nowMs), testClockId: null },
			async () => {
				const stopReplicaA = await startWorkerHeartbeats({
					redis,
					paymentRegistry: registry,
					ttlMs: WORKER_HEARTBEAT_TTL_MS,
					refreshMs: 60_000,
				});
				const stopReplicaB = await startWorkerHeartbeats({
					redis,
					paymentRegistry: registry,
					ttlMs: WORKER_HEARTBEAT_TTL_MS,
					refreshMs: 60_000,
				});

				expect(await hasWorkerHeartbeat(redis, EVM_PROVIDER_ID, net.slug)).toBe(
					true,
				);

				await stopReplicaB();
				expect(await hasWorkerHeartbeat(redis, EVM_PROVIDER_ID, net.slug)).toBe(
					true,
				);

				await stopReplicaA();
				expect(await hasWorkerHeartbeat(redis, EVM_PROVIDER_ID, net.slug)).toBe(
					false,
				);
			},
		);
	});

	it("delays network_check instead of skipping when another worker holds an active heartbeat, and retries inconclusive boot checks in 60 s", async () => {
		const net = baseNetwork();
		const mem = createMemoryRedis();
		const activeAdapter = createEvmAdapter({
			viem: createFakeViemForClients([
				createHealthyEvmClient({ chainId: net.chainId }),
			]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const activeRegistry = new ProviderRegistry().register(activeAdapter);
		const emptyRegistry = new ProviderRegistry();
		const { logger } = createCapturingLogger();

		const stopHeartbeat = await startWorkerHeartbeats({
			redis: mem.redis,
			paymentRegistry: activeRegistry,
			ttlMs: WORKER_HEARTBEAT_TTL_MS,
			refreshMs: 60_000,
		});

		const moveToDelayed = vi.fn(async () => {});
		const job = partialFake<NonNullable<NeutralJobDependencies["job"]>>({
			id: "network-check-evm-base",
			name: "network_check",
			queueName: "payment",
			moveToDelayed,
		});

		await expect(
			handleNetworkCheck(
				{ provider: EVM_PROVIDER_ID, network: net.id, slug: net.slug },
				{
					context: partialFake<PaymentContext>({
						paymentRegistry: emptyRegistry,
						logger,
					}),
					adapter: createTransactionalDbAdapter(),
					internalAdapter: partialFake<InternalAdapter>({}),
					redis: mem.redis,
					job,
					token: "tok_1",
					apiVersion: DEFAULT_VERSION,
				},
			),
		).rejects.toThrow();
		expect(moveToDelayed).toHaveBeenCalledTimes(1);

		await stopHeartbeat();

		const skipped = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: net.id, slug: net.slug },
			{
				context: partialFake<PaymentContext>({
					paymentRegistry: emptyRegistry,
					logger,
				}),
				adapter: createTransactionalDbAdapter(),
				internalAdapter: partialFake<InternalAdapter>({}),
				redis: mem.redis,
				job,
				token: "tok_2",
				apiVersion: DEFAULT_VERSION,
			},
		);
		expect(skipped).toEqual({
			status: "skipped",
			reason: "provider_inactive",
		});

		const unreachableClient = createHealthyEvmClient({ chainId: net.chainId });
		unreachableClient.getChainId = async () => {
			throw new Error("ECONNREFUSED");
		};
		const unreachableAdapter = createEvmAdapter({
			viem: createFakeViemForClients([unreachableClient]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-down.internal"],
					assets: net.assets,
				},
			],
		});
		const healthStore = createHealthStore();
		const bootCheck = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: net.id, slug: net.slug },
			{
				context: partialFake<PaymentContext>({
					paymentRegistry: new ProviderRegistry().register(unreachableAdapter),
					logger,
				}),
				adapter: createTransactionalDbAdapter(),
				internalAdapter: partialFake<InternalAdapter>({ ...healthStore }),
				apiVersion: DEFAULT_VERSION,
			},
		);
		expect(bootCheck.outcome).toBe("inconclusive");
		expect(bootCheck.status).toBe("unchecked");
		expect(bootCheck.nextEveryMs).toBe(NETWORK_CHECK_UNHEALTHY_EVERY_MS);
	});

	it("runs per-source checks concurrently so a hanging source 0 never hides STABLECOIN_CHAIN_MISMATCH on source 1", async () => {
		const net = baseNetwork();
		const hangingClient = createHealthyEvmClient({ chainId: net.chainId });
		hangingClient.getChainId = async () =>
			new Promise<number>((_resolve, reject) => {
				setTimeout(() => reject(new Error("RPC timeout")), 200);
			});
		const wrongChainClient = createHealthyEvmClient({ chainId: 1 });
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([hangingClient, wrongChainClient]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-hang.internal", "https://rpc-wrong.internal"],
					assets: net.assets,
				},
			],
		});

		const controller = new AbortController();
		setTimeout(() => controller.abort(), 50);
		const result = await adapter.check?.(
			{ network: net.id },
			controller.signal,
		);
		expect(result?.outcome).toBe("failed");
		expect(result?.code).toBe("STABLECOIN_CHAIN_MISMATCH");
	});

	it("triggers dropped-receipt 600s watch_until grace from handleReceiptVerify when a DETECTED receipt vanishes, filtering by network and only counting actual extensions", async () => {
		const net = baseNetwork();
		const nowTime = new Date("2026-11-27T16:00:00.000Z");
		const missingClient = createHealthyEvmClient({ chainId: net.chainId });
		missingClient.getTransactionReceipt = async () => {
			throw Object.assign(new Error("Transaction receipt could not be found"), {
				name: "TransactionReceiptNotFoundError",
			});
		};
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([missingClient]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const registry = new ProviderRegistry(null, {
			settings: { retries: 0 },
		}).register(adapter);

		const receipt = partialFake<PaymentReceiptRecord>({
			id: "prc_reorg_1",
			provider: EVM_PROVIDER_ID,
			network: "base",
			status: "DETECTED",
			provider_transaction_id: `${TX_HASH_1}:0`,
			asset_id: net.assets[0]!.id,
			asset_amount: "5000000",
			amount: 500,
			payment_intent_id: "pi_reorg_1",
			raw: { transaction: TX_HASH_1 },
		});
		const shortAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_base_short",
			provider: EVM_PROVIDER_ID,
			network: "base",
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			watch_until: new Date(nowTime.getTime() + 60_000),
		});
		const alreadyLongAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_base_long",
			provider: EVM_PROVIDER_ID,
			network: "base",
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			watch_until: new Date(nowTime.getTime() + 1_200_000),
		});
		const otherNetworkAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_eth_other",
			provider: EVM_PROVIDER_ID,
			network: "ethereum",
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			watch_until: new Date(nowTime.getTime() + 60_000),
		});
		const attempts = [shortAttempt, alreadyLongAttempt, otherNetworkAttempt];
		const extendedCalls: Array<{ id: string; minWatchUntil: Date }> = [];
		const scheduledJobNames: string[] = [];
		const { logger } = createCapturingLogger();

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptById: async () => receipt,
			findPaymentReceiptByProviderTransactionId: async () => receipt,
			findPaymentIntentById: async () => null,
			listPaymentAttemptsForIntent: async () => attempts,
			extendAttemptWatchUntil: async (attemptId, minWatchUntil) => {
				extendedCalls.push({ id: attemptId, minWatchUntil });
				const found = attempts.find((row) => row.id === attemptId);
				if (!found) return null;
				if (
					found.watch_until !== null &&
					found.watch_until.getTime() >= minWatchUntil.getTime()
				) {
					return found;
				}
				found.watch_until = minWatchUntil;
				return found;
			},
			reviewPaymentReceipt: async () => receipt,
		});
		const deps: NeutralJobDependencies = {
			context: partialFake<PaymentContext>({
				paymentRegistry: registry,
				logger,
			}),
			adapter: createTransactionalDbAdapter(),
			internalAdapter,
			queues: partialFake<InternalQueues>({
				payment: partialFake<InternalQueues["payment"]>({
					getJobState: async () => "unknown",
					remove: async () => 1,
					add: async (name) => {
						scheduledJobNames.push(name);
						return partialFake({});
					},
				}),
			}),
			apiVersion: DEFAULT_VERSION,
		};

		const verifyResult = await runWithClock(
			{ now: () => nowTime, testClockId: null },
			() =>
				handleReceiptVerify(
					{ receipt_id: receipt.id, attempt: 0, flow: "PAYER_TRANSFER" },
					deps,
				),
		);
		expect(verifyResult.status).toBe("retry_scheduled");
		expect(extendedCalls.map((call) => call.id)).toEqual([
			"pat_base_short",
			"pat_base_long",
		]);
		expect(shortAttempt.watch_until?.getTime()).toBe(
			nowTime.getTime() + DROPPED_RECEIPT_WATCH_GRACE_MS,
		);
		expect(otherNetworkAttempt.watch_until?.getTime()).toBe(
			nowTime.getTime() + 60_000,
		);
		expect(
			scheduledJobNames.filter((name) => name === "payment:attempt_expire"),
		).toHaveLength(1);

		const secondGrace = await applyDroppedReceiptGrace(
			deps,
			EVM_PROVIDER_ID,
			receipt.network,
			[receipt.provider_transaction_id],
			nowTime,
		);
		expect(secondGrace).toBe(0);
	});

	it("does not un-expire buyer views for quotes that expired before the outage started", async () => {
		const net = baseNetwork();
		const outageStartedAt = new Date("2026-11-27T17:10:00.000Z");
		const checkTime = new Date("2026-11-27T17:15:00.000Z");
		const expiredBeforeOutage = partialFake<PaymentAttemptRecord>({
			id: "pat_expired_before",
			provider: EVM_PROVIDER_ID,
			network: "base",
			account: RECEIVING_ADDRESS,
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			asset_symbol: "USDC",
			asset_amount: 10_000_000n,
			asset_amount_received: 0n,
			asset_decimals: 6,
			receipt_id: null,
			next_action: null,
			expires_at: new Date("2026-11-27T17:05:00.000Z"),
		});
		const expiredDuringOutage = partialFake<PaymentAttemptRecord>({
			...expiredBeforeOutage,
			id: "pat_expired_during",
			expires_at: new Date("2026-11-27T17:12:00.000Z"),
		});
		const healthStore = createHealthStore();
		await healthStore.recordProviderNetworkHealth({
			provider: EVM_PROVIDER_ID,
			network: "base",
			outcome: "failed",
			code: PAYMENT_NETWORK_STALLED,
			checkedAt: outageStartedAt,
		});
		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([
				createHealthyEvmClient({ chainId: net.chainId }),
			]),
			networks: [
				{
					network: net,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["https://rpc-base.internal"],
					assets: net.assets,
				},
			],
		});
		const ctx = {
			paymentRegistry: new ProviderRegistry().register(adapter),
			internalAdapter: partialFake<InternalAdapter>({
				...healthStore,
				findPaymentReceiptById: async () => null,
			}),
		};

		const preOutageView = await buildBuyerAttemptView(
			ctx,
			expiredBeforeOutage,
			{
				testClock: false,
				currentTime: checkTime,
			},
		);
		expect(preOutageView.type).toBe("stablecoin");
		if (preOutageView.type === "stablecoin") {
			expect(preOutageView.stage).toBe("expired");
			expect(preOutageView.network_delayed).toBe(false);
		}

		const duringOutageView = await buildBuyerAttemptView(
			ctx,
			expiredDuringOutage,
			{
				testClock: false,
				currentTime: checkTime,
			},
		);
		expect(duringOutageView.type).toBe("stablecoin");
		if (duringOutageView.type === "stablecoin") {
			expect(duringOutageView.stage).toBe("awaiting_transfer");
			expect(duringOutageView.network_delayed).toBe(true);
		}
	});

	it("keeps local evm_local healthy and selectable at checkout after more than five idle minutes while non-local networks still fail PAYMENT_NETWORK_STALLED", async () => {
		const localNet = findEvmNetworkById("eip155:31337");
		if (!localNet) throw new Error("eip155:31337 missing from registry");
		const baseNet = baseNetwork();
		const nowMs = 1_760_000_000_000;
		const nowSec = BigInt(Math.floor(nowMs / 1000));
		const idleSeconds = 600n;

		const idleLocalClient = createHealthyEvmClient({
			chainId: localNet.chainId,
			finalizedTimestamp: nowSec - idleSeconds,
			latestTimestamp: nowSec - idleSeconds,
		});
		const idleBaseClient = createHealthyEvmClient({
			chainId: baseNet.chainId,
			finalizedTimestamp: nowSec - idleSeconds,
			latestTimestamp: nowSec - idleSeconds,
		});

		const localFamily = createEvmFamily({
			viem: createFakeViemForClients([idleLocalClient]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: localNet.id,
					chainId: localNet.chainId,
					rpcUrls: ["http://127.0.0.1:8545"],
					receivingAccount: RECEIVING_ADDRESS,
					stallAfterSeconds: localNet.stall_after_seconds,
					local: localNet.local,
					assets: localNet.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const localResults = await localFamily.check(
			{ network: localNet.id, source: 0 },
			new AbortController().signal,
		);
		expect(
			localResults.find((row) => row.id === "source_0_latest_head"),
		).toMatchObject({
			status: "pass",
			code: null,
		});

		const baseFamily = createEvmFamily({
			viem: createFakeViemForClients([idleBaseClient]),
			now: () => new Date(nowMs),
			networks: [
				{
					id: baseNet.id,
					chainId: baseNet.chainId,
					rpcUrls: ["https://rpc-base.internal"],
					receivingAccount: RECEIVING_ADDRESS,
					stallAfterSeconds: baseNet.stall_after_seconds,
					local: baseNet.local,
					assets: baseNet.assets.map((asset) => ({
						id: asset.id,
						canonicalAddress: asset.canonicalAddress,
						symbol: asset.symbol,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const baseResults = await baseFamily.check(
			{ network: baseNet.id, source: 0 },
			new AbortController().signal,
		);
		expect(
			baseResults.find((row) => row.id === "source_0_latest_head"),
		).toMatchObject({
			status: "fail",
			code: PAYMENT_NETWORK_STALLED,
		});

		const adapter = createEvmAdapter({
			viem: createFakeViemForClients([idleLocalClient]),
			networks: [
				{
					network: localNet,
					receivingAccount: RECEIVING_ADDRESS,
					rpcUrls: ["http://127.0.0.1:8545"],
					assets: localNet.assets,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);
		const healthStore = createHealthStore();
		const { logger } = createCapturingLogger();
		const internalAdapter = partialFake<InternalAdapter>({
			...healthStore,
			createEvent: vi.fn(),
		});
		const deps: NeutralJobDependencies = {
			context: partialFake<PaymentContext>({
				paymentRegistry: registry,
				logger,
			}),
			adapter: createTransactionalDbAdapter(),
			internalAdapter,
			apiVersion: DEFAULT_VERSION,
		};

		const checked = await handleNetworkCheck(
			{ provider: EVM_PROVIDER_ID, network: localNet.id, slug: localNet.slug },
			deps,
		);
		expect(checked.outcome).toBe("passed");
		expect(checked.code).toBeNull();

		const memory = createMemoryRedis();
		const stopHeartbeat = await startWorkerHeartbeats({
			redis: memory.redis,
			paymentRegistry: registry,
			ttlMs: WORKER_HEARTBEAT_TTL_MS,
			refreshMs: 60_000,
		});
		try {
			const router = registry.router();
			const rawOptions = buildBuyerPaymentOptions(router, {
				currency: Currency.USD,
				alternateCurrencies: [],
				testClock: false,
			});
			const offered = await filterBuyerPaymentOptions(
				{ internalAdapter, redis: memory.redis },
				router,
				rawOptions,
				{ testClock: false },
			);
			expect(offered).toHaveLength(1);
			expect(offered[0]).toMatchObject({
				type: "stablecoin",
				currency: Currency.USD,
				networks: [
					expect.objectContaining({
						id: "eip155:31337",
						name: "Local EVM",
					}),
				],
			});
		} finally {
			await stopHeartbeat();
		}
	});
});
