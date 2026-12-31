import { ProviderUnavailableError } from "@senly/errors";
import {
	canonicalEvmAddress,
	createChainAdapter,
	createEvmAdapter,
	createEvmTwin,
	EVM_MAINNET_NETWORKS,
	EVM_NETWORKS,
	EVM_PROVIDER_ID,
	EVM_TESTNET_NETWORKS,
	evmSimulatedAccount,
	FAMILIES,
	findEvmNetworkById,
	isValidConfiguredEvmAddress,
	parseActiveEvmNetworks,
	SourcePool,
	STABLECOIN_ASSET_MAX,
	STABLECOIN_ASSET_MIN,
	STABLECOIN_ASSET_STEP,
	STABLECOIN_HIGH_VALUE_FROM,
	STABLECOIN_REQUEST_BUDGET,
	toEip55Address,
} from "@senly/provider/stablecoins";
import {
	STABLECOIN_CATALOG,
	evmCatalogEntry,
} from "@senly/provider/stablecoins/catalog";
import { describe, expect, it, vi } from "vitest";

import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import type {
	ChainFamily,
	ObservedTransfer,
	PaymentProviderAdapter,
} from "@/core/payments/contract";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { activate } from "@/core/providers/activation";
import { loadProviders } from "@/core/providers/load";
import { providersStartupLine } from "@/core/providers/startup-line";
import type { CatalogEntry, EnvSnapshot } from "@/core/providers/types";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

const encodeSeed = (value: string): Uint8Array =>
	new TextEncoder().encode(value);

const VALID_RECEIVING_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const PRIVATE_BASE_RPC = "https://rpc.acme-base.internal/v1/key";
const PRIVATE_BASE_RPC_2 = "https://rpc2.acme-base.internal/v1/key";

const activateEvm = (
	env: Record<string, string>,
	options: {
		peers?: Record<string, Parameters<typeof activate>[0]["peers"][string]>;
		catalog?: readonly CatalogEntry[];
	} = {},
) =>
	activate({
		catalog: options.catalog ?? [evmCatalogEntry],
		// SAFETY: test env fixtures contain only catalog-defined string variables.
		env: { NODE_ENV: "test", ...env } as EnvSnapshot,
		baseURL: null,
		storedMode: null,
		peers: options.peers ?? {},
		pins: {},
	});

const baseNetworkOf = (report: ReturnType<typeof activateEvm>) => {
	const evm = report.providers.find((provider) => provider.key === "evm");
	return evm?.networks.find((network) => network.id === "base");
};

const baseRegistryNetwork = () => {
	const network = findEvmNetworkById("base");
	if (!network) throw new Error("base network missing from registry");
	return network;
};

