import {
	createEvmFamily,
	type ViemModule,
	type ViemPublicClient,
	type ViemRawLog,
	type ViemTransferLog,
} from "@senly/provider/evm";
import { findEvmNetworkById } from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { type Hex, pad, parseAbi, toEventSelector, toHex } from "viem";
import { describe, expect, it } from "vitest";

import { loadCatalogPeer } from "@/core/providers/catalog";
import { partialFake } from "@/test-support/partial-fake";

const [TRANSFER_EVENT, AUTHORIZATION_USED_EVENT] = parseAbi([
	"event Transfer(address indexed from, address indexed to, uint256 value)",
	"event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);
const PAYER: Hex = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const RECEIVING: Hex = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const BLOCK_HASH: Hex = `0x${"cd".repeat(32)}`;
const TX: Hex = `0x${"ef".repeat(32)}`;
const NONCE_A: Hex = `0x${"0a".repeat(32)}`;
const NONCE_B: Hex = `0x${"0b".repeat(32)}`;

const baseUsdc = () => {
	const network = findEvmNetworkById("base")!;
	const usdc = network.assets.find((asset) => asset.symbol === "USDC")!;
	const contract: Hex = `0x${usdc.canonicalAddress.slice(2)}`;
	return { network, usdc, contract };
};

const transferLog = (
	contract: Hex,
	logIndex: number,
	value: bigint,
	tx: Hex = TX,
): ViemTransferLog => ({
	address: contract,
	topics: [toEventSelector(TRANSFER_EVENT), pad(PAYER), pad(RECEIVING)],
	data: pad(toHex(value)),
	blockNumber: 90n,
	blockHash: BLOCK_HASH,
	transactionHash: tx,
	logIndex,
	args: { from: PAYER, to: RECEIVING, value },
});

const authorizationLog = (
	contract: Hex,
	logIndex: number,
	nonce: Hex,
): ViemRawLog => ({
	address: contract,
	topics: [toEventSelector(AUTHORIZATION_USED_EVENT), pad(PAYER), nonce],
	data: "0x",
	blockNumber: 90n,
	blockHash: BLOCK_HASH,
	transactionHash: TX,
	logIndex,
});

const setup = async (input: {
	readonly scanned: readonly ViemTransferLog[];
	readonly receiptLogs: readonly ViemRawLog[];
}) => {
	const { network, usdc } = baseUsdc();
	// SAFETY: loadCatalogPeer("evm") returns the installed viem module matching ViemModule.
	const realViem = (await loadCatalogPeer(
		"evm",
		STABLECOIN_CATALOG,
	)) as ViemModule;
	const receiptReads: Hex[] = [];
	const block = (number: bigint) => ({
		number,
		hash: BLOCK_HASH,
		timestamp: 1_800_000_000n,
	});
	const client = partialFake<ViemPublicClient>({
		getBlock: async (args) =>
			block("blockNumber" in args ? args.blockNumber : 90n),
		getLogs: async () => input.scanned,
		getTransactionReceipt: async ({ hash }) => {
			receiptReads.push(hash);
			return {
				status: "success",
				blockNumber: 90n,
				blockHash: BLOCK_HASH,
				transactionHash: hash,
				logs: input.receiptLogs,
			};
		},
	});
	const family = createEvmFamily({
		viem: { ...realViem, createPublicClient: () => client },
		networks: [
			{
				id: network.id,
				chainId: network.chainId,
				rpcUrls: ["https://rpc.internal"],
				assets: [
					{
						id: usdc.id,
						canonicalAddress: usdc.canonicalAddress,
						symbol: usdc.symbol,
						decimals: usdc.decimals,
						x402: {
							...usdc.x402!.domain,
							min: usdc.x402!.min,
							max: usdc.x402!.max,
						},
					},
				],
			},
		],
	});
	const scan = () =>
		family.scan(
			{
				network: network.id,
				asset: usdc.id,
				recipient: RECEIVING,
				after: "80",
				upTo: "100",
				source: 0,
			},
			AbortSignal.timeout(5_000),
		);
	const lookup = () =>
		family.lookup(
			{ network: network.id, txId: TX, source: 0 },
			AbortSignal.timeout(5_000),
		);
	return { scan, lookup, receiptReads };
};

describe("EVM family EIP-3009 reference read", () => {
	it("reads no receipt for a zero-value or an over-limit whole-cent transfer", async () => {
		const { usdc, contract } = baseUsdc();
		const zeroTx: Hex = `0x${"01".repeat(32)}`;
		const overTx: Hex = `0x${"02".repeat(32)}`;
		const inRangeTx: Hex = `0x${"03".repeat(32)}`;
		const { scan, receiptReads } = await setup({
			scanned: [
				transferLog(contract, 0, 0n, zeroTx),
				transferLog(contract, 1, usdc.x402!.max + 10_000n, overTx),
				transferLog(contract, 2, 50_000n, inRangeTx),
			],
			receiptLogs: [],
		});
		const scanned = await scan();
		expect(scanned.transfers).toHaveLength(3);
		expect(receiptReads).toEqual([inRangeTx]);
	});

	it("pairs each transfer with the AuthorizationUsed log directly before it", async () => {
		const { contract } = baseUsdc();
		const first = transferLog(contract, 1, 50_000n);
		const second = transferLog(contract, 3, 70_000n);
		const { scan, lookup } = await setup({
			scanned: [first, second],
			receiptLogs: [
				authorizationLog(contract, 0, NONCE_A),
				first,
				authorizationLog(contract, 2, NONCE_B),
				second,
			],
		});
		const expected = [
			{ eventIndex: 1, amount: 50_000n, authorizationNonce: NONCE_A },
			{ eventIndex: 3, amount: 70_000n, authorizationNonce: NONCE_B },
		];
		expect((await scan()).transfers).toMatchObject(expected);
		const looked = await lookup();
		expect(looked.status === "not_found" || looked.status === "reverted").toBe(
			false,
		);
		expect("transfers" in looked ? looked.transfers : []).toMatchObject(
			expected,
		);
	});

	it("gives no nonce to a transfer whose previous log is not its authorization", async () => {
		const { contract } = baseUsdc();
		const plain = transferLog(contract, 2, 50_000n);
		const { scan } = await setup({
			scanned: [plain],
			receiptLogs: [
				authorizationLog(contract, 0, NONCE_A),
				transferLog(contract, 1, 1n),
				plain,
			],
		});
		const [transfer] = (await scan()).transfers;
		expect(transfer?.authorizationNonce).toBeUndefined();
	});
});
