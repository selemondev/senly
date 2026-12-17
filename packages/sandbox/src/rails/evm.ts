import { createHash } from "node:crypto";

import * as z from "zod";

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

export type JsonRpcId = string | number | null;

export interface EvmRpcBlock {
	readonly number: string;
	readonly hash: string;
	readonly parentHash: string;
	readonly timestamp: string;
	readonly transactions: readonly string[];
	readonly gasLimit: string;
	readonly gasUsed: string;
	readonly miner: string;
	readonly logsBloom: string;
}

export interface EvmRpcLog {
	readonly address: string;
	readonly topics: readonly string[];
	readonly data: string;
	readonly blockNumber: string;
	readonly blockHash: string;
	readonly transactionHash: string;
	readonly transactionIndex: string;
	readonly logIndex: string;
	readonly removed: boolean;
}

export interface EvmRpcTransactionReceipt {
	readonly transactionHash: string;
	readonly transactionIndex: string;
	readonly blockHash: string;
	readonly blockNumber: string;
	readonly from: string;
	readonly to: string;
	readonly cumulativeGasUsed: string;
	readonly gasUsed: string;
	readonly effectiveGasPrice: string;
	readonly status: string;
	readonly logs: readonly EvmRpcLog[];
	readonly logsBloom: string;
}

export type EvmRpcResult =
	| string
	| null
	| EvmRpcBlock
	| readonly EvmRpcLog[]
	| EvmRpcTransactionReceipt;

export type EvmRpcSingleResponse =
	| {
			readonly jsonrpc: "2.0";
			readonly id: JsonRpcId;
			readonly result: EvmRpcResult;
	  }
	| {
			readonly jsonrpc: "2.0";
			readonly id: JsonRpcId;
			readonly error: {
				readonly code: number;
				readonly message: string;
			};
	  };

export type EvmRpcResponse =
	| EvmRpcSingleResponse
	| readonly EvmRpcSingleResponse[];

export interface EvmSandboxRail {
	readonly chainId: number;
	readonly defaultTokenAddress: string;
	readonly recordTransfer: (input: EvmTransferInput) => EvmSandboxTransfer;
	readonly advanceBlocks: (
		count?: number,
		finalize?: boolean,
	) => {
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
	// STRUCTURAL: JSON-RPC HTTP body is decoded by Zod inside handleRpc.
	readonly handleRpc: (requestBody: unknown) => EvmRpcResponse;
	readonly reset: () => void;
}

type EvmBlockTag = string | number | null | undefined;

type JsonRpcParam =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly JsonRpcParam[]
	| { readonly [key: string]: JsonRpcParam };

const stringSchema = z.string();
const numberSchema = z.number();
const bigintSchema = z.bigint();

const jsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]).catch(null);

const blockTagSchema = z
	.union([z.string(), z.number()])
	.nullish()
	.catch(undefined);

const receiptHashSchema = z
	.union([z.string(), z.number()])
	.transform(String)
	.catch("");

const jsonRpcParamSchema: z.ZodType<JsonRpcParam> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.undefined(),
		z.array(jsonRpcParamSchema),
		z.record(z.string(), jsonRpcParamSchema),
	]),
);

const jsonRpcRequestSchema = z.object({
	id: jsonRpcIdSchema,
	method: z.string().catch(""),
	params: z.array(jsonRpcParamSchema).catch([]),
});

type JsonRpcRequest = z.output<typeof jsonRpcRequestSchema>;

type ParsedBatchEntry =
	| { readonly valid: true; readonly request: JsonRpcRequest }
	| { readonly valid: false };

const jsonRpcBatchEntrySchema: z.ZodType<ParsedBatchEntry> =
	jsonRpcRequestSchema
		.transform((request): ParsedBatchEntry => ({ valid: true, request }))
		.catch({ valid: false });

const jsonRpcBatchSchema = z.array(jsonRpcBatchEntrySchema);

const topicFilterEntrySchema = z
	.union([
		z.string(),
		z.null(),
		z.array(z.string().optional().catch(undefined)),
	])
	.nullish()
	.catch(undefined);

const ethGetLogsFilterSchema = z.object({
	fromBlock: blockTagSchema,
	toBlock: blockTagSchema,
	address: z
		.union([z.string(), z.array(z.string().optional().catch(undefined))])
		.optional()
		.catch(undefined),
	topics: z.array(topicFilterEntrySchema).optional().catch(undefined),
});