describe("stablecoin registry and evidence pins", () => {
	it("registers five mainnets and five testnets with pinned source and checked metadata, and USD 1,000 as high_value_from on every asset row", () => {
		expect(FAMILIES).toEqual(["evm", "solana", "tron"]);
		expect(EVM_MAINNET_NETWORKS.map((network) => network.id)).toEqual([
			"ethereum",
			"base",
			"arbitrum",
			"optimism",
			"polygon",
		]);
		expect(EVM_TESTNET_NETWORKS.map((network) => network.id)).toEqual([
			"ethereum-sepolia",
			"base-sepolia",
			"arbitrum-sepolia",
			"optimism-sepolia",
			"polygon-amoy",
			"eip155:31337",
		]);

		for (const network of EVM_NETWORKS) {
			expect(network.source.length).toBeGreaterThan(0);
			expect(network.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(network.payment_uri_verified).toBe(false);
			expect(network.request_budget).toEqual(STABLECOIN_REQUEST_BUDGET);
			expect(network.request_budget).toEqual({
				requestsPerSecond: 5,
				burst: 10,
			});
			expect(network.high_value_from).toBe(STABLECOIN_HIGH_VALUE_FROM);
			expect(network.fee_asset.length).toBeGreaterThan(0);
			expect(network.explorer_name.length).toBeGreaterThan(0);
			if (network.local === true) {
				expect(network.testnet).toBe(true);
				expect(network.slug).toBe("evm_local");
				expect(network.chainId).toBe(31337);
				expect(network.explorer_tx_template).toBe("");
				expect(network.public_rpc_hosts).toEqual([]);
			} else {
				expect(network.explorer_tx_template).toContain("{tx}");
				expect(network.public_rpc_hosts.length).toBeGreaterThan(0);
			}

			for (const asset of network.assets) {
				expect(asset.decimals).toBe(6);
				expect(asset.unit).toBe("USD");
				expect(asset.step).toBe(STABLECOIN_ASSET_STEP);
				expect(asset.min).toBe(STABLECOIN_ASSET_MIN);
				expect(asset.max_amount).toBe(STABLECOIN_ASSET_MAX);
				expect(Object.hasOwn(asset, "high_value_from")).toBe(true);
				expect(asset.high_value_from).toBe(
					1_000n * 10n ** BigInt(asset.decimals),
				);
				expect(asset.source.length).toBeGreaterThan(0);
				expect(asset.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
				expect(toEip55Address(asset.address)).toBe(asset.address);
				expect(asset.canonicalAddress).toBe(asset.address.toLowerCase());
			}
		}

		expect(
			findEvmNetworkById("ethereum")?.assets.map((asset) => asset.symbol),
		).toEqual(["USDC", "USDT"]);
		for (const id of ["base", "arbitrum", "optimism", "polygon"]) {
			expect(
				findEvmNetworkById(id)?.assets.map((asset) => asset.symbol),
			).toEqual(["USDC"]);
		}
	});
});

describe("EVM provider activation and configuration validation", () => {
	it("activates Base and leaves every other EVM network inactive when SENLY_BASE_ADDRESS and SENLY_BASE_RPC_URLS are set with viem installed", async () => {
		const report = await loadProviders({
			catalog: STABLECOIN_CATALOG,
			env: {
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
				SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			},
			baseURL: null,
			storedMode: null,
		});

		const evm = report.providers.find((provider) => provider.key === "evm");
		expect(evm?.status).toBe("active");
		expect(evm?.adapterId).toBe(EVM_PROVIDER_ID);

		const base = evm?.networks.find((network) => network.id === "base");
		expect(base).toMatchObject({
			state: "active",
			assets: ["USDC"],
		});

		const parsed = parseActiveEvmNetworks(
			// SAFETY: test env fixture contains only string environment variables.
			{
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
				SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			} as EnvSnapshot,
			report,
		);
		expect(parsed).toHaveLength(1);
		expect(parsed[0]).toMatchObject({
			receivingAccount: VALID_RECEIVING_ADDRESS.toLowerCase(),
			rpcUrls: [PRIVATE_BASE_RPC],
		});

		const others = (evm?.networks ?? []).filter(
			(network) => network.id !== "base",
		);
		expect(others).toHaveLength(10);
		for (const network of others) {
			expect(network.state).toBe("unset");
		}
	});

	it("activates evm_local with localhost HTTP RPC in test mode and blocks it on a live instance", () => {
		const localReport = activateEvm({
			SENLY_EVM_LOCAL_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
		});
		const localNet = localReport.providers[0]?.networks.find(
			(network) => network.id === "eip155:31337",
		);
		expect(localNet).toMatchObject({
			id: "eip155:31337",
			slug: "evm_local",
			name: "Local EVM",
			mode: "test",
			state: "active",
			assets: ["USDC"],
		});

		const blockedByStoredLive = activate({
			catalog: [evmCatalogEntry],
			// SAFETY: test env fixture contains only string variables.
			env: {
				NODE_ENV: "production",
				SENLY_EVM_LOCAL_ADDRESS: VALID_RECEIVING_ADDRESS,
				SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
			} as EnvSnapshot,
			baseURL: null,
			storedMode: "live",
			peers: {},
			pins: {},
		});
		expect(
			blockedByStoredLive.providers[0]?.networks.find(
				(network) => network.id === "eip155:31337",
			),
		).toMatchObject({
			state: "mode_blocked",
			reasons: [{ type: "instance_mode_changed", stored: "live" }],
		});

		const blockedByLiveNetwork = activateEvm({
			SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			SENLY_EVM_LOCAL_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
		});
		expect(
			blockedByLiveNetwork.providers[0]?.networks.find(
				(network) => network.id === "eip155:31337",
			),
		).toMatchObject({
			state: "mode_blocked",
			reasons: [{ type: "test_network_on_live_instance" }],
		});
	});

	it("starts with Base inactive as missing_package and emits npm, pnpm, yarn and bun install lines when viem is absent", async () => {
		const missingViemEntry: CatalogEntry = {
			...evmCatalogEntry,
			peers: [
				{
					name: "viem",
					range: "^2.58.0",
					purpose: "EVM stablecoin payments",
					load: async () => {
						throw Object.assign(new Error("Cannot find package 'viem'"), {
							code: "ERR_MODULE_NOT_FOUND",
						});
					},
				},
			],
		};

		const report = await loadProviders({
			catalog: [missingViemEntry],
			env: {
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
				SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			},
			baseURL: null,
			storedMode: null,
		});

		const base = report.providers[0]?.networks.find(
			(network) => network.id === "base",
		);
		expect(base).toMatchObject({
			state: "peer_missing",
			reasons: [
				{
					type: "missing_package",
					package: "viem",
					install: {
						npm: "npm install viem",
						pnpm: "pnpm add viem",
						yarn: "yarn add viem",
						bun: "bun add viem",
					},
				},
			],
		});

		const line = providersStartupLine(report, {
			production: false,
			studio: false,
		});
		expect(line.message).toContain("npm install viem");
		expect(line.message).toContain("pnpm add viem");
		expect(line.message).toContain("yarn add viem");
		expect(line.message).toContain("bun add viem");
	});

	it("marks Base inactive with STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK when USDT is requested in SENLY_BASE_ASSETS", () => {
		const report = activateEvm({
			SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			SENLY_BASE_ASSETS: "USDT",
		});

		expect(baseNetworkOf(report)).toMatchObject({
			state: "invalid",
			reasons: [
				expect.objectContaining({
					type: "invalid_variable",
					variable: "SENLY_BASE_ASSETS",
					code: "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK",
				}),
			],
		});
	});

	it.each([
		["present-but-empty", ""],
		["empty entry", "USDC,"],
		["duplicate symbol", "USDC,USDC"],
		["unknown symbol", "DAI"],
	])(
		"marks Base inactive with invalid_variable when SENLY_BASE_ASSETS has %s",
		(_label, value) => {
			const report = activateEvm({
				SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
				SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
				SENLY_BASE_ASSETS: value,
			});

			expect(baseNetworkOf(report)).toMatchObject({
				state: "invalid",
				reasons: [
					expect.objectContaining({
						type: "invalid_variable",
						variable: "SENLY_BASE_ASSETS",
					}),
				],
			});
		},
	);

	it("rejects all-lower-case addresses and ENS names, and stores valid EIP-55 addresses in canonical lower-case", () => {
		const lower = VALID_RECEIVING_ADDRESS.toLowerCase();
		expect(isValidConfiguredEvmAddress(lower)).toBe(false);
		expect(isValidConfiguredEvmAddress("vitalik.eth")).toBe(false);
		expect(isValidConfiguredEvmAddress(VALID_RECEIVING_ADDRESS)).toBe(true);
		expect(canonicalEvmAddress(VALID_RECEIVING_ADDRESS)).toBe(lower);

		for (const invalidAddress of [lower, "vitalik.eth"]) {
			const report = activateEvm({
				SENLY_BASE_ADDRESS: invalidAddress,
				SENLY_BASE_RPC_URLS: PRIVATE_BASE_RPC,
			});
			expect(baseNetworkOf(report)).toMatchObject({
				state: "invalid",
				reasons: [
					expect.objectContaining({
						type: "invalid_variable",
						variable: "SENLY_BASE_ADDRESS",
						code: "STABLECOIN_RECEIVING_ADDRESS_INVALID",
					}),
				],
			});
		}
	});

	it("makes a live network inactive with STABLECOIN_RPC_URL_PUBLIC when a public_rpc_hosts host is configured", () => {
		const liveReport = activateEvm({
			SENLY_BASE_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_BASE_RPC_URLS: "https://mainnet.base.org",
		});
		expect(baseNetworkOf(liveReport)).toMatchObject({
			state: "invalid",
			reasons: [
				expect.objectContaining({
					type: "invalid_variable",
					variable: "SENLY_BASE_RPC_URLS",
					code: "STABLECOIN_RPC_URL_PUBLIC",
				}),
			],
		});

		const testnetReport = activateEvm({
			SENLY_BASE_SEPOLIA_ADDRESS: VALID_RECEIVING_ADDRESS,
			SENLY_BASE_SEPOLIA_RPC_URLS: "https://sepolia.base.org",
		});
		const baseSepolia = testnetReport.providers[0]?.networks.find(
			(network) => network.id === "base-sepolia",
		);
		expect(baseSepolia?.state).toBe("active");
	});
});

describe("confirm amount limits and prepare purity", () => {
	const createBaseRegistry = (
		prepareSpy?: (
			input: Parameters<
				NonNullable<PaymentProviderAdapter["collect"]>["prepare"]
			>[0],
		) => void,
	) => {
		const twin = createEvmTwin();
		const wrapped: PaymentProviderAdapter = prepareSpy
			? {
					...twin,
					collect: twin.collect
						? {
								...twin.collect,
								prepare: (input) => {
									prepareSpy(input);
									return twin.collect!.prepare(input);
								},
							}
						: undefined,
				}
			: twin;
		return new ProviderRegistry().register(wrapped);
	};

	const emptyReader = {
		listPaymentAttemptsForIntent: async () => [],
		lockPaymentAttemptsForIntent: async () => [],
		findPaymentIntentLatestAttemptId: async () => null,
		findProviderNetworkHealth: async (provider: string, network: string) => ({
			provider,
			network,
			status: "healthy" as const,
			code: null,
			checked_at: new Date(),
			healthy_since: new Date(),
			outage_started_at: null,
			updated_at: new Date(),
		}),
	};

	const healthyRedis = {
		prefixKey: (key: string) => `senly:${key}`,
		get: async <T>() => {
			// SAFETY: heartbeat keys in this test store string worker ids.
			return "worker-1" as T;
		},
		set: async () => {},
		del: async () => {},
		consume: async () => ({
			admitted: true,
			count: 1,
			remaining: 99,
			reset: Date.now() + 60_000,
		}),
		consumeAll: async () => [],
		getRawClient: () => ({}),
	};

	it("prepares a USD 10,000.00 intent and refuses USD 10,000.01 before calling prepare with PAYMENT_AMOUNT_EXCEEDS_LIMIT", async () => {
		const prepareSpy =
			vi.fn<
				(
					input: Parameters<
						NonNullable<PaymentProviderAdapter["collect"]>["prepare"]
					>[0],
				) => void
			>();
		const registry = createBaseRegistry(prepareSpy);

		const prepared = await resolveConfirm(
			{
				paymentRegistry: registry,
				internalAdapter: emptyReader,
				redis: healthyRedis,
			},
			{
				intent: { id: "pi_ok", amount: 1_000_000, currency: "USD" },
				paymentMethod: {
					type: "stablecoin",
					network: "base",
					asset: "USDC",
				},
			},
		);
		expect(prepareSpy).toHaveBeenCalledTimes(1);
		expect(prepared.prepared?.amount).toBe(10_000_000_000n);

		prepareSpy.mockClear();
		await expect(
			resolveConfirm(
				{
					paymentRegistry: registry,
					internalAdapter: emptyReader,
					redis: healthyRedis,
				},
				{
					intent: { id: "pi_over", amount: 1_000_001, currency: "USD" },
					paymentMethod: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				},
			),
		).rejects.toMatchObject({ errorCode: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" });
		expect(prepareSpy).not.toHaveBeenCalled();
	});

	it("enforces step only (never min or max_amount) in pre-confirm amount checks", () => {
		const rules = { step: 1 };
		expect(() => refuseAmountOffStep(50, "USD", rules)).not.toThrow();
		expect(() => refuseAmountOffStep(1_000_001, "USD", rules)).not.toThrow();
		expect(() => refuseAmountOffStep(150, "KES", { step: 100 })).toThrow(
			expect.objectContaining({ errorCode: "INVALID_AMOUNT" }),
		);
	});

	it("keeps prepare synchronous, pure and deterministic for identical entropy", () => {
		const twin = createEvmTwin();
		const entropy = new Uint8Array(16).fill(7);
		const assetId = baseRegistryNetwork().assets[0]!.id;
		const input = {
			reference: "pat_pure",
			network: "base",
			assetId,
			payer: null,
			expectedAmount: 25_000_000n,
			offset: 42n,
			entropy,
		};

		const first = twin.collect!.prepare(input);
		const second = twin.collect!.prepare(input);

		expect(first).toEqual(second);
		expect(first).toMatchObject({
			type: "prepared",
			amount: 25_000_042n,
		});
	});

	it("derives deterministic canonical simulated accounts without viem", () => {
		const first = evmSimulatedAccount(encodeSeed("seed-alpha"));
		const second = evmSimulatedAccount(encodeSeed("seed-alpha"));
		const different = evmSimulatedAccount(encodeSeed("seed-beta"));

		expect(first).toBe(second);
		expect(first).not.toBe(different);
		expect(first).toMatch(/^0x[0-9a-f]{40}$/);
		expect(canonicalEvmAddress(first)).toBe(first);
	});
});

describe("stablecoin SourcePool, rate-limit isolation and verified reads", () => {
	it("backs off only the rate-limited source and keeps other sources ready", async () => {
		let nowMs = 1_000;
		const pool = new SourcePool(
			[{ id: "base", sources: 2, budget: { requestsPerSecond: 5, burst: 10 } }],
			{ clock: () => nowMs, baseBackoffMs: 2_000, maxBackoffMs: 30_000 },
		);

		const signal = new AbortController().signal;
		await expect(
			pool.request(
				"base",
				0,
				async () => {
					throw Object.assign(new Error("Too Many Requests"), {
						status: 429,
						headers: { "retry-after": "5" },
					});
				},
				signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);

		expect(pool.isBackedOff("base", 0)).toBe(true);
		expect(pool.backoffRemainingMs("base", 0)).toBe(5_000);
		expect(pool.isBackedOff("base", 1)).toBe(false);
		expect(pool.orderedSources("base")).toEqual([1, 0]);

		const served = await pool.runAcrossSources(
			"base",
			async (source) => `ok-${source}`,
			signal,
		);
		expect(served).toEqual({ source: 1, value: "ok-1" });

		nowMs += 5_000;
		expect(pool.isBackedOff("base", 0)).toBe(false);
		expect(pool.orderedSources("base")).toEqual([0, 1]);
	});

	it("retries the only source of a network once and never repeats a source when another exists", async () => {
		const signal = new AbortController().signal;
		const flaky = () => {
			const calls: number[] = [];
			return {
				calls,
				run: async (source: number) => {
					calls.push(source);
					if (calls.length === 1) throw new Error("socket hang up");
					return `ok-${source}`;
				},
			};
		};
		const single = new SourcePool(
			[{ id: "base", sources: 1, budget: { requestsPerSecond: 5, burst: 10 } }],
			{ retryDelayMs: 1 },
		);
		const once = flaky();
		await expect(
			single.runAcrossSources("base", once.run, signal),
		).resolves.toEqual({ source: 0, value: "ok-0" });
		expect(once.calls).toEqual([0, 0]);

		const down: number[] = [];
		await expect(
			single.runAcrossSources(
				"base",
				async (source) => {
					down.push(source);
					throw new Error("socket hang up");
				},
				signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
		expect(down).toEqual([0, 0]);

		const pair = new SourcePool(
			[{ id: "base", sources: 2, budget: { requestsPerSecond: 5, burst: 10 } }],
			{ retryDelayMs: 1 },
		);
		const twice = flaky();
		await expect(
			pair.runAcrossSources("base", twice.run, signal),
		).resolves.toEqual({ source: 1, value: "ok-1" });
		expect(twice.calls).toEqual([0, 1]);
	});

	it("aborts signal-aware token bucket acquire cleanly with ProviderUnavailableError", async () => {
		let nowMs = 1_000;
		const pool = new SourcePool(
			[{ id: "base", sources: 1, budget: { requestsPerSecond: 1, burst: 1 } }],
			{ clock: () => nowMs },
		);
		const controller = new AbortController();
		await pool.acquire("base", 0, controller.signal);

		const waiting = pool.acquire("base", 0, controller.signal);
		controller.abort();
		await expect(waiting).rejects.toBeInstanceOf(ProviderUnavailableError);
		nowMs += 1_000;
	});

	it("wraps any non-ProviderUnavailableError thrown by a family in ProviderUnavailableError and corroborates across >=2 sources", async () => {
		const baseNet = baseRegistryNetwork();
		const asset = baseNet.assets[0]!;
		const receivingAccount = VALID_RECEIVING_ADDRESS.toLowerCase();
		const transfer: ObservedTransfer = {
			network: "base",
			assetId: asset.id,
			txId: `0x${"ab".repeat(32)}`,
			eventIndex: 0,
			from: evmSimulatedAccount(encodeSeed("payer-1")),
			to: receivingAccount,
			amount: 5_000_000n,
			references: [],
			blockRef: 100n,
			blockId: `0x${"11".repeat(32)}`,
			blockTime: new Date("2026-11-27T00:00:00Z"),
		};

		let secondary: "ok" | "disagree" | "stale" | "offline" | "late" = "ok";
		const deadline = new AbortController();
		let source0Fails = true;
		let pendingMode = true;
		const family: ChainFamily = {
			family: "evm",
			networks: () => [
				{
					id: baseNet.id,
					slug: baseNet.slug,
					name: baseNet.name,
					testnet: baseNet.testnet,
					sources: 2,
				},
			],
			canonicalAddress: (_n, addr) => canonicalEvmAddress(addr),
			addressBody: (_n, addr) => addr.slice(2),
			destinationProblem: () => null,
			canonicalTransaction: (_n, value) => value.trim().toLowerCase(),
			simulatedAccount: (seed) => evmSimulatedAccount(seed),
			describePayment: (p) => ({
				type: "send_transfer",
				network: p.network,
				assetId: p.asset,
				recipient: p.recipient,
				amount: p.amount,
				reference: p.reference ?? null,
				paymentUri: null,
			}),
			finalHead: async ({ source }) => {
				if (source === 0 && source0Fails) {
					throw new TypeError("unexpected low-level failure");
				}
				return {
					position: "100",
					height: 100n,
					blockId: `0x${"11".repeat(32)}`,
					blockTime: new Date("2026-11-27T00:00:00Z"),
				};
			},
			scan: async () => ({
				transfers: [transfer],
				next: "100",
				nextHeight: 100n,
				nextTime: new Date("2026-11-27T00:00:00Z"),
				upToBlockId: `0x${"11".repeat(32)}`,
			}),
			lookup: async ({ source }) => {
				if (source === 1) {
					if (secondary === "offline") throw new Error("timeout");
					if (secondary === "late") deadline.abort();
					if (secondary === "stale") return { status: "not_found" };
					if (secondary === "disagree")
						return {
							status: "final",
							transfers: [{ ...transfer, amount: transfer.amount + 1n }],
						};
				}
				return pendingMode
					? { status: "pending", transfers: [transfer] }
					: { status: "final", transfers: [transfer] };
			},
			check: async ({ source }) => {
				if (source === 1 && secondary === "offline") throw new Error("timeout");
				return [];
			},
		};

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family,
			networks: [
				{
					network: baseNet,
					receivingAccount,
					assets: baseNet.assets,
					sources: 2,
				},
			],
		});

		const signal = new AbortController().signal;
		await expect(
			adapter.observe!.head("base", new Date(), signal),
		).rejects.toBeInstanceOf(ProviderUnavailableError);

		source0Fails = false;
		const head = await adapter.observe!.head("base", new Date(), signal);
		expect(head.position).toEqual({ order: 100n, token: "100" });

		const pendingLookup = await adapter.collect!.lookup!(
			{
				network: "base",
				transaction: transfer.txId,
				purpose: "settle",
				prior: null,
				events: [],
				now: new Date(),
			},
			signal,
		);
		expect(pendingLookup).toMatchObject({
			status: "pending",
			transfers: [
				expect.objectContaining({
					transaction: transfer.txId,
					trust: "seen",
					origin: expect.objectContaining({
						sources: 2,
						blockId: transfer.blockId,
					}),
				}),
			],
		});

		pendingMode = false;
		const lookup = (s: AbortSignal) =>
			adapter.collect!.lookup!(
				{
					network: "base",
					transaction: transfer.txId,
					purpose: "settle",
					prior: null,
					events: [],
					now: new Date(),
				},
				s,
			);
		secondary = "disagree";
		await expect(lookup(signal)).rejects.toBeInstanceOf(
			ProviderUnavailableError,
		);
		secondary = "stale";
		await expect(lookup(signal)).resolves.toMatchObject({
			status: "pending",
			transfers: [{ trust: "seen" }],
		});
		secondary = "late";
		await expect(lookup(deadline.signal)).rejects.toBeInstanceOf(
			ProviderUnavailableError,
		);
		secondary = "offline";
		await expect(lookup(signal)).rejects.toBeInstanceOf(
			ProviderUnavailableError,
		);
		const check = () =>
			adapter.check!({ network: "base", doctor: true }, signal);
		await expect(check()).resolves.toMatchObject({
			outcome: "inconclusive",
			results: expect.arrayContaining([
				expect.objectContaining({ id: "rpc_sources_1_of_2", status: "warn" }),
			]),
		});
		secondary = "ok";
		await expect(check()).resolves.toMatchObject({
			outcome: "passed",
			results: [{ id: "rpc_sources_2_of_2", status: "pass" }],
		});
		const configured = (sources: number) =>
			createChainAdapter({
				id: EVM_PROVIDER_ID,
				family,
				networks: [
					{
						network: baseNet,
						receivingAccount,
						assets: baseNet.assets,
						sources,
					},
				],
			});
		expect(() => configured(0)).toThrow("at least one RPC source");
		await expect(
			configured(1).check!({ network: "base", doctor: true }, signal),
		).resolves.toMatchObject({
			outcome: "passed",
			results: [{ status: "warn", code: "STABLECOIN_VERIFY_SOURCE_UNSET" }],
		});
		const finalLookup = await adapter.collect!.lookup!(
			{
				network: "base",
				transaction: transfer.txId,
				purpose: "settle",
				prior: {
					source: 0,
					blockId: transfer.blockId,
				},
				events: [],
				now: new Date(),
			},
			signal,
		);
		expect(finalLookup).toMatchObject({
			status: "final",
			transfers: [
				expect.objectContaining({
					transaction: transfer.txId,
					trust: "final",
				}),
			],
		});
	});

	it("moves a DETECTED EVM receipt that stays unverified at the end of its schedule to NEEDS_REVIEW with reason unverified", async () => {
		const baseNet = baseRegistryNetwork();
		const asset = baseNet.assets[0]!;
		const txId = `0x${"cd".repeat(32)}`;
		const receivingAccount = VALID_RECEIVING_ADDRESS.toLowerCase();
		const transfer: ObservedTransfer = {
			network: "base",
			assetId: asset.id,
			txId,
			eventIndex: 0,
			from: evmSimulatedAccount(encodeSeed("payer-2")),
			to: receivingAccount,
			amount: 2_000_000n,
			references: [],
			blockRef: 200n,
			blockId: `0x${"22".repeat(32)}`,
			blockTime: new Date("2026-11-27T00:00:00Z"),
		};

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: {
				family: "evm",
				networks: () => [
					{
						id: baseNet.id,
						slug: baseNet.slug,
						name: baseNet.name,
						testnet: baseNet.testnet,
						sources: 1,
					},
				],
				canonicalAddress: (_n, addr) => canonicalEvmAddress(addr),
				addressBody: (_n, addr) => addr.slice(2),
				destinationProblem: () => null,
				canonicalTransaction: (_n, value) => value.trim().toLowerCase(),
				simulatedAccount: (seed) => evmSimulatedAccount(seed),
				describePayment: (p) => ({
					type: "send_transfer",
					network: p.network,
					assetId: p.asset,
					recipient: p.recipient,
					amount: p.amount,
					reference: null,
					paymentUri: null,
				}),
				finalHead: async () => ({
					position: "199",
					height: 199n,
					blockId: `0x${"21".repeat(32)}`,
					blockTime: new Date("2026-11-27T00:00:00Z"),
				}),
				scan: async () => ({
					transfers: [],
					next: "199",
					nextHeight: 199n,
					nextTime: new Date("2026-11-27T00:00:00Z"),
					upToBlockId: `0x${"21".repeat(32)}`,
				}),
				lookup: async () => ({ status: "pending", transfers: [transfer] }),
				check: async () => [],
			},
			networks: [
				{
					network: baseNet,
					receivingAccount,
					assets: baseNet.assets,
					sources: 1,
				},
			],
		});

		const registry = new ProviderRegistry().register(adapter);
		const updatePaymentReceipt = vi.fn(async () => partialFake({}));
		const reviewPaymentReceipt = vi.fn(async () => null);
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptById: async () =>
				partialFake({
					id: "pr_unverified_1",
					provider: EVM_PROVIDER_ID,
					network: "base",
					asset_id: asset.id,
					provider_transaction_id: `${txId}:0`,
					payment_intent_id: null,
					payment_reference: `amount:${asset.id}:${receivingAccount}:2000000`,
					status: "DETECTED",
					amount: 200,
					currency: "USD",
					raw: {
						transaction: txId,
						origin: { source: 0, blockId: transfer.blockId },
					},
				}),
			updatePaymentReceipt,
			reviewPaymentReceipt,
		});

		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			logger: partialFake({
				info: vi.fn(),
				warn: vi.fn(),
				error: vi.fn(),
			}),
			options: partialFake({}),
		});

		const scheduleLength =
			adapter.describe().timing.receiptChecksAfterMs.PAYER_TRANSFER!.length;
		const outcome = await handleReceiptVerify(
			{
				receipt_id: "pr_unverified_1",
				attempt: scheduleLength - 1,
				flow: "PAYER_TRANSFER",
				network: "base",
			},
			{
				context,
				adapter: partialFake<DBAdapter>({}),
				internalAdapter,
				apiVersion: "2026-11-26",
			},
		);

		expect(outcome).toMatchObject({
			status: "needs_review",
			receiptId: "pr_unverified_1",
			settled: false,
		});
		expect(reviewPaymentReceipt).toHaveBeenCalledWith(
			"pr_unverified_1",
			"unverified",
		);
	});

	it("constructs one viem PublicClient per configured RPC source", async () => {
		const viem = await import("viem");
		const createdUrls: string[] = [];
		const spyViem = {
			createPublicClient: vi.fn(
				(config: Parameters<typeof viem.createPublicClient>[0]) =>
					viem.createPublicClient(config),
			),
			http: vi.fn((url: string, config?: Parameters<typeof viem.http>[1]) => {
				createdUrls.push(url);
				return viem.http(url, config);
			}),
			parseAbiItem: viem.parseAbiItem,
			decodeEventLog: viem.decodeEventLog,
		};

		const adapter = createEvmAdapter({
			// SAFETY: spyViem forwards the exact ViemModule methods to the installed viem package.
			viem: spyViem as never,
			networks: [
				{
					network: baseRegistryNetwork(),
					receivingAccount: VALID_RECEIVING_ADDRESS.toLowerCase(),
					rpcUrls: [PRIVATE_BASE_RPC, PRIVATE_BASE_RPC_2],
					assets: baseRegistryNetwork().assets,
				},
			],
		});

		expect(adapter.id).toBe(EVM_PROVIDER_ID);
		expect(spyViem.createPublicClient).toHaveBeenCalledTimes(2);
		expect(createdUrls).toEqual([PRIVATE_BASE_RPC, PRIVATE_BASE_RPC_2]);
	});
});
