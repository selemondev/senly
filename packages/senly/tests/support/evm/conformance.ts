import {
	createEvmAdapter,
	createEvmFamily,
	EVM_NETWORKS,
	type ViemModule,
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
import {
	ANVIL_DEFAULT_RECIPIENT,
	ANVIL_DEFAULT_SENDER,
	type AnvilHarness,
} from "./anvil-harness";

const SECRET_RPC_TOKEN = "rpc-key-conformance-9f8e7d6c";

export interface SeededAnvilFixture {
	readonly anvil: AnvilHarness;
	readonly viem: ViemModule;
	readonly networkId: string;
	readonly assetId: string;
	readonly recipient: string;
	readonly afterBlock: bigint;
	readonly finalBlock: bigint;
	readonly finalTxId: string;
	readonly finalAmount: bigint;
	readonly pendingTxId: string;
	readonly revertedTxId: string;
	readonly refundTxId: string;
	readonly refundSentAfter: Date;
}

const ANVIL_REFUND_DESTINATION = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ANVIL_REFUND_AMOUNT = 7_750_000n;

export const seedAnvilForBaseUsdc = async (
	anvil: AnvilHarness,
	viem: ViemModule,
): Promise<SeededAnvilFixture> => {
	const base = EVM_NETWORKS.find((network) => network.id === "base");
	const usdc = base?.assets.find((asset) => asset.symbol === "USDC");
	if (base === undefined || usdc === undefined) {
		throw new Error("Base USDC is missing from EVM_NETWORKS");
	}
	await anvil.deployMinimalErc20(usdc.canonicalAddress);
	await anvil.mine(3);

	const afterBlock = await anvil.blockNumber("finalized");
	const finalAmount = 2_500_000n;
	const finalTxId = await anvil.sendErc20Transfer({
		token: usdc.canonicalAddress,
		from: ANVIL_DEFAULT_SENDER,
		to: ANVIL_DEFAULT_RECIPIENT,
		amount: finalAmount,
	});
	const revertedTxId = await anvil.sendRevertingCall({
		token: usdc.canonicalAddress,
		from: ANVIL_DEFAULT_SENDER,
	});
	const refundSentAfter = new Date(Date.now() - 60_000);
	const refundTxId = await anvil.sendErc20Transfer({
		token: usdc.canonicalAddress,
		from: ANVIL_DEFAULT_RECIPIENT,
		to: ANVIL_REFUND_DESTINATION,
		amount: ANVIL_REFUND_AMOUNT,
	});
	await anvil.mine(3);
	const finalBlock = await anvil.blockNumber("finalized");

	const pendingTxId = await anvil.sendErc20Transfer({
		token: usdc.canonicalAddress,
		from: ANVIL_DEFAULT_SENDER,
		to: ANVIL_DEFAULT_RECIPIENT,
		amount: 3_000_000n,
	});

	return {
		anvil,
		viem,
		networkId: base.id,
		assetId: usdc.id,
		recipient: ANVIL_DEFAULT_RECIPIENT.toLowerCase(),
		afterBlock,
		finalBlock,
		finalTxId,
		finalAmount,
		pendingTxId,
		revertedTxId,
		refundTxId,
		refundSentAfter,
	};
};

const createFaultingFetch = (realRpcUrl: string) => {
	let fault: ProviderFault | FamilyFault = "none";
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
			case "rate_limited":
				return new Response(
					JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						error: { code: -32005, message: "rate limit exceeded" },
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
		setFault: (next: ProviderFault | FamilyFault) => {
			fault = next;
		},
		requests: () => requests,
	};
};

export const createEvmAdapterConformanceHarness = (
	fixture: SeededAnvilFixture,
): AdapterConformanceHarness => {
	const base = EVM_NETWORKS.find(
		(network) => network.id === fixture.networkId,
	)!;
	const usdc = base.assets.find((asset) => asset.id === fixture.assetId)!;
	const rpcUrlWithSecret = `${fixture.anvil.rpcUrl}/${SECRET_RPC_TOKEN}`;

	return {
		name: "EVM (Anvil Base)",
		optionValues: [SECRET_RPC_TOKEN, rpcUrlWithSecret],
		samples: {
			payer: ANVIL_DEFAULT_SENDER,
			receipt: `${fixture.finalTxId}:0`,
			recipient: fixture.recipient,
			providerReference: fixture.finalTxId,
			transaction: fixture.pendingTxId,
			untrustedSourceIp: "203.0.113.9",
			inbound: [],
			scan: {
				stream: fixture.networkId,
				after: {
					order: fixture.afterBlock,
					token: fixture.afterBlock.toString(),
				},
				upTo: {
					order: fixture.finalBlock,
					token: fixture.finalBlock.toString(),
				},
				pending: [],
			},
		},
		create: () => {
			const proxy = createFaultingFetch(fixture.anvil.rpcUrl);
			const adapter = createEvmAdapter({
				viem: fixture.viem,
				networks: [
					{
						network: base,
						receivingAccount: fixture.recipient,
						rpcUrls: [rpcUrlWithSecret],
						assets: [usdc],
					},
				],
				fetchFn: proxy.fetchFn,
				sourcePoolOptions: {
					baseBackoffMs: 1,
					maxBackoffMs: 5,
				},
			});
			const provider: ConformanceProvider = {
				fault: (next) => proxy.setFault(next),
				requests: () => proxy.requests(),
				effects: () => 0,
			};
			return { adapter, provider };
		},
	};
};

export const createEvmFamilyConformanceHarness = (
	fixture: SeededAnvilFixture,
): FamilyConformanceHarness => {
	const base = EVM_NETWORKS.find(
		(network) => network.id === fixture.networkId,
	)!;
	const usdc = base.assets.find((asset) => asset.id === fixture.assetId)!;
	const rpcUrlWithSecret = `${fixture.anvil.rpcUrl}/${SECRET_RPC_TOKEN}`;

	return {
		name: "EVM (Anvil Base)",
		optionValues: [SECRET_RPC_TOKEN, rpcUrlWithSecret],
		samples: {
			network: fixture.networkId,
			asset: fixture.assetId,
			recipient: fixture.recipient,
			validAddress: ANVIL_DEFAULT_SENDER,
			invalidAddresses: [
				"0x1234",
				"0xzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
				"0x70997970c51812dc3a010c7d01b50e0d17dc79C8",
			],
			finalScan: {
				after: fixture.afterBlock.toString(),
				upTo: fixture.finalBlock.toString(),
				expectedTxId: fixture.finalTxId,
				expectedAmount: fixture.finalAmount,
			},
			finalTxId: fixture.finalTxId,
			pendingTxId: fixture.pendingTxId,
			revertedTxId: fixture.revertedTxId,
			missingTxId: `0x${"ab".repeat(32)}`,
			recordedRefund: {
				txId: fixture.refundTxId,
				sender: ANVIL_DEFAULT_RECIPIENT,
				destination: ANVIL_REFUND_DESTINATION,
				amount: 775,
				asset: usdc,
				sentAfter: fixture.refundSentAfter,
			},
		},
		create: () => {
			const proxy = createFaultingFetch(fixture.anvil.rpcUrl);
			const family = createEvmFamily({
				viem: fixture.viem,
				networks: [
					{
						id: base.id,
						chainId: base.chainId,
						rpcUrls: [rpcUrlWithSecret],
						assets: [{ id: usdc.id, canonicalAddress: usdc.canonicalAddress }],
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
