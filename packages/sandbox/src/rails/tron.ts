import { createHash } from "node:crypto";

import * as z from "zod";

export const DEFAULT_TRON_NILE_USDT_CONTRACT =
	"TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
export const DEFAULT_TRON_BUYER_ADDRESS = "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL";
const TRON_TRANSFER_TOPIC =
	"ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export interface TronSandboxTransfer {
	readonly txId: string;
	readonly blockNumber: number;
	readonly blockTimestampMs: number;
	readonly contract: string;
	readonly from: string;
	readonly to: string;
	readonly amountBaseUnits: string;
	readonly finalized: boolean;
}

export interface TronTransferInput {
	readonly to: string;
	readonly amountBaseUnits: string | number | bigint;
	readonly from?: string;
	readonly contract?: string;
	readonly finalized?: boolean;
}

export type TronJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly TronJsonValue[]
	| { readonly [key: string]: TronJsonValue };

export type TronResponseBody = { readonly [key: string]: TronJsonValue };

export interface TronSandboxResponse {
	readonly status: number;
	readonly body: TronResponseBody;
}

interface MutableTronSandboxTransfer {
	readonly txId: string;
	readonly blockNumber: number;
	readonly blockTimestampMs: number;
	readonly contract: string;
	readonly from: string;
	readonly to: string;
	readonly amountBaseUnits: string;
	finalized: boolean;
}

const tronRequestPayloadSchema = z.object({
	id_or_num: z.string().optional().catch(undefined),
	value: z.string().optional().catch(undefined),
	address: z.string().optional().catch(undefined),
});

export interface TronSandboxRail {
	readonly defaultContract: string;
	readonly recordTransfer: (input: TronTransferInput) => TronSandboxTransfer;
	readonly advanceBlocks: (
		count?: number,
		finalize?: boolean,
	) => {
		readonly blockNumber: number;
		readonly solidBlockNumber: number;
	};
	readonly getState: () => {
		readonly blockNumber: number;
		readonly solidBlockNumber: number;
		readonly defaultContract: string;
		readonly transfers: readonly TronSandboxTransfer[];
	};
	// STRUCTURAL: HTTP TronGrid boundary entrypoint; decoded with Zod inside handleRequest.
	readonly handleRequest: (
		method: string,
		subPath: string,
		body: unknown,
	) => TronSandboxResponse;
	readonly reset: () => void;
}

const hashNoPrefix = (seed: string): string =>
	createHash("sha256").update(seed).digest("hex");

const addressToTopicHex = (address: string): string =>
	hashNoPrefix(`tron-addr-${address}`).slice(0, 40).padStart(64, "0");

