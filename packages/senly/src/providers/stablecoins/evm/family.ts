import { AsyncLocalStorage } from "node:async_hooks";

import { ProviderUnavailableError } from "@senly/errors";
import * as z from "zod";

import { now, realClock } from "@/core/context/clock";
import type {
	ChainFamily,
	DoctorResult,
	ObservedTransfer,
	PaymentInstructions,
} from "@/core/payments/contract";
import { PAYMENT_NETWORK_STALLED } from "@/core/payments/contract";
import {
	DEFAULT_STALL_AFTER_SECONDS,
	HISTORY_PROBE_DEPTH_BLOCKS,
} from "@/core/payments/observe/thresholds";

import { classifyTransportError } from "../errors";
import {
	canonicalEvmAddress,
	canonicalEvmTransaction,
	evmAddressBody,
	evmDestinationProblem,
	evmSimulatedAccount,
} from "./address";
import { bytesToHex, keccak256 } from "./keccak";
import type {
	HexString,
	ViemBlock,
	ViemModule,
	ViemPublicClient,
	ViemRawLog,
} from "./viem-types";

export interface EvmFamilyAssetConfig {
	readonly id: string;
	readonly canonicalAddress: string;
	readonly symbol?: "USDC" | "USDT";
	readonly decimals?: number;
	readonly x402?: {
		readonly name: string;
		readonly version: string;
		readonly min: bigint;
		readonly max: bigint;
	};
}

export interface EvmFamilyNetworkConfig {
	readonly id: string;
	readonly chainId: number;
	readonly rpcUrls: readonly string[];
	readonly assets: readonly EvmFamilyAssetConfig[];
	readonly receivingAccount?: string;
	readonly stallAfterSeconds?: number;
	readonly local?: boolean;
}

export interface EvmFamilyInput {
	readonly viem: ViemModule;
	readonly networks: readonly EvmFamilyNetworkConfig[];
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxBlockRange?: bigint;
	readonly now?: () => Date;
}

const DEFAULT_MAX_BLOCK_RANGE = 2_000n;
const ERC20_TRANSFER_SIGNATURE =
	"event Transfer(address indexed from, address indexed to, uint256 value)";
const SELECTOR_DECIMALS: HexString = "0x313ce567";
const SELECTOR_NAME: HexString = "0x06fdde03";
const SELECTOR_VERSION: HexString = "0x54fd4d50";
const SELECTOR_PAUSED: HexString = "0x5c975abb";
const SELECTOR_USDC_BLACKLISTED = "0xfe575a87";
const SELECTOR_USDT_BLACKLISTED = "0xe47d6060";
const SELECTOR_USDT_BASIS_POINTS_RATE: HexString = "0xdd644f72";
const EIP1967_IMPLEMENTATION_SLOT: HexString =
	"0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const ZERO_STORAGE_WORD =
	"0x0000000000000000000000000000000000000000000000000000000000000000";

const toHex = (value: string): HexString =>
	// SAFETY: callers only pass validated 0x-prefixed hex addresses or transaction hashes.
	value as HexString;

const errorRecordSchema = z.looseObject({
	name: z.string().optional(),
	message: z.string().optional(),
	details: z.string().optional(),
	cause: z.unknown().optional(),
});

const isReceiptNotFoundError = (cause: unknown): boolean => {
	let current: unknown = cause;
	const seen = new Set<unknown>();
	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		const parsed = errorRecordSchema.safeParse(current);
		if (!parsed.success) break;
		if (
			parsed.data.name === "TransactionReceiptNotFoundError" ||
			parsed.data.name === "TransactionNotFoundError"
		) {
			return true;
		}
		current = parsed.data.cause;
	}
	return false;
};

const isFinalizedTagUnsupportedError = (cause: unknown): boolean => {
	let current: unknown = cause;
	const seen = new Set<unknown>();
	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		const parsed = errorRecordSchema.safeParse(current);
		if (!parsed.success) break;
		const message = `${parsed.data.message ?? ""} ${parsed.data.details ?? ""}`;
		if (
			/invalid block tag|unsupported.*finalized|unknown block.*finalized/i.test(
				message,
			)
		) {
			return true;
		}
		current = parsed.data.cause;
	}
	return false;
};

const isHistoryUnavailableError = (cause: unknown): boolean => {
	let current: unknown = cause;
	const seen = new Set<unknown>();
	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		const parsed = errorRecordSchema.safeParse(current);
		if (!parsed.success) break;
		const message = `${parsed.data.message ?? ""} ${parsed.data.details ?? ""}`;
		if (
			parsed.data.name === "BlockNotFoundError" ||
			/missing trie node|historical state|pruned|block not found|header not found|unknown block|ancient block|state.*not available/i.test(
				message,
			)
		) {
			return true;
		}
		current = parsed.data.cause;
	}
	return false;
};

