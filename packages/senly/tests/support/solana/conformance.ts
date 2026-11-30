import * as token from "@solana-program/token";
import type { Address } from "@solana/kit";

import type { PaymentProviderAdapter } from "@/core/payments/contract";
import {
	createSolanaAdapter,
	createSolanaFamily,
	type SolanaRegistryNetwork,
	type StablecoinRegistryAsset,
} from "@/core/providers/stablecoins";

import type {
	AdapterConformanceHarness,
	ConformanceProvider,
	ProviderFault,
} from "../conformance/adapter";
import type {
	FamilyConformanceHarness,
	FamilyConformanceProvider,
	FamilyFault,
} from "../conformance/family";
import type { SolanaValidatorHarness } from "./validator-harness";

export const SECRET_RPC_TOKEN = "rpc-key-solana-conformance-4b3a2c1d";

export type SolanaFault = ProviderFault | FamilyFault | "forbidden";

export const solanaTestNetwork = (genesisHash: string, mint: string) => {
	const id = `solana:${genesisHash.slice(0, 32)}`;
	const asset: StablecoinRegistryAsset = {
		id: `${id}/token:${mint}`,
		symbol: "USDC",
		address: mint,
		canonicalAddress: mint,
		decimals: 6,
		unit: "USD",
		step: 10_000n,
		min: 1_000_000n,
		max_amount: 10_000_000_000n,
		high_value_from: 1_000_000_000n,
		reserveOffset: false,
		source: "solana-test-validator",
		checked: "2026-11-27",
	};
	const network: SolanaRegistryNetwork = {
		id,
		slug: "solana_test",
		name: "Solana Test",
		family: "solana",
		genesisHash,
		testnet: true,
		local: true,
		fee_asset: "SOL",
		expected_wait_seconds: { min: 1, max: 20 },
		explorer_name: "Solana Explorer",
		explorer_tx_template: "",
		public_rpc_hosts: [],
		request_budget: { requestsPerSecond: 50, burst: 100 },
		payment_uri_verified: false,
		high_value_from: 1_000_000_000n,
		stall_after_seconds: 180,
		tx_id_pattern: /^[1-9A-HJ-NP-Za-km-z]{64,88}$/,
		faucets: [],
		window: {
			expiresAfterMs: 900_000,
			minExpiresAfterMs: 300_000,
			watchGraceMs: 3_600_000,
			minWatchGraceMs: 600_000,
			finalityBoundMs: 20_000,
		},
		assets: [asset],
		source: "solana-test-validator",
		checked: "2026-11-27",
	};
	return { network, asset };
};

export const createFaultingFetch = (realRpcUrl: string) => {
	let fault: SolanaFault = "none";
	let requests = 0;

	const fetchFn = async (
		_input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> => {
		requests += 1;
		switch (fault) {
			case "unreachable":
			case "lost_response":
				throw new TypeError(`fetch failed for ${SECRET_RPC_TOKEN}`);
			case "hang": {
				if (init?.signal?.aborted) {
					return Promise.reject(init.signal.reason);
				}
				const { promise, reject } = Promise.withResolvers<Response>();
				init?.signal?.addEventListener(
					"abort",
					() => reject(init.signal?.reason),
					{ once: true },
				);
				return promise;
			}
			case "server_error":
			case "unknown_code":
				return new Response(
					JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						error: { code: -32000, message: `internal ${SECRET_RPC_TOKEN}` },
					}),
					{ status: 500, headers: { "content-type": "application/json" } },
				);
			case "forbidden":
				return new Response(`forbidden ${SECRET_RPC_TOKEN}`, { status: 403 });
			case "rate_limited":
				return new Response(
					JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						error: { code: 429, message: "Too many requests" },
					}),
					{
						status: 429,
						headers: {
							"content-type": "application/json",
							"retry-after": "1",
						},
					},
				);
			case "unreadable":
				return new Response(`<html>${SECRET_RPC_TOKEN}</html>`, {
					status: 200,
					headers: { "content-type": "text/html" },
				});
			case "none":
				return fetch(realRpcUrl, init);
		}
	};

	return {
		fetchFn,
		setFault: (next: SolanaFault) => {
			fault = next;
		},
		requests: () => requests,
	};
};

export interface SeededSolanaFixture {
	readonly validator: SolanaValidatorHarness;
	readonly network: SolanaRegistryNetwork;
	readonly asset: StablecoinRegistryAsset;
	readonly recipient: Address;
	readonly reference: Address;
	readonly afterSlot: bigint;
	readonly finalSlot: bigint;
	readonly finalTxId: string;
	readonly finalAmount: bigint;
	readonly finalEventIndex: number;
	readonly revertedTxId: string;
}