const ethCallObjectSchema = z.object({
	data: z.string().optional().catch(undefined),
});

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
	const offset =
		"0000000000000000000000000000000000000000000000000000000000000020";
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
		throw new Error(
			`Invalid EVM address '${address}'. Expected 0x + 40 hex characters.`,
		);
	}
	return trimmed.toLowerCase();
};

const parseBaseUnits = (raw: string | number | bigint): bigint => {
	const asBigInt = bigintSchema.safeParse(raw);
	let parsed: bigint;
	if (asBigInt.success) {
		parsed = asBigInt.data;
	} else {
		const asNumber = numberSchema.safeParse(raw);
		parsed = asNumber.success
			? BigInt(Math.trunc(asNumber.data))
			: BigInt(String(raw).trim());
	}
	if (parsed <= 0n) {
		throw new Error("amountBaseUnits must be a positive integer.");
	}
	return parsed;
};

const parseBlockTag = (
	tag: EvmBlockTag,
	latestBlockNumber: number,
	finalizedBlockNumber: number,
): number => {
	if (
		tag === "latest" ||
		tag === "pending" ||
		tag === undefined ||
		tag === null
	) {
		return latestBlockNumber;
	}
	if (tag === "finalized" || tag === "safe") {
		return finalizedBlockNumber;
	}
	if (tag === "earliest") {
		return 0;
	}
	const asString = stringSchema.safeParse(tag);
	if (asString.success && asString.data.startsWith("0x")) {
		return Number.parseInt(asString.data, 16);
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

	const formatBlock = (
		block: EvmBlockRecord | undefined,
	): EvmRpcBlock | null => {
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

	const formatLog = (transfer: EvmSandboxTransfer): EvmRpcLog => ({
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

	const handleSingleRpc = (payload: JsonRpcRequest): EvmRpcSingleResponse => {
		const { id, method, params } = payload;

		const reply = (result: EvmRpcResult): EvmRpcSingleResponse => ({
			jsonrpc: "2.0",
			id,
			result,
		});

		switch (method) {
			case "eth_chainId":
				return reply(toQuantityHex(chainId));
			case "eth_blockNumber":
				return reply(toQuantityHex(latestBlockNumber));
			case "eth_getBlockByNumber": {
				const parsedTag = blockTagSchema.safeParse(params[0]);
				const targetNumber = parseBlockTag(
					parsedTag.success ? parsedTag.data : undefined,
					latestBlockNumber,
					finalizedBlockNumber,
				);
				return reply(formatBlock(blocksByNumber.get(targetNumber)));
			}
			case "eth_getBlockByHash": {
				const parsedHash = stringSchema.safeParse(params[0]);
				const hash = parsedHash.success ? parsedHash.data : "";
				return reply(formatBlock(blocksByHash.get(hash)));
			}
			case "eth_getLogs": {
				const parsedFilter = ethGetLogsFilterSchema.safeParse(params[0]);
				const filter = parsedFilter.success ? parsedFilter.data : {};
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
								.filter((entry): entry is string => entry !== undefined)
								.map((entry) => entry.toLowerCase()),
						)
					: filter.address !== undefined
						? new Set([filter.address.toLowerCase()])
						: null;

				const topicsFilter = filter.topics ?? [];

				const matchedLogs: EvmRpcLog[] = [];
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
										candidate !== undefined &&
										candidate.toLowerCase() === actual,
								)
							) {
								topicsMatch = false;
								break;
							}
						} else if (expected.toLowerCase() !== actual) {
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
				const hash = receiptHashSchema.parse(params[0]).toLowerCase();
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
				const parsedAddress = stringSchema.safeParse(params[0]);
				const address = parsedAddress.success
					? parsedAddress.data.toLowerCase()
					: "";
				return reply(knownTokenContracts.has(address) ? "0x6080604052" : "0x");
			}
			case "eth_getStorageAt":
				return reply(ZERO_WORD);
			case "eth_call": {
				const parsedCall = ethCallObjectSchema.safeParse(params[0]);
				const data =
					parsedCall.success && parsedCall.data.data !== undefined
						? parsedCall.data.data.toLowerCase()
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

	const handleRpc = (requestBody: unknown): EvmRpcResponse => {
		const batch = jsonRpcBatchSchema.safeParse(requestBody);
		if (batch.success) {
			return batch.data.map((entry) =>
				entry.valid
					? handleSingleRpc(entry.request)
					: {
							jsonrpc: "2.0",
							id: null,
							error: { code: -32600, message: "Invalid Request" },
						},
			);
		}
		const single = jsonRpcRequestSchema.safeParse(requestBody);
		if (single.success) {
			return handleSingleRpc(single.data);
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