const isContractRevertError = (cause: unknown): boolean => {
	let current: unknown = cause;
	const seen = new Set<unknown>();
	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		const parsed = errorRecordSchema.safeParse(current);
		if (!parsed.success) break;
		const message = `${parsed.data.message ?? ""} ${parsed.data.details ?? ""}`;
		if (
			parsed.data.name === "ContractFunctionExecutionError" ||
			parsed.data.name === "ContractFunctionRevertedError" ||
			parsed.data.name === "CallExecutionError" ||
			/execution reverted|revert|invalid opcode|bad instruction/i.test(message)
		) {
			return true;
		}
		current = parsed.data.cause;
	}
	return false;
};

const encodeAddressCall = (selector: string, address: string): HexString => {
	const cleaned = address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
	return toHex(`${selector}${cleaned}`);
};

const keccakText = (text: string): string =>
	bytesToHex(keccak256(new TextEncoder().encode(text)));

const AUTHORIZATION_USED_TOPIC = `0x${keccakText("AuthorizationUsed(address,bytes32)")}`;
const SELECTOR_AUTHORIZATION_STATE = `0x${keccakText("authorizationState(address,bytes32)").slice(0, 8)}`;
const NONCE_PATTERN = /^0x[0-9a-f]{64}$/;

const isX402Amount = (asset: EvmFamilyAssetConfig, amount: bigint): boolean =>
	asset.x402 !== undefined &&
	asset.decimals !== undefined &&
	amount >= asset.x402.min &&
	amount <= asset.x402.max &&
	amount % 10n ** BigInt(asset.decimals - 2) === 0n;

