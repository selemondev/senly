import { AsyncLocalStorage } from "node:async_hooks";

import { ProviderUnavailableError } from "@senly/errors";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import type {
	ChainFamily,
	DoctorResult,
	ObservedTransfer,
	PaymentInstructions,
} from "@/core/payments/contract";

import { classifyTransportError } from "../errors";
import { canonicalEvmAddress, evmSimulatedAccount } from "./address";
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
}

export interface EvmFamilyNetworkConfig {
	readonly id: string;
	readonly chainId: number;
	readonly rpcUrls: readonly string[];
	readonly assets: readonly EvmFamilyAssetConfig[];
}

export interface EvmFamilyInput {
	readonly viem: ViemModule;
	readonly networks: readonly EvmFamilyNetworkConfig[];
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxBlockRange?: bigint;
}

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const DEFAULT_MAX_BLOCK_RANGE = 2_000n;
const ERC20_TRANSFER_SIGNATURE =
	"event Transfer(address indexed from, address indexed to, uint256 value)";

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
				transfers.push({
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
				});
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
		assetId: string,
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
			transfers.push({
				network: networkId,
				assetId,
				txId: log.transactionHash.toLowerCase(),
				eventIndex: Number(log.logIndex),
				from,
				to,
				amount,
				references: [],
				blockRef: log.blockNumber,
				blockId,
				blockTime,
			});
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
				asset,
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
				asset,
				logs,
				knownBlocks,
			);
			return { transfers, target: latest.number };
		},
		lookup: async ({ network, txId, source }, signal) => {
			const { entry, client } = requireClient(network, source);
			const trimmed = txId.trim();
			if (!TX_HASH_PATTERN.test(trimmed)) {
				return { status: "not_found" };
			}
			if (signal.aborted) {
				throw new ProviderUnavailableError({ source });
			}
			const hash = toHex(trimmed.toLowerCase());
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
		check: async ({ network, source }, signal) => {
			const { entry, client } = requireClient(network, source);
			const results: DoctorResult[] = [];
			const chainId = await callRpc(source, signal, () => client.getChainId());
			results.push({
				id: `source_${source}_chain_id`,
				status: chainId === entry.config.chainId ? "pass" : "fail",
				code:
					chainId === entry.config.chainId
						? null
						: "STABLECOIN_CHAIN_ID_MISMATCH",
			});
			if (signal.aborted) {
				throw new ProviderUnavailableError({ source });
			}
			try {
				const finalized = await signalStore.run({ signal, source }, () =>
					client.getBlock({ blockTag: "finalized" }),
				);
				requireBlockMeta(finalized, source);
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
			for (const asset of entry.config.assets) {
				const code = await callRpc(source, signal, () =>
					client.getCode({ address: toHex(asset.canonicalAddress) }),
				);
				const deployed = code !== undefined && code.length > 2 && code !== "0x";
				results.push({
					id: `source_${source}_contract_${asset.id}`,
					status: deployed ? "pass" : "fail",
					code: deployed ? null : "STABLECOIN_CONTRACT_NOT_DEPLOYED",
				});
			}
			return results;
		},
	};
};
