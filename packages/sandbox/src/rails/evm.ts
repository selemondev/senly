import { createHash } from "node:crypto";

export const DEFAULT_EVM_CHAIN_ID = 31337;
export const DEFAULT_EVM_USDC_ADDRESS =
	"0x5FbDB2315678afecb367f032d93F642f64180aa3";
export const DEFAULT_EVM_BUYER_ADDRESS =
	"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
export const ERC20_TRANSFER_TOPIC =
	"0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const ZERO_WORD = `0x${"0".repeat(64)}`;
const SELECTOR_DECIMALS = "0x313ce567";
const SELECTOR_NAME = "0x06fdde03";
const SELECTOR_VERSION = "0x54fd4d50";
const SELECTOR_PAUSED = "0x5c975abb";
const SELECTOR_USDC_BLACKLISTED = "0xfe575a87";
const SELECTOR_USDT_BLACKLISTED = "0xe47d6060";
const SELECTOR_USDT_BASIS_POINTS_RATE = "0xdd644f72";

export interface EvmSandboxTransfer {
	readonly txHash: string;
	readonly blockNumber: number;
	readonly blockHash: string;
	readonly logIndex: number;
	readonly tokenAddress: string;
	readonly from: string;
	readonly to: string;
	readonly amountBaseUnits: string;
	readonly timestampSeconds: number;
}

interface EvmBlockRecord {
	readonly number: number;
	readonly hash: string;
	readonly parentHash: string;
	readonly timestampSeconds: number;
}

export interface EvmTransferInput {
	readonly to: string;
	readonly amountBaseUnits: string | number | bigint;
	readonly from?: string;
	readonly tokenAddress?: string;
	readonly finalized?: boolean;
}

export interface EvmSandboxRail {
	readonly chainId: number;
	readonly defaultTokenAddress: string;
	readonly recordTransfer: (input: EvmTransferInput) => EvmSandboxTransfer;
	readonly advanceBlocks: (count?: number, finalize?: boolean) => {
		readonly blockNumber: number;
		readonly finalizedBlockNumber: number;
	};
	readonly getState: () => {
		readonly chainId: number;
		readonly blockNumber: number;
		readonly finalizedBlockNumber: number;
		readonly defaultTokenAddress: string;
		readonly transfers: readonly EvmSandboxTransfer[];
	};
	readonly handleRpc: (requestBody: unknown) => object;
	readonly reset: () => void;
}

const toQuantityHex = (value: number | bigint): string =>
	`0x${BigInt(value).toString(16)}`;

const padTopicAddress = (address: string): string => {
	const clean = address.toLowerCase().replace(/^0x/, "");
	return `0x${clean.padStart(64, "0")}`;
};

const padUint256Hex = (value: bigint): string =>
	`0x${value.toString(16).padStart(64, "0")}`;

const encodeAbiString = (text: string): string => {
	const bytes = Buffer.from(text, "utf8");
	const offset = "0000000000000000000000000000000000000000000000000000000000000020";
	const length = bytes.length.toString(16).padStart(64, "0");
	const paddedLength = Math.ceil(bytes.length / 32) * 32;
	const data = bytes.toString("hex").padEnd(paddedLength * 2, "0");
	return `0x${offset}${length}${data}`;
};

const hashHex = (seed: string): string =>
	`0x${createHash("sha256").update(seed).digest("hex")}`;

const normalizeAddress = (address: string): string => {
	const trimmed = address.trim();
	if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
		throw new Error(`Invalid EVM address '${address}'. Expected 0x + 40 hex characters.`);
	}
	return trimmed.toLowerCase();
};

const parseBaseUnits = (raw: string | number | bigint): bigint => {
	const parsed =
		typeof raw === "bigint"
			? raw
			: typeof raw === "number"
				? BigInt(Math.trunc(raw))
				: BigInt(raw.trim());
	if (parsed <= 0n) {
		throw new Error("amountBaseUnits must be a positive integer.");
	}
	return parsed;
};