const authorizationNonceFor = (
	asset: EvmFamilyAssetConfig,
	transfer: { readonly from: string; readonly logIndex: number },
	logs: readonly ViemRawLog[],
): string | undefined => {
	const contract = asset.canonicalAddress.toLowerCase();
	const authorizerTopic = `0x${transfer.from.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
	const previous = logs.find(
		(log) =>
			log.logIndex !== null && Number(log.logIndex) === transfer.logIndex - 1,
	);
	if (previous === undefined || previous.removed === true) return undefined;
	const [topic, authorizer, nonce] = previous.topics;
	if (
		previous.topics.length !== 3 ||
		previous.address.toLowerCase() !== contract ||
		topic?.toLowerCase() !== AUTHORIZATION_USED_TOPIC ||
		authorizer?.toLowerCase() !== authorizerTopic
	) {
		return undefined;
	}
	return nonce?.toLowerCase();
};

const decodeUint256 = (data: HexString | undefined): bigint | null => {
	if (data === undefined || !/^0x[0-9a-fA-F]+$/.test(data)) return null;
	if (data.length < 66) return null;
	try {
		return BigInt(data.slice(0, 66));
	} catch {
		return null;
	}
};

const decodeAbiString = (data: HexString | undefined): string | null => {
	if (data === undefined || !/^0x([0-9a-fA-F]{2})*$/.test(data)) return null;
	const body = data.slice(2);
	if (body.length < 128) return null;
	const offset = Number.parseInt(body.slice(0, 64), 16) * 2;
	if (!Number.isSafeInteger(offset) || offset + 64 > body.length) return null;
	const length = Number.parseInt(body.slice(offset, offset + 64), 16) * 2;
	const start = offset + 64;
	if (!Number.isSafeInteger(length) || start + length > body.length) {
		return null;
	}
	const bytes = new Uint8Array(length / 2);
	for (let index = 0; index < bytes.length; index += 1) {
		bytes[index] = Number.parseInt(
			body.slice(start + index * 2, start + index * 2 + 2),
			16,
		);
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
};

const unavailableFor = (
	cause: unknown,
	source: number,
): ProviderUnavailableError => {
	const classified = classifyTransportError(cause, realClock.now().getTime());
	if (classified.rateLimited) {
		return new ProviderUnavailableError({
			source,
			retryAfterMs: classified.retryAfterMs ?? 0,
		});
	}
	return new ProviderUnavailableError({ source });
};

interface BlockMeta {
	readonly number: bigint;
	readonly hash: string;
	readonly time: Date;
}

const requireBlockMeta = (block: ViemBlock, source: number): BlockMeta => {
	if (block.number === null || block.hash === null) {
		throw new ProviderUnavailableError({ source });
	}
	return {
		number: block.number,
		hash: block.hash.toLowerCase(),
		time: new Date(Number(block.timestamp) * 1000),
	};
};

const combineSignals = (
	active: AbortSignal | undefined,
	existing: AbortSignal | null | undefined,
): AbortSignal | undefined => {
	if (active && existing) return AbortSignal.any([active, existing]);
	return active ?? existing ?? undefined;
};

export const createEvmFamily = (input: EvmFamilyInput): ChainFamily => {
	const { viem } = input;
	const maxBlockRange = input.maxBlockRange ?? DEFAULT_MAX_BLOCK_RANGE;
	const clockNow = input.now ?? (() => now());
	const observedUsdcImplementation = new Map<string, string>();
	const transferEvent = viem.parseAbiItem(ERC20_TRANSFER_SIGNATURE);
	const transferAbi = [transferEvent] as const;
	const signalStore = new AsyncLocalStorage<{
		readonly signal: AbortSignal;
		readonly source: number;
	}>();
	const baseFetch = input.fetchFn ?? globalThis.fetch;

	const fetchWithSignal = async (
		resource: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> => {
		const active = signalStore.getStore();
		if (active?.signal.aborted) {
			throw new ProviderUnavailableError({ source: active.source });
		}
		const signal = combineSignals(active?.signal, init?.signal);
		return baseFetch(resource, signal ? { ...init, signal } : init);
	};

	const networkEntries = new Map<
		string,
		{
			readonly config: EvmFamilyNetworkConfig;
			readonly clients: readonly ViemPublicClient[];
			readonly assetById: ReadonlyMap<string, EvmFamilyAssetConfig>;
			readonly assetByAddress: ReadonlyMap<string, EvmFamilyAssetConfig>;
		}
	>();

	for (const config of input.networks) {
		const clients = config.rpcUrls.map((url) =>
			viem.createPublicClient({
				transport: viem.http(url, {
					retryCount: 0,
					fetchFn: fetchWithSignal,
				}),
			}),
		);
		networkEntries.set(config.id, {
			config,
			clients,
			assetById: new Map(config.assets.map((asset) => [asset.id, asset])),
			assetByAddress: new Map(
				config.assets.map((asset) => [
					asset.canonicalAddress.toLowerCase(),
					asset,
				]),
			),
		});
	}

	const networksByAddress = new Map<string, string[]>();
	for (const config of input.networks) {
		const addresses = config.assets.map((asset) =>
			asset.canonicalAddress.toLowerCase(),
		);
		if (config.receivingAccount !== undefined) {
			addresses.push(config.receivingAccount.toLowerCase());
		}
		for (const address of new Set(addresses)) {
			const networks = networksByAddress.get(address) ?? [];
			networks.push(config.id);
			networksByAddress.set(address, networks);
		}
	}

	const requireClient = (networkId: string, source: number) => {
		const entry = networkEntries.get(networkId);
		const client = entry?.clients[source];
		if (entry === undefined || client === undefined) {
			throw new ProviderUnavailableError({ source });
		}
		return { entry, client };
	};

	const callRpc = async <T>(
		source: number,
		signal: AbortSignal,
		run: () => Promise<T>,
	): Promise<T> => {
		if (signal.aborted) {
			throw new ProviderUnavailableError({ source });
		}
		try {
			return await signalStore.run({ signal, source }, run);
		} catch (error) {
			if (error instanceof ProviderUnavailableError) throw error;
			throw unavailableFor(error, source);
		}
	};

	const decodeReceiptLogs = (
		networkId: string,
		assetByAddress: ReadonlyMap<string, EvmFamilyAssetConfig>,
		logs: readonly ViemRawLog[],
		blockRef: bigint,
		blockId: string,
		blockTime: Date,
		txId: string,
	): ObservedTransfer[] => {
		const transfers: ObservedTransfer[] = [];
		for (const log of logs) {
			if (log.removed === true) continue;
			const asset = assetByAddress.get(log.address.toLowerCase());
			if (asset === undefined || log.topics.length === 0) continue;
			try {
				const decoded = viem.decodeEventLog({
					abi: transferAbi,
					data: log.data,
					topics: log.topics,
					strict: true,
				});
				if (decoded.eventName !== "Transfer") continue;
				const from = decoded.args.from?.toLowerCase();
				const to = decoded.args.to?.toLowerCase();
				const amount = decoded.args.value;
				if (
					from === undefined ||
					to === undefined ||
					amount === undefined ||
					log.logIndex === null
				) {
					continue;
				}
				const nonce = isX402Amount(asset, amount)
					? authorizationNonceFor(
							asset,
							{ from, logIndex: Number(log.logIndex) },
							logs,
						)
					: undefined;
				const transfer: ObservedTransfer = {
					network: networkId,
					assetId: asset.id,
					txId,
					eventIndex: Number(log.logIndex),
					from,
					to,
					amount,
					references: [],
					blockRef,
					blockId,
					blockTime,
				};
				if (nonce !== undefined) transfer.authorizationNonce = nonce;
				transfers.push(transfer);
			} catch {
				continue;
			}
		}
		transfers.sort((left, right) => left.eventIndex - right.eventIndex);
		return transfers;
	};

	const resolveLogsToTransfers = async (
		client: ViemPublicClient,
		source: number,
		signal: AbortSignal,
		networkId: string,
		asset: EvmFamilyAssetConfig,
		logs: readonly {
			readonly blockNumber: bigint | null;
			readonly blockHash: HexString | null;
			readonly transactionHash: HexString | null;
			readonly logIndex: number | null;
			readonly removed?: boolean;
			readonly args?: {
				readonly from?: HexString;
				readonly to?: HexString;
				readonly value?: bigint;
			};
		}[],
		knownBlocks: Map<string, Date>,
	): Promise<ObservedTransfer[]> => {
		const transfers: ObservedTransfer[] = [];
		const receiptLogs = new Map<string, readonly ViemRawLog[]>();
		for (const log of logs) {
			if (log.removed === true) continue;
			const from = log.args?.from?.toLowerCase();
			const to = log.args?.to?.toLowerCase();
			const amount = log.args?.value;
			if (
				from === undefined ||
				to === undefined ||
				amount === undefined ||
				log.blockNumber === null ||
				log.blockHash === null ||
				log.transactionHash === null ||
				log.logIndex === null
			) {
				continue;
			}
			const blockHash = log.blockHash;
			const blockId = blockHash.toLowerCase();
			let blockTime = knownBlocks.get(blockId);
			if (blockTime === undefined) {
				const fetched = await callRpc(source, signal, () =>
					client.getBlock({ blockHash }),
				);
				blockTime = requireBlockMeta(fetched, source).time;
				knownBlocks.set(blockId, blockTime);
			}
			const txId = log.transactionHash.toLowerCase();
			let nonce: string | undefined;
			if (isX402Amount(asset, amount)) {
				let logsOfTx = receiptLogs.get(txId);
				if (logsOfTx === undefined) {
					const hash = log.transactionHash;
					const receipt = await callRpc(source, signal, () =>
						client.getTransactionReceipt({ hash }),
					);
					logsOfTx = receipt.logs;
					receiptLogs.set(txId, logsOfTx);
				}
				nonce = authorizationNonceFor(
					asset,
					{ from, logIndex: Number(log.logIndex) },
					logsOfTx,
				);
			}
			const transfer: ObservedTransfer = {
				network: networkId,
				assetId: asset.id,
				txId,
				eventIndex: Number(log.logIndex),
				from,
				to,
				amount,
				references: [],
				blockRef: log.blockNumber,
				blockId,
				blockTime,
			};
			if (nonce !== undefined) transfer.authorizationNonce = nonce;
			transfers.push(transfer);
		}
		transfers.sort((left, right) =>
			left.blockRef !== right.blockRef
				? left.blockRef < right.blockRef
					? -1
					: 1
				: left.eventIndex - right.eventIndex,
		);
		return transfers;
	};

	return {
		family: "evm",
		networks: () =>
			[...networkEntries.values()].map(({ config }) => ({
				id: config.id,
				sources: config.rpcUrls.length,
			})),
		canonicalAddress: (_network, value) => canonicalEvmAddress(value),
		addressBody: (_network, canonical) => evmAddressBody(canonical),
		destinationProblem: (_network, value) => evmDestinationProblem(value),
		canonicalTransaction: (_network, value) => canonicalEvmTransaction(value),
		simulatedAccount: evmSimulatedAccount,
		describePayment: ({
			network,
			asset,
			recipient,
			amount,
			reference,
		}): PaymentInstructions => ({
			type: "send_transfer",
			network,
			assetId: asset,
			recipient,
			amount,
			paymentUri: null,
			reference: reference ?? null,
		}),
		finalHead: async ({ network, source }, signal) => {
			const { client } = requireClient(network, source);
			const block = await callRpc(source, signal, () =>
				client.getBlock({ blockTag: "finalized" }),
			);
			const meta = requireBlockMeta(block, source);
			return {
				position: meta.number.toString(),
				height: meta.number,
				blockId: meta.hash,
				blockTime: meta.time,
			};
		},
		scan: async (
			{ network, asset, recipient, after, upTo, source },
			signal,
		) => {
			const { entry, client } = requireClient(network, source);
			const assetConfig = entry.assetById.get(asset);
			if (assetConfig === undefined) {
				throw new ProviderUnavailableError({ source });
			}
			let afterBlock: bigint;
			let upToBlock: bigint;
			try {
				afterBlock = BigInt(after);
				upToBlock = BigInt(upTo);
			} catch {
				throw new ProviderUnavailableError({ source });
			}
			if (upToBlock <= afterBlock) {
				return {
					transfers: [],
					upToBlockId: null,
					next: after,
					nextHeight: afterBlock,
					nextTime: null,
				};
			}
			const fromBlock = afterBlock + 1n;
			const endBlock =
				upToBlock - afterBlock > maxBlockRange
					? afterBlock + maxBlockRange
					: upToBlock;
			const [logs, endBlockRaw] = await Promise.all([
				callRpc(source, signal, () =>
					client.getLogs({
						address: toHex(assetConfig.canonicalAddress),
						event: transferEvent,
						args: { to: toHex(recipient) },
						fromBlock,
						toBlock: endBlock,
					}),
				),
				callRpc(source, signal, () =>
					client.getBlock({ blockNumber: endBlock }),
				),
			]);
			const endMeta = requireBlockMeta(endBlockRaw, source);
			const knownBlocks = new Map<string, Date>([[endMeta.hash, endMeta.time]]);
			const transfers = await resolveLogsToTransfers(
				client,
				source,
				signal,
				network,
				assetConfig,
				logs,
				knownBlocks,
			);
			return {
				transfers,
				upToBlockId: endMeta.hash,
				next: endMeta.number.toString(),
				nextHeight: endMeta.number,
				nextTime: endMeta.time,
			};
		},
		scanUnfinal: async (
			{ network, asset, recipient, after, source },
			signal,
		) => {
			const { entry, client } = requireClient(network, source);
			const assetConfig = entry.assetById.get(asset);
			if (assetConfig === undefined) {
				throw new ProviderUnavailableError({ source });
			}
			let afterBlock: bigint;
			try {
				afterBlock = BigInt(after);
			} catch {
				throw new ProviderUnavailableError({ source });
			}
			const latestRaw = await callRpc(source, signal, () =>
				client.getBlock({ blockTag: "latest" }),
			);
			const latest = requireBlockMeta(latestRaw, source);
			if (latest.number <= afterBlock) {
				return { transfers: [], target: latest.number };
			}
			const fromBlock = afterBlock + 1n;
			const toBlock =
				latest.number - afterBlock > maxBlockRange
					? afterBlock + maxBlockRange
					: latest.number;
			const logs = await callRpc(source, signal, () =>
				client.getLogs({
					address: toHex(assetConfig.canonicalAddress),
					event: transferEvent,
					args: { to: toHex(recipient) },
					fromBlock,
					toBlock,
				}),
			);
			const knownBlocks = new Map<string, Date>([[latest.hash, latest.time]]);
			const transfers = await resolveLogsToTransfers(
				client,
				source,
				signal,
				network,
				assetConfig,
				logs,
				knownBlocks,
			);
			return { transfers, target: latest.number };
		},
		lookup: async ({ network, txId, source }, signal) => {
			const { entry, client } = requireClient(network, source);
			const canonical = canonicalEvmTransaction(txId);
			if (canonical === null) {
				return { status: "not_found" };
			}
			if (signal.aborted) {
				throw new ProviderUnavailableError({ source });
			}
			const hash = toHex(canonical);
			let receipt;
			try {
				receipt = await signalStore.run({ signal, source }, () =>
					client.getTransactionReceipt({ hash }),
				);
			} catch (error) {
				if (isReceiptNotFoundError(error)) {
					return { status: "not_found" };
				}
				if (error instanceof ProviderUnavailableError) throw error;
				throw unavailableFor(error, source);
			}
			if (receipt.status === "reverted") {
				return { status: "reverted" };
			}
			if (receipt.status !== "success") {
				throw new ProviderUnavailableError({ source });
			}
			const [finalBlockRaw, txBlockRaw] = await Promise.all([
				callRpc(source, signal, () =>
					client.getBlock({ blockTag: "finalized" }),
				),
				callRpc(source, signal, () =>
					client.getBlock({ blockHash: receipt.blockHash }),
				),
			]);
			const finalMeta = requireBlockMeta(finalBlockRaw, source);
			const txMeta = requireBlockMeta(txBlockRaw, source);
			const transfers = decodeReceiptLogs(
				network,
				entry.assetByAddress,
				receipt.logs,
				receipt.blockNumber,
				receipt.blockHash.toLowerCase(),
				txMeta.time,
				receipt.transactionHash.toLowerCase(),
			);
			if (receipt.blockNumber <= finalMeta.number) {
				const canonicalBlock =
					receipt.blockNumber === finalMeta.number
						? finalMeta
						: requireBlockMeta(
								await callRpc(source, signal, () =>
									client.getBlock({ blockNumber: receipt.blockNumber }),
								),
								source,
							);
				if (canonicalBlock.hash !== receipt.blockHash.toLowerCase()) {
					return { status: "not_found" };
				}
				return { status: "final", transfers };
			}
			return { status: "pending", transfers };
		},
		check: async ({ network, source, doctor }, signal) => {
			const { entry, client } = requireClient(network, source);
			const results: DoctorResult[] = [];
			const chainId = await callRpc(source, signal, () => client.getChainId());
			results.push({
				id: `source_${source}_chain_id`,
				status: chainId === entry.config.chainId ? "pass" : "fail",
				code:
					chainId === entry.config.chainId ? null : "STABLECOIN_CHAIN_MISMATCH",
			});
			if (signal.aborted) {
				throw new ProviderUnavailableError({ source });
			}

			let finalizedMeta: BlockMeta | null = null;
			try {
				const finalized = await signalStore.run({ signal, source }, () =>
					client.getBlock({ blockTag: "finalized" }),
				);
				finalizedMeta = requireBlockMeta(finalized, source);
				results.push({
					id: `source_${source}_finalized_head`,
					status: "pass",
					code: null,
				});
			} catch (error) {
				if (isFinalizedTagUnsupportedError(error)) {
					results.push({
						id: `source_${source}_finalized_head`,
						status: "fail",
						code: "STABLECOIN_FINALIZED_TAG_UNSUPPORTED",
					});
				} else if (error instanceof ProviderUnavailableError) {
					throw error;
				} else {
					throw unavailableFor(error, source);
				}
			}

			const latestBlock = await callRpc(source, signal, () =>
				client.getBlock({ blockTag: "latest" }),
			);
			const latestMeta = requireBlockMeta(latestBlock, source);
			if (entry.config.local === true) {
				results.push({
					id: `source_${source}_latest_head`,
					status: "pass",
					code: null,
					latestBlockTime: latestMeta.time,
				});
			} else {
				const stallAfterSeconds =
					entry.config.stallAfterSeconds ?? DEFAULT_STALL_AFTER_SECONDS;
				const latestAgeSeconds = Math.floor(
					(clockNow().getTime() - latestMeta.time.getTime()) / 1000,
				);
				const stalled = latestAgeSeconds > stallAfterSeconds;
				results.push({
					id: `source_${source}_latest_head`,
					status: stalled ? "fail" : "pass",
					code: stalled ? PAYMENT_NETWORK_STALLED : null,
					latestBlockTime: latestMeta.time,
				});
			}

			if (finalizedMeta !== null && finalizedMeta.number > 0n) {
				const probeBlockNumber =
					finalizedMeta.number > HISTORY_PROBE_DEPTH_BLOCKS
						? finalizedMeta.number - HISTORY_PROBE_DEPTH_BLOCKS
						: 0n;
				try {
					const probeBlock = await signalStore.run({ signal, source }, () =>
						client.getBlock({ blockNumber: probeBlockNumber }),
					);
					const historyAvailable =
						probeBlock.number !== null && probeBlock.hash !== null;
					results.push({
						id: `source_${source}_history`,
						status: historyAvailable ? "pass" : "fail",
						code: historyAvailable ? null : "STABLECOIN_HISTORY_UNAVAILABLE",
					});
				} catch (error) {
					if (isHistoryUnavailableError(error)) {
						results.push({
							id: `source_${source}_history`,
							status: "fail",
							code: "STABLECOIN_HISTORY_UNAVAILABLE",
						});
					} else if (error instanceof ProviderUnavailableError) {
						throw error;
					} else {
						throw unavailableFor(error, source);
					}
				}
			}

			const scannedAsset = entry.config.assets[0];
			if (
				doctor === true &&
				finalizedMeta !== null &&
				scannedAsset !== undefined
			) {
				const toBlock = finalizedMeta.number;
				const fromBlock =
					toBlock >= maxBlockRange ? toBlock - maxBlockRange + 1n : 0n;
				const receiving = entry.config.receivingAccount;
				if (signal.aborted) {
					throw new ProviderUnavailableError({ source });
				}
				try {
					await signalStore.run({ signal, source }, () =>
						client.getLogs({
							address: toHex(scannedAsset.canonicalAddress),
							event: transferEvent,
							args:
								receiving === undefined ? undefined : { to: toHex(receiving) },
							fromBlock,
							toBlock,
						}),
					);
					results.push({
						id: `source_${source}_log_range`,
						status: "pass",
						code: null,
					});
				} catch (error) {
					if (error instanceof ProviderUnavailableError) throw error;
					results.push({
						id: `source_${source}_log_range`,
						status: "inconclusive",
						code: "STABLECOIN_LOG_RANGE_UNANSWERED",
					});
				}
			}

			const safeContractCall = async (
				address: HexString,
				data: HexString,
			): Promise<
				| { readonly ok: true; readonly data: HexString | undefined }
				| { readonly ok: false }
			> => {
				if (signal.aborted) {
					throw new ProviderUnavailableError({ source });
				}
				if (!client.call) {
					return { ok: false };
				}
				try {
					const reply = await signalStore.run({ signal, source }, () =>
						client.call!({ to: address, data }),
					);
					return { ok: true, data: reply.data };
				} catch (error) {
					if (isContractRevertError(error)) {
						return { ok: false };
					}
					if (error instanceof ProviderUnavailableError) throw error;
					throw unavailableFor(error, source);
				}
			};

			const codeAt = new Map<string, HexString | undefined>();
			for (const asset of entry.config.assets) {
				const tokenAddress = toHex(asset.canonicalAddress);
				const code = await callRpc(source, signal, () =>
					client.getCode({ address: tokenAddress }),
				);
				codeAt.set(asset.canonicalAddress.toLowerCase(), code);
				const deployed = code !== undefined && code.length > 2 && code !== "0x";
				results.push({
					id: `source_${source}_contract_${asset.id}`,
					status: deployed ? "pass" : "fail",
					code: deployed ? null : "STABLECOIN_CONTRACT_NOT_DEPLOYED",
				});
				if (!deployed) continue;

				if (client.call) {
					const expectedDecimals = asset.decimals;
					if (expectedDecimals !== undefined) {
						const decimalsCall = await safeContractCall(
							tokenAddress,
							SELECTOR_DECIMALS,
						);
						const decodedDecimals = decimalsCall.ok
							? decodeUint256(decimalsCall.data)
							: null;
						const decimalsOk =
							decodedDecimals !== null &&
							decodedDecimals === BigInt(expectedDecimals);
						results.push({
							id: `source_${source}_decimals_${asset.id}`,
							status: decimalsOk ? "pass" : "fail",
							code: decimalsOk ? null : "STABLECOIN_DECIMALS_MISMATCH",
						});
					}

					const pausedCall = await safeContractCall(
						tokenAddress,
						SELECTOR_PAUSED,
					);
					if (pausedCall.ok) {
						const pausedValue = decodeUint256(pausedCall.data);
						const isPaused = pausedValue !== null && pausedValue !== 0n;
						results.push({
							id: `source_${source}_paused_${asset.id}`,
							status: isPaused ? "fail" : "pass",
							code: isPaused ? "STABLECOIN_TOKEN_PAUSED" : null,
							holdSettlement: isPaused,
						});
					}

					if (entry.config.receivingAccount !== undefined) {
						const blacklistSelector =
							asset.symbol === "USDT"
								? SELECTOR_USDT_BLACKLISTED
								: SELECTOR_USDC_BLACKLISTED;
						const blacklistCall = await safeContractCall(
							tokenAddress,
							encodeAddressCall(
								blacklistSelector,
								entry.config.receivingAccount,
							),
						);
						if (blacklistCall.ok) {
							const blacklistedValue = decodeUint256(blacklistCall.data);
							const isBlacklisted =
								blacklistedValue !== null && blacklistedValue !== 0n;
							results.push({
								id: `source_${source}_blacklist_${asset.id}`,
								status: isBlacklisted ? "fail" : "pass",
								code: isBlacklisted ? "STABLECOIN_ADDRESS_BLACKLISTED" : null,
								holdSettlement: isBlacklisted,
							});
						}
					}

					if (asset.symbol === "USDT") {
						const feeCall = await safeContractCall(
							tokenAddress,
							SELECTOR_USDT_BASIS_POINTS_RATE,
						);
						const feeRate = feeCall.ok ? decodeUint256(feeCall.data) : null;
						const feeZero = feeRate !== null && feeRate === 0n;
						results.push({
							id: `source_${source}_fee_rate_${asset.id}`,
							status: feeZero ? "pass" : "fail",
							code: feeZero ? null : "STABLECOIN_USDT_FEE_ENABLED",
							holdSettlement: !feeZero,
						});
					}
				}

				if (asset.symbol === "USDC" && client.getStorageAt) {
					const rawSlot = await callRpc(source, signal, () =>
						client.getStorageAt!({
							address: tokenAddress,
							slot: EIP1967_IMPLEMENTATION_SLOT,
						}),
					);
					const normalizedSlot = (rawSlot ?? ZERO_STORAGE_WORD).toLowerCase();
					const implKey = `${network}:${asset.id}`;
					const previousImpl = observedUsdcImplementation.get(implKey);
					if (normalizedSlot === ZERO_STORAGE_WORD) {
						results.push({
							id: `source_${source}_eip1967_impl_${asset.id}`,
							status: "warn",
							code: "STABLECOIN_USDC_IMPLEMENTATION_UNSET",
						});
					} else if (
						previousImpl !== undefined &&
						previousImpl !== normalizedSlot
					) {
						observedUsdcImplementation.set(implKey, normalizedSlot);
						results.push({
							id: `source_${source}_eip1967_impl_${asset.id}`,
							status: "warn",
							code: "STABLECOIN_USDC_IMPLEMENTATION_CHANGED",
						});
					} else {
						observedUsdcImplementation.set(implKey, normalizedSlot);
						results.push({
							id: `source_${source}_eip1967_impl_${asset.id}`,
							status: "pass",
							code: null,
						});
					}
				}
			}

			for (const [address, networks] of networksByAddress) {
				if (
					doctor !== true ||
					networks.length < 2 ||
					!networks.includes(network)
				) {
					continue;
				}
				const ownCode = codeAt.has(address)
					? codeAt.get(address)
					: await callRpc(source, signal, () =>
							client.getCode({ address: toHex(address) }),
						);
				let compared = 0;
				const mismatched: string[] = [];
				for (const other of networks) {
					const otherClient = networkEntries.get(other)?.clients[0];
					if (other === network || otherClient === undefined) continue;
					let otherCode: HexString | undefined;
					try {
						otherCode = await signalStore.run({ signal, source }, () =>
							otherClient.getCode({ address: toHex(address) }),
						);
					} catch (error) {
						if (error instanceof ProviderUnavailableError) throw error;
						continue;
					}
					compared += 1;
					if (
						(otherCode ?? "0x").toLowerCase() !==
						(ownCode ?? "0x").toLowerCase()
					) {
						mismatched.push(other);
					}
				}
				if (compared === 0) continue;
				results.push({
					id: `source_${source}_code_match_${address}`,
					status: mismatched.length > 0 ? "warn" : "pass",
					code:
						mismatched.length > 0 ? "STABLECOIN_CONTRACT_CODE_MISMATCH" : null,
				});
			}
			return results;
		},
		checkX402: async ({ network, source }, signal) => {
			const { entry, client } = requireClient(network, source);
			const call = client.call;
			if (call === undefined) {
				throw new ProviderUnavailableError({ source });
			}
			const read = async (address: HexString, data: HexString) => {
				if (signal.aborted) {
					throw new ProviderUnavailableError({ source });
				}
				try {
					const reply = await signalStore.run({ signal, source }, () =>
						call({ to: address, data }),
					);
					return reply.data;
				} catch (error) {
					if (isContractRevertError(error)) return undefined;
					if (error instanceof ProviderUnavailableError) throw error;
					throw unavailableFor(error, source);
				}
			};
			const results: DoctorResult[] = [];
			for (const asset of entry.config.assets) {
				if (asset.x402 === undefined) continue;
				const tokenAddress = toHex(asset.canonicalAddress);
				const name = decodeAbiString(await read(tokenAddress, SELECTOR_NAME));
				const version = decodeAbiString(
					await read(tokenAddress, SELECTOR_VERSION),
				);
				const matches =
					name === asset.x402.name && version === asset.x402.version;
				results.push({
					id: `source_${source}_x402_domain_${asset.id}`,
					status: matches ? "pass" : "fail",
					code: matches ? null : "X402_DOMAIN_MISMATCH",
				});
			}
			return results;
		},
		authorizationState: async (
			{ network, asset, authorizer, nonce, source },
			signal,
		) => {
			const { entry, client } = requireClient(network, source);
			const assetConfig = entry.assetById.get(asset);
			const call = client.call;
			const authorizerAddress = canonicalEvmAddress(authorizer);
			const nonceHex = nonce.toLowerCase();
			if (
				assetConfig?.x402 === undefined ||
				call === undefined ||
				authorizerAddress === null ||
				!NONCE_PATTERN.test(nonceHex)
			) {
				throw new ProviderUnavailableError({ source });
			}
			const data = toHex(
				`${encodeAddressCall(SELECTOR_AUTHORIZATION_STATE, authorizerAddress)}${nonceHex.slice(2)}`,
			);
			const reply = await callRpc(source, signal, () =>
				call({ to: toHex(assetConfig.canonicalAddress), data }),
			);
			const state = decodeUint256(reply.data);
			if (state === null) throw new ProviderUnavailableError({ source });
			return state !== 0n;
		},
	};
};
