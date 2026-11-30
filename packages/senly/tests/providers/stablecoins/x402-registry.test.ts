import { ApiError, ProviderUnavailableError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { describe, expect, it } from "vitest";

import { runWithClock } from "@/core/context/clock";
import type {
	ProviderNetworkHealthRecord,
	RecordProviderNetworkHealthInput,
} from "@/core/db/adapters/internal/provider-network-health";
import { UNAVAILABLE_CHECKS_ALERT_AFTER_MS } from "@/core/payments/observe/thresholds";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { X402Facilitator } from "@/core/payments/x402/facilitator";
import {
	assertX402NetworkHealthy,
	X402_HEALTH_PROVIDER,
} from "@/core/payments/x402/network-health";
import { createEvmAdapter } from "@/core/providers/stablecoins/evm";
import { EVM_PROVIDER_ID } from "@/core/providers/stablecoins/evm/settings";
import type {
	HexString,
	ViemModule,
	ViemPublicClient,
} from "@/core/providers/stablecoins/evm/viem-types";
import {
	checkEvmX402Row,
	EVM_NETWORKS,
	findEvmNetworkById,
	SOLANA_NETWORKS,
	TRON_NETWORKS,
} from "@/core/providers/stablecoins/registry";
import { type NeutralJobDependencies } from "@/core/queue/workers/neutral-payment-jobs";
import { handleNetworkCheck } from "@/core/queue/workers/neutral-receipts";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { NetworkCheckJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";

const BASE_CAIP2 = "eip155:8453";
const RECEIVING_ADDRESS = "0x1111111111111111111111111111111111111111";

const abiString = (value: string): HexString => {
	const bytes = Buffer.from(value, "utf8").toString("hex");
	const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
	return `0x${(32).toString(16).padStart(64, "0")}${(bytes.length / 2)
		.toString(16)
		.padStart(64, "0")}${padded}`;
};

const baseNetwork = () => {
	const found = findEvmNetworkById("base");
	if (!found) throw new Error("Missing base registry network");
	return found;
};

const tokenClient = (token: {
	name: string;
	version: string;
}): ViemPublicClient =>
	partialFake<ViemPublicClient>({
		getChainId: async () => {
			throw new ProviderUnavailableError({ source: 0 });
		},
		call: async ({ data }) => {
			const selector = data.slice(0, 10).toLowerCase();
			if (selector === "0x06fdde03") return { data: abiString(token.name) };
			if (selector === "0x54fd4d50") return { data: abiString(token.version) };
			return { data: undefined };
		},
	});

const unreachableClient = (): ViemPublicClient =>
	partialFake<ViemPublicClient>({
		getChainId: async () => {
			throw new ProviderUnavailableError({ source: 0 });
		},
		call: async () => {
			throw new ProviderUnavailableError({ source: 0 });
		},
	});

const fakeViem = (clients: readonly ViemPublicClient[]): ViemModule => {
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

const createHealthStore = () => {
	const rows = new Map<string, ProviderNetworkHealthRecord>();
	const keyOf = (provider: string, network: string) => `${provider}:${network}`;
	return {
		findProviderNetworkHealth: async (provider: string, network: string) =>
			rows.get(keyOf(provider, network)) ?? null,
		recordProviderNetworkHealth: async (
			input: RecordProviderNetworkHealthInput,
		) => {
			const key = keyOf(input.provider, input.network);
			const existing = rows.get(key) ?? null;
			if (input.outcome !== "inconclusive") {
				const healthy = input.outcome === "passed";
				rows.set(key, {
					provider: input.provider,
					network: input.network,
					status: healthy ? "healthy" : "unhealthy",
					code: healthy ? null : input.code,
					checked_at: input.checkedAt,
					healthy_since: healthy ? input.checkedAt : null,
					outage_started_at: healthy ? null : input.checkedAt,
					updated_at: input.checkedAt,
				});
			} else if (existing) {
				rows.set(key, { ...existing, checked_at: input.checkedAt });
			}
			return {
				record: rows.get(key) ?? null,
				previousStatus: existing?.status ?? null,
				previousOutageStartedAt: existing?.outage_started_at ?? null,
				transition: "unchanged" as const,
				outageDurationMs: 0,
			};
		},
	};
};

const setup = (clients: readonly ViemPublicClient[]) => {
	const net = baseNetwork();
	const adapter = createEvmAdapter({
		viem: fakeViem(clients),
		networks: [
			{
				network: net,
				receivingAccount: RECEIVING_ADDRESS,
				rpcUrls: clients.map((_, index) => `https://rpc-${index}.internal`),
				assets: net.assets,
			},
		],
	});
	const health = createHealthStore();
	const errors: Array<{ message: string; fields?: object }> = [];
	const logger = partialFake<PublicLogger>({
		info: () => undefined,
		warn: () => undefined,
		error: (message, fields) => {
			errors.push({ message: String(message), fields });
		},
	});
	const deps: NeutralJobDependencies = {
		context: partialFake<PaymentContext>({
			paymentRegistry: new ProviderRegistry(null, {
				settings: { retries: 0 },
			}).register(adapter),
			logger,
			x402Facilitator: partialFake<X402Facilitator>({
				supported: async () => ({
					ok: true,
					value: [{ x402Version: 2, scheme: "exact", network: BASE_CAIP2 }],
				}),
			}),
		}),
		adapter: partialFake<DBAdapter>({
			transaction: async (callback) =>
				callback(partialFake<DBTransactionAdapter>({})),
		}),
		internalAdapter: partialFake<InternalAdapter>({
			...health,
			createEvent: async (event) =>
				partialFake({ id: "evt_1", type: event.type, data: event.data }),
		}),
		apiVersion: DEFAULT_VERSION,
	};
	const run = (at: Date, data: NetworkCheckJobData) =>
		runWithClock({ now: () => at, testClockId: null }, () =>
			handleNetworkCheck(data, deps),
		);
	return { health, errors, run };
};

const job: NetworkCheckJobData = {
	provider: EVM_PROVIDER_ID,
	network: "base",
	slug: "base",
};

describe("x402 data for USDC on Base and Base Sepolia (#1607)", () => {
	it("pins eip3009, the token's EIP-712 domain and USD 0.01 to USD 10.00 on USDC for Base and Base Sepolia only", () => {
		const carriers = [
			...EVM_NETWORKS,
			...SOLANA_NETWORKS,
			...TRON_NETWORKS,
		].flatMap((network) =>
			network.assets.flatMap((asset) =>
				asset.x402 === undefined
					? []
					: [{ network: network.id, symbol: asset.symbol, x402: asset.x402 }],
			),
		);
		expect(carriers).toEqual([
			{
				network: "base",
				symbol: "USDC",
				x402: {
					transferMethod: "eip3009",
					domain: { name: "USD Coin", version: "2" },
					min: 10_000n,
					max: 10_000_000n,
				},
			},
			{
				network: "base-sepolia",
				symbol: "USDC",
				x402: {
					transferMethod: "eip3009",
					domain: { name: "USDC", version: "2" },
					min: 10_000n,
					max: 10_000_000n,
				},
			},
		]);
		for (const network of EVM_NETWORKS) {
			expect(checkEvmX402Row(network)).toEqual([]);
		}
	});

	it("fails an x402 row without an evidence entry", () => {
		const ethereum = findEvmNetworkById("ethereum");
		if (!ethereum) throw new Error("Missing ethereum registry network");
		const [usdc, usdt] = ethereum.assets;
		const x402 = baseNetwork().assets[0]!.x402;
		expect(
			checkEvmX402Row({
				id: ethereum.id,
				assets: [
					{ ...usdc!, x402 },
					{ ...usdt!, x402 },
				],
			}),
		).toEqual([
			`${usdc!.id}: x402 data has no evidence entry`,
			`${usdt!.id}: x402 data has no evidence entry`,
		]);
		const base = baseNetwork();
		expect(
			checkEvmX402Row({
				id: base.id,
				assets: [
					{
						...base.assets[0]!,
						x402: { ...x402!, domain: { name: "USD Coin", version: "3" } },
					},
				],
			}),
		).toEqual([
			`${base.assets[0]!.id}: x402 domain version differs from evidence`,
		]);
	});

	it("marks ('X402', 'eip155:8453') unhealthy when version() differs and refuses with 503 PAYMENT_NETWORK_UNAVAILABLE", async () => {
		const { health, run } = setup([
			tokenClient({ name: "USD Coin", version: "2" }),
		]);
		const passed = await run(new Date("2026-11-28T10:00:00.000Z"), job);
		expect(passed.x402).toMatchObject({
			network: BASE_CAIP2,
			outcome: "passed",
			status: "healthy",
		});
		await expect(
			assertX402NetworkHealthy(health, BASE_CAIP2),
		).resolves.toBeUndefined();

		const drifted = setup([tokenClient({ name: "USD Coin", version: "3" })]);
		const failed = await drifted.run(new Date("2026-11-28T10:05:00.000Z"), job);
		expect(failed.x402).toMatchObject({
			network: BASE_CAIP2,
			outcome: "failed",
			code: "X402_DOMAIN_MISMATCH",
			status: "unhealthy",
		});
		expect(
			(
				await drifted.health.findProviderNetworkHealth(
					X402_HEALTH_PROVIDER,
					BASE_CAIP2,
				)
			)?.status,
		).toBe("unhealthy");
		const refusal = await assertX402NetworkHealthy(
			drifted.health,
			BASE_CAIP2,
		).catch((error: Error) => error);
		expect(refusal).toBeInstanceOf(ApiError);
		expect(refusal).toMatchObject({
			errorCode: "PAYMENT_NETWORK_UNAVAILABLE",
			statusCode: 503,
		});
	});

	it("leaves the row's health unchanged while every source is unavailable and alerts after 30 minutes", async () => {
		const { health, errors, run } = setup([
			unreachableClient(),
			unreachableClient(),
		]);
		await health.recordProviderNetworkHealth({
			provider: X402_HEALTH_PROVIDER,
			network: BASE_CAIP2,
			outcome: "passed",
			code: null,
			checkedAt: new Date("2026-11-28T09:00:00.000Z"),
		});

		const t0 = new Date("2026-11-28T10:00:00.000Z");
		const first = await run(t0, job);
		expect(first.x402).toMatchObject({
			outcome: "inconclusive",
			status: "healthy",
			alert: false,
			counts: { unavailable_checks: 1, failed_checks: 0 },
		});
		expect(errors).toHaveLength(0);

		const later = await run(
			new Date(t0.getTime() + UNAVAILABLE_CHECKS_ALERT_AFTER_MS),
			{ ...job, x402_checks: first.x402!.counts },
		);
		expect(later.x402).toMatchObject({
			outcome: "inconclusive",
			status: "healthy",
			alert: true,
			counts: { unavailable_checks: 2, failed_checks: 0 },
		});
		expect(
			(await health.findProviderNetworkHealth(X402_HEALTH_PROVIDER, BASE_CAIP2))
				?.status,
		).toBe("healthy");
		expect(errors).toContainEqual(
			expect.objectContaining({
				fields: expect.objectContaining({
					action: "x402.network_check_unavailable_alert",
					details: expect.objectContaining({
						code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
						network: BASE_CAIP2,
						unavailable_checks: 2,
					}),
				}),
			}),
		);
	});
});