const parseBlockTag = (
	tag: unknown,
	latestBlockNumber: number,
	finalizedBlockNumber: number,
): number => {
	if (tag === "latest" || tag === "pending" || tag === undefined || tag === null) {
		return latestBlockNumber;
	}
	if (tag === "finalized" || tag === "safe") {
		return finalizedBlockNumber;
	}
	if (tag === "earliest") {
		return 0;
	}
	if (typeof tag === "string" && tag.startsWith("0x")) {
		return Number.parseInt(tag, 16);
	}
	return Number(tag);
};

export const createEvmSandboxRail = (options?: {
	readonly now?: () => Date;
	readonly chainId?: number;
	readonly defaultTokenAddress?: string;
}): EvmSandboxRail => {
	const now = options?.now ?? (() => new Date());
	const chainId = options?.chainId ?? DEFAULT_EVM_CHAIN_ID;
	const defaultTokenAddress = (
		options?.defaultTokenAddress ?? DEFAULT_EVM_USDC_ADDRESS
	).toLowerCase();

	const blocksByNumber = new Map<number, EvmBlockRecord>();
	const blocksByHash = new Map<string, EvmBlockRecord>();
	const transfers: EvmSandboxTransfer[] = [];
	const knownTokenContracts = new Set<string>([defaultTokenAddress]);
	let latestBlockNumber = 0;
	let finalizedBlockNumber = 0;
	let txCounter = 0;

	const seedGenesis = (): void => {
		blocksByNumber.clear();
		blocksByHash.clear();
		transfers.length = 0;
		knownTokenContracts.clear();
		knownTokenContracts.add(defaultTokenAddress);
		latestBlockNumber = 0;
		finalizedBlockNumber = 0;
		txCounter = 0;

		const genesis: EvmBlockRecord = {
			number: 0,
			hash: hashHex(`evm-genesis-${chainId}`),
			parentHash: ZERO_WORD,
			timestampSeconds: Math.floor(now().getTime() / 1000) - 60,
		};
		blocksByNumber.set(0, genesis);
		blocksByHash.set(genesis.hash, genesis);
	};

	const mintBlock = (finalize: boolean): EvmBlockRecord => {
		const parent = blocksByNumber.get(latestBlockNumber);
		const nextNumber = latestBlockNumber + 1;
		const block: EvmBlockRecord = {
			number: nextNumber,
			hash: hashHex(`evm-block-${chainId}-${nextNumber}-${txCounter}`),
			parentHash: parent?.hash ?? ZERO_WORD,
			timestampSeconds: Math.floor(now().getTime() / 1000),
		};
		latestBlockNumber = nextNumber;
		if (finalize) {
			finalizedBlockNumber = nextNumber;
		}
		blocksByNumber.set(nextNumber, block);
		blocksByHash.set(block.hash, block);
		return block;
	};

	seedGenesis();

	const formatBlock = (block: EvmBlockRecord | undefined): object | null => {
		if (block === undefined) return null;
		return {
			number: toQuantityHex(block.number),
			hash: block.hash,
			parentHash: block.parentHash,
			timestamp: toQuantityHex(block.timestampSeconds),
			transactions: [],
			gasLimit: "0x1c9c380",
			gasUsed: "0x0",
			miner: "0x0000000000000000000000000000000000000000",
			logsBloom: `0x${"0".repeat(512)}`,
		};
	};

	const formatLog = (transfer: EvmSandboxTransfer) => ({
		address: transfer.tokenAddress,
		topics: [
			ERC20_TRANSFER_TOPIC,
			padTopicAddress(transfer.from),
			padTopicAddress(transfer.to),
		],
		data: padUint256Hex(BigInt(transfer.amountBaseUnits)),
		blockNumber: toQuantityHex(transfer.blockNumber),
		blockHash: transfer.blockHash,
		transactionHash: transfer.txHash,
		transactionIndex: "0x0",
		logIndex: toQuantityHex(transfer.logIndex),
		removed: false,
	});

	const recordTransfer = (input: EvmTransferInput): EvmSandboxTransfer => {
		const to = normalizeAddress(input.to);
		const from = normalizeAddress(input.from ?? DEFAULT_EVM_BUYER_ADDRESS);
		const tokenAddress = normalizeAddress(
			input.tokenAddress ?? defaultTokenAddress,
		);
		const amount = parseBaseUnits(input.amountBaseUnits);
		const finalize = input.finalized ?? true;

		knownTokenContracts.add(tokenAddress);
		txCounter += 1;
		const block = mintBlock(finalize);
		const txHash = hashHex(
			`evm-tx-${chainId}-${block.number}-${txCounter}-${to}-${amount.toString()}`,
		);

		const transfer: EvmSandboxTransfer = {
			txHash,
			blockNumber: block.number,
			blockHash: block.hash,
			logIndex: 0,
			tokenAddress,
			from,
			to,
			amountBaseUnits: amount.toString(),
			timestampSeconds: block.timestampSeconds,
		};
		transfers.push(transfer);
		return transfer;
	};

	const advanceBlocks = (count = 1, finalize = true) => {
		const steps = Math.max(1, Math.min(Math.trunc(count), 500));
		for (let index = 0; index < steps; index += 1) {
			mintBlock(finalize);
		}
		return {
			blockNumber: latestBlockNumber,
			finalizedBlockNumber,
		};
	};

	const handleSingleRpc = (payload: Record<string, unknown>): object => {
		const id = payload.id ?? null;
		const method = typeof payload.method === "string" ? payload.method : "";
		const params = Array.isArray(payload.params) ? payload.params : [];

		const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });

		switch (method) {
			case "eth_chainId":
				return reply(toQuantityHex(chainId));
			case "eth_blockNumber":
				return reply(toQuantityHex(latestBlockNumber));
			case "eth_getBlockByNumber": {
				const targetNumber = parseBlockTag(
					params[0],
					latestBlockNumber,
					finalizedBlockNumber,
				);
				return reply(formatBlock(blocksByNumber.get(targetNumber)));
			}
			case "eth_getBlockByHash": {
				const hash = typeof params[0] === "string" ? params[0] : "";
				return reply(formatBlock(blocksByHash.get(hash)));
			}
			case "eth_getLogs": {
				const filter =
					typeof params[0] === "object" && params[0] !== null
						? (params[0] as Record<string, unknown>)
						: {};
				const fromBlock = parseBlockTag(
					filter.fromBlock ?? "earliest",
					latestBlockNumber,
					finalizedBlockNumber,
				);
				const toBlock = parseBlockTag(
					filter.toBlock ?? "latest",
					latestBlockNumber,
					finalizedBlockNumber,
				);
				const addressFilter = Array.isArray(filter.address)
					? new Set(
							filter.address
								.filter((entry): entry is string => typeof entry === "string")
								.map((entry) => entry.toLowerCase()),
						)
					: typeof filter.address === "string"
						? new Set([filter.address.toLowerCase()])
						: null;

				const topicsFilter = Array.isArray(filter.topics) ? filter.topics : [];

				const matchedLogs: ReturnType<typeof formatLog>[] = [];
				for (const transfer of transfers) {
					if (
						transfer.blockNumber < fromBlock ||
						transfer.blockNumber > toBlock
					) {
						continue;
					}
					if (
						addressFilter !== null &&
						!addressFilter.has(transfer.tokenAddress)
					) {
						continue;
					}
					const logTopics = [
						ERC20_TRANSFER_TOPIC,
						padTopicAddress(transfer.from),
						padTopicAddress(transfer.to),
					];
					let topicsMatch = true;
					for (let idx = 0; idx < topicsFilter.length; idx += 1) {
						const expected = topicsFilter[idx];
						if (expected === null || expected === undefined) continue;
						const actual = logTopics[idx];
						if (Array.isArray(expected)) {
							if (
								!expected.some(
									(candidate) =>
										typeof candidate === "string" &&
										candidate.toLowerCase() === actual,
								)
							) {
								topicsMatch = false;
								break;
							}
						} else if (
							typeof expected === "string" &&
							expected.toLowerCase() !== actual
						) {
							topicsMatch = false;
							break;
						}
					}
					if (topicsMatch) {
						matchedLogs.push(formatLog(transfer));
					}
				}

				return reply(matchedLogs);
			}
			case "eth_getTransactionReceipt": {
				const hash = typeof params[0] === "string" ? params[0].toLowerCase() : "";
				const transfer = transfers.find(
					(entry) => entry.txHash.toLowerCase() === hash,
				);
				if (transfer === undefined) {
					return reply(null);
				}
				return reply({
					transactionHash: transfer.txHash,
					transactionIndex: "0x0",
					blockHash: transfer.blockHash,
					blockNumber: toQuantityHex(transfer.blockNumber),
					from: transfer.from,
					to: transfer.tokenAddress,
					cumulativeGasUsed: "0x5208",
					gasUsed: "0x5208",
					effectiveGasPrice: "0x3b9aca00",
					status: "0x1",
					logs: [formatLog(transfer)],
					logsBloom: `0x${"0".repeat(512)}`,
				});
			}
			case "eth_getCode": {
				const address =
					typeof params[0] === "string" ? params[0].toLowerCase() : "";
				return reply(
					knownTokenContracts.has(address) ? "0x6080604052" : "0x",
				);
			}
			case "eth_getStorageAt":
				return reply(ZERO_WORD);
			case "eth_call": {
				const callObject =
					typeof params[0] === "object" && params[0] !== null
						? (params[0] as Record<string, unknown>)
						: {};
				const data =
					typeof callObject.data === "string"
						? callObject.data.toLowerCase()
						: "";
				if (data.startsWith(SELECTOR_DECIMALS)) {
					return reply(padUint256Hex(6n));
				}
				if (data.startsWith(SELECTOR_NAME)) {
					return reply(encodeAbiString("USD Coin"));
				}
				if (data.startsWith(SELECTOR_VERSION)) {
					return reply(encodeAbiString("2"));
				}
				if (
					data.startsWith(SELECTOR_PAUSED) ||
					data.startsWith(SELECTOR_USDC_BLACKLISTED) ||
					data.startsWith(SELECTOR_USDT_BLACKLISTED) ||
					data.startsWith(SELECTOR_USDT_BASIS_POINTS_RATE)
				) {
					return reply(ZERO_WORD);
				}
				return reply(ZERO_WORD);
			}
			default:
				return {
					jsonrpc: "2.0",
					id,
					error: {
						code: -32601,
						message: `Method '${method}' is not implemented in @senly/sandbox EVM rail.`,
					},
				};
		}
	};

	const handleRpc = (requestBody: unknown): object => {
		if (Array.isArray(requestBody)) {
			return requestBody.map((entry) =>
				typeof entry === "object" && entry !== null
					? handleSingleRpc(entry as Record<string, unknown>)
					: {
							jsonrpc: "2.0",
							id: null,
							error: { code: -32600, message: "Invalid Request" },
						},
			);
		}
		if (typeof requestBody === "object" && requestBody !== null) {
			return handleSingleRpc(requestBody as Record<string, unknown>);
		}
		return {
			jsonrpc: "2.0",
			id: null,
			error: { code: -32600, message: "Invalid Request" },
		};
	};

	return {
		chainId,
		defaultTokenAddress,
		recordTransfer,
		advanceBlocks,
		getState: () => ({
			chainId,
			blockNumber: latestBlockNumber,
			finalizedBlockNumber,
			defaultTokenAddress,
			transfers: [...transfers],
		}),
		handleRpc,
		reset: seedGenesis,
	};
};