export const seedSolanaValidator = async (
	validator: SolanaValidatorHarness,
	reference: Address,
): Promise<SeededSolanaFixture> => {
	const { network, asset } = solanaTestNetwork(
		validator.genesisHash,
		validator.mint,
	);
	const afterSlot = await validator.finalizedSlot();
	const finalAmount = 2_500_000n;
	const finalTxId = await validator.transfer({
		to: validator.merchant,
		amount: finalAmount,
		reference,
	});
	const revertedTxId = await validator.failingTransfer({
		to: validator.merchant,
	});
	await validator.waitFinalized(finalTxId);
	await validator.waitFinalized(revertedTxId);
	const finalLookup = await createSolanaFamily({
		libs: { token },
		networks: [
			{
				id: network.id,
				genesisHash: network.genesisHash,
				rpcUrls: [validator.rpcUrl],
				assets: [{ id: asset.id, mint: asset.canonicalAddress, decimals: 6 }],
			},
		],
	}).lookup(
		{ network: network.id, txId: finalTxId, source: 0 },
		new AbortController().signal,
	);
	const finalTransfer =
		finalLookup.status === "final" ? finalLookup.transfers[0] : undefined;
	if (finalTransfer === undefined) {
		throw new Error(`seeded transfer ${finalTxId} did not read back as final`);
	}
	return {
		validator,
		network,
		asset,
		recipient: validator.merchant,
		reference,
		afterSlot,
		finalSlot: await validator.finalizedSlot(),
		finalTxId,
		finalAmount,
		finalEventIndex: finalTransfer.eventIndex,
		revertedTxId,
	};
};

export const createSolanaAdapterHarness = (
	fixture: SeededSolanaFixture,
	pendingTxId: string,
): AdapterConformanceHarness & {
	createWithFaults(): {
		readonly adapter: PaymentProviderAdapter;
		readonly provider: ConformanceProvider;
		readonly setFault: (fault: SolanaFault) => void;
	};
} => {
	const rpcUrlWithSecret = `${fixture.validator.rpcUrl}/${SECRET_RPC_TOKEN}`;
	const createWithFaults = () => {
		const proxy = createFaultingFetch(fixture.validator.rpcUrl);
		const adapter = createSolanaAdapter({
			libs: { token },
			networks: [
				{
					network: fixture.network,
					receivingAccount: fixture.recipient,
					rpcUrls: [rpcUrlWithSecret],
					assets: [fixture.asset],
				},
			],
			fetchFn: proxy.fetchFn,
			sourcePoolOptions: { baseBackoffMs: 1, maxBackoffMs: 5 },
		});
		const provider: ConformanceProvider = {
			fault: (next) => proxy.setFault(next),
			requests: () => proxy.requests(),
			effects: () => 0,
		};
		return { adapter, provider, setFault: proxy.setFault };
	};
	return {
		name: "Solana (solana-test-validator)",
		optionValues: [SECRET_RPC_TOKEN, rpcUrlWithSecret],
		samples: {
			payer: fixture.validator.sender.address,
			receipt: `${fixture.finalTxId}:${fixture.finalEventIndex}`,
			recipient: fixture.recipient,
			providerReference: fixture.finalTxId,
			transaction: pendingTxId,
			untrustedSourceIp: "203.0.113.9",
			inbound: [],
			scan: {
				stream: fixture.network.id,
				after: {
					order: fixture.afterSlot,
					token: fixture.afterSlot.toString(),
				},
				upTo: { order: fixture.finalSlot, token: fixture.finalSlot.toString() },
				pending: [],
			},
		},
		create: () => {
			const { adapter, provider } = createWithFaults();
			return { adapter, provider };
		},
		createWithFaults,
	};
};

export const createSolanaFamilyHarness = (
	fixture: SeededSolanaFixture,
	pendingTxId: string,
): FamilyConformanceHarness => {
	const rpcUrlWithSecret = `${fixture.validator.rpcUrl}/${SECRET_RPC_TOKEN}`;
	return {
		name: "Solana (solana-test-validator)",
		optionValues: [SECRET_RPC_TOKEN, rpcUrlWithSecret],
		samples: {
			network: fixture.network.id,
			asset: fixture.asset.id,
			recipient: fixture.recipient,
			validAddress: fixture.validator.sender.address,
			invalidAddresses: [
				"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				"11111111111111111111111111111111O",
				`${fixture.recipient}1`,
				"2".repeat(50),
			],
			finalScan: {
				after: fixture.afterSlot.toString(),
				upTo: fixture.finalSlot.toString(),
				expectedTxId: fixture.finalTxId,
				expectedAmount: fixture.finalAmount,
			},
			finalTxId: fixture.finalTxId,
			pendingTxId,
			revertedTxId: fixture.revertedTxId,
			missingTxId: fixture.finalTxId.slice(0, -4).concat("1111"),
		},
		create: () => {
			const proxy = createFaultingFetch(fixture.validator.rpcUrl);
			const family = createSolanaFamily({
				libs: { token },
				networks: [
					{
						id: fixture.network.id,
						genesisHash: fixture.network.genesisHash,
						local: true,
						rpcUrls: [rpcUrlWithSecret],
						receivingAccount: fixture.recipient,
						assets: [
							{
								id: fixture.asset.id,
								mint: fixture.asset.canonicalAddress,
								decimals: 6,
							},
						],
					},
				],
				fetchFn: proxy.fetchFn,
			});
			const provider: FamilyConformanceProvider = {
				fault: (next) => proxy.setFault(next),
				requests: () => proxy.requests(),
			};
			return { family, provider };
		},
	};
};