export const createTronSandboxRail = (options?: {
	readonly now?: () => Date;
	readonly defaultContract?: string;
}): TronSandboxRail => {
	const now = options?.now ?? (() => new Date());
	const defaultContract =
		options?.defaultContract ?? DEFAULT_TRON_NILE_USDT_CONTRACT;

	const transfers: MutableTronSandboxTransfer[] = [];
	const blockTimestamps = new Map<number, number>();
	let latestBlockNumber = 1;
	let solidBlockNumber = 1;
	let txCounter = 0;

	const seedGenesis = (): void => {
		transfers.length = 0;
		blockTimestamps.clear();
		latestBlockNumber = 1;
		solidBlockNumber = 1;
		txCounter = 0;
		blockTimestamps.set(1, now().getTime());
	};

	seedGenesis();

	const recordTransfer = (input: TronTransferInput): TronSandboxTransfer => {
		const to = input.to.trim();
		if (!to.startsWith("T") || to.length !== 34) {
			throw new Error(`Invalid TRON base58 address '${input.to}'.`);
		}
		const amount = BigInt(String(input.amountBaseUnits).trim());
		if (amount <= 0n) {
			throw new Error("amountBaseUnits must be a positive integer.");
		}

		const from = input.from?.trim() || DEFAULT_TRON_BUYER_ADDRESS;
		const contract = input.contract?.trim() || defaultContract;
		const finalized = input.finalized ?? true;

		txCounter += 1;
		latestBlockNumber += 1;
		if (finalized) {
			solidBlockNumber = latestBlockNumber;
		}
		const blockTimestampMs = now().getTime();
		blockTimestamps.set(latestBlockNumber, blockTimestampMs);

		const txId = hashNoPrefix(
			`tron-tx-${latestBlockNumber}-${txCounter}-${to}-${amount.toString()}`,
		);

		const transfer: MutableTronSandboxTransfer = {
			txId,
			blockNumber: latestBlockNumber,
			blockTimestampMs,
			contract,
			from,
			to,
			amountBaseUnits: amount.toString(),
			finalized,
		};
		transfers.push(transfer);
		return transfer;
	};

	const advanceBlocks = (count = 1, finalize = true) => {
		const steps = Math.max(1, Math.min(Math.trunc(count), 500));
		const ts = now().getTime();
		for (let index = 0; index < steps; index += 1) {
			latestBlockNumber += 1;
			blockTimestamps.set(latestBlockNumber, ts);
		}
		if (finalize) {
			solidBlockNumber = latestBlockNumber;
			for (const transfer of transfers) {
				if (transfer.blockNumber <= solidBlockNumber) {
					transfer.finalized = true;
				}
			}
		}
		return { blockNumber: latestBlockNumber, solidBlockNumber };
	};

	const formatBlock = (number: number) => ({
		blockID: hashNoPrefix(`tron-block-${number}`),
		block_header: {
			raw_data: {
				number,
				timestamp: blockTimestamps.get(number) ?? now().getTime(),
			},
		},
	});

	const handleRequest = (
		method: string,
		subPath: string,
		body: unknown,
	): TronSandboxResponse => {
		const upperMethod = method.toUpperCase();
		const parsedBody = tronRequestPayloadSchema.safeParse(body);
		const payload = parsedBody.success ? parsedBody.data : {};

		// GET /v1/accounts/:address/transactions/trc20
		const trc20Match = /^\/v1\/accounts\/([^/]+)\/transactions\/trc20$/.exec(
			subPath,
		);
		if (upperMethod === "GET" && trc20Match !== null) {
			const recipient = trc20Match[1] ?? "";
			const data = transfers
				.filter((entry) => entry.to === recipient)
				.slice()
				.reverse()
				.map((entry) => ({
					transaction_id: entry.txId,
					block_timestamp: entry.blockTimestampMs,
					type: "Transfer",
					from: entry.from,
					to: entry.to,
					value: entry.amountBaseUnits,
					token_info: {
						address: entry.contract,
						symbol: "USDT",
						decimals: 6,
					},
				}));
			return { status: 200, body: { success: true, data } };
		}

		if (
			upperMethod === "POST" &&
			(subPath === "/wallet/getblock" ||
				subPath === "/walletsolidity/getblock" ||
				subPath === "/wallet/getnowblock")
		) {
			const isSolid = subPath.startsWith("/walletsolidity/");
			const defaultNumber = isSolid ? solidBlockNumber : latestBlockNumber;
			const requestedNumber =
				payload.id_or_num !== undefined && payload.id_or_num.trim() !== ""
					? Number(payload.id_or_num)
					: defaultNumber;
			return { status: 200, body: formatBlock(requestedNumber) };
		}

		if (
			upperMethod === "POST" &&
			(subPath === "/wallet/gettransactioninfobyid" ||
				subPath === "/walletsolidity/gettransactioninfobyid")
		) {
			const isSolid = subPath.startsWith("/walletsolidity/");
			const txId = payload.value ?? "";
			const found = transfers.find(
				(entry) => entry.txId === txId && (!isSolid || entry.finalized),
			);
			if (found === undefined) {
				return { status: 200, body: {} };
			}
			return {
				status: 200,
				body: {
					id: found.txId,
					blockNumber: found.blockNumber,
					blockTimeStamp: found.blockTimestampMs,
					result: "SUCCESS",
					receipt: { result: "SUCCESS" },
					log: [
						{
							address: hashNoPrefix(`tron-contract-${found.contract}`).slice(
								0,
								40,
							),
							topics: [
								TRON_TRANSFER_TOPIC,
								addressToTopicHex(found.from),
								addressToTopicHex(found.to),
							],
							data: BigInt(found.amountBaseUnits)
								.toString(16)
								.padStart(64, "0"),
						},
					],
				},
			};
		}

		if (
			upperMethod === "POST" &&
			subPath === "/walletsolidity/triggerconstantcontract"
		) {
			return {
				status: 200,
				body: {
					result: { result: true },
					constant_result: [BigInt(6).toString(16).padStart(64, "0")],
				},
			};
		}

		if (upperMethod === "POST" && subPath === "/walletsolidity/getaccount") {
			return {
				status: 200,
				body: {
					address: payload.address ?? "",
					balance: 100_000_000,
				},
			};
		}

		return {
			status: 404,
			body: { Error: `Unsupported TRON sandbox endpoint '${subPath}'.` },
		};
	};

	return {
		defaultContract,
		recordTransfer,
		advanceBlocks,
		getState: () => ({
			blockNumber: latestBlockNumber,
			solidBlockNumber,
			defaultContract,
			transfers: [...transfers],
		}),
		handleRequest,
		reset: seedGenesis,
	};
};
