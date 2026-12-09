import { createHash } from "node:crypto";

import * as z from "zod";

export const DEFAULT_SOLANA_USDC_MINT =
	"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const DEFAULT_SOLANA_BUYER_ADDRESS =
	"9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const BASE58_ALPHABET =
	"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const encodeBase58 = (bytes: Uint8Array): string => {
	let value = 0n;
	for (const byte of bytes) {
		value = value * 256n + BigInt(byte);
	}
	let encoded = "";
	while (value > 0n) {
		const remainder = Number(value % 58n);
		encoded = `${BASE58_ALPHABET[remainder] ?? "1"}${encoded}`;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte === 0) {
			encoded = `1${encoded}`;
		} else {
			break;
		}
	}
	return encoded || "1";
};

const deterministicBase58 = (seed: string, byteLength: 32 | 64): string => {
	const digest =
		byteLength === 64
			? createHash("sha512").update(seed).digest()
			: createHash("sha256").update(seed).digest();
	return encodeBase58(new Uint8Array(digest));
};

export interface SolanaSandboxTransfer {
	readonly signature: string;
	readonly slot: number;
	readonly blockTime: number;
	readonly mint: string;
	readonly from: string;
	readonly to: string;
	readonly reference?: string;
	readonly amountBaseUnits: string;
	readonly finalized: boolean;
}

export interface SolanaTransferInput {
	readonly to: string;
	readonly amountBaseUnits: string | number | bigint;
	readonly from?: string;
	readonly mint?: string;
	readonly reference?: string;
	readonly finalized?: boolean;
}

export type SolanaRpcId = string | number | null;

export type SolanaJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly SolanaJsonValue[]
	| { readonly [key: string]: SolanaJsonValue };

export type SolanaRpcMessage =
	| {
			readonly jsonrpc: "2.0";
			readonly id: SolanaRpcId;
			readonly result: SolanaJsonValue;
	  }
	| {
			readonly jsonrpc: "2.0";
			readonly id: SolanaRpcId;
			readonly error: {
				readonly code: number;
				readonly message: string;
			};
	  };

export type SolanaRpcResponse = SolanaRpcMessage | readonly SolanaRpcMessage[];

interface MutableSolanaSandboxTransfer {
	readonly signature: string;
	readonly slot: number;
	readonly blockTime: number;
	readonly mint: string;
	readonly from: string;
	readonly to: string;
	reference?: string;
	readonly amountBaseUnits: string;
	finalized: boolean;
}

const jsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]);
const stringSchema = z.string();
const rpcObjectSchema = z.object({
	id: jsonRpcIdSchema.catch(null).default(null),
	method: z.string().catch("").default(""),
	params: z.array(z.unknown()).catch([]).default([]),
});
const rpcBatchSchema = z.array(z.unknown());
const slotConfigSchema = z.object({
	commitment: z.string().optional(),
});

type ParsedSolanaRpcPayload = z.output<typeof rpcObjectSchema>;

const INVALID_RPC_REQUEST: SolanaRpcMessage = {
	jsonrpc: "2.0",
	id: null,
	error: { code: -32600, message: "Invalid Request" },
};

export interface SolanaSandboxRail {
	readonly genesisHash: string;
	readonly defaultMint: string;
	readonly recordTransfer: (
		input: SolanaTransferInput,
	) => SolanaSandboxTransfer;
	readonly advanceSlots: (
		count?: number,
		finalize?: boolean,
	) => {
		readonly slot: number;
		readonly finalizedSlot: number;
	};
	readonly getState: () => {
		readonly genesisHash: string;
		readonly slot: number;
		readonly finalizedSlot: number;
		readonly defaultMint: string;
		readonly transfers: readonly SolanaSandboxTransfer[];
	};
	// STRUCTURAL: HTTP JSON-RPC boundary entrypoint; decoded with Zod inside handleRpc.
	readonly handleRpc: (requestBody: unknown) => SolanaRpcResponse;
	readonly reset: () => void;
}

export const createSolanaSandboxRail = (options?: {
	readonly now?: () => Date;
	readonly defaultMint?: string;
}): SolanaSandboxRail => {
	const now = options?.now ?? (() => new Date());
	const defaultMint = options?.defaultMint ?? DEFAULT_SOLANA_USDC_MINT;
	const genesisHash = deterministicBase58("senly-sandbox-solana-genesis", 32);

	const transfers: MutableSolanaSandboxTransfer[] = [];
	const slotTimestamps = new Map<number, number>();
	let latestSlot = 0;
	let finalizedSlot = 0;
	let txCounter = 0;

	const seedGenesis = (): void => {
		transfers.length = 0;
		slotTimestamps.clear();
		latestSlot = 1;
		finalizedSlot = 1;
		txCounter = 0;
		slotTimestamps.set(1, Math.floor(now().getTime() / 1000));
	};

	seedGenesis();

	const recordTransfer = (
		input: SolanaTransferInput,
	): SolanaSandboxTransfer => {
		const to = input.to.trim();
		if (to.length < 32 || to.length > 44) {
			throw new Error(`Invalid Solana address '${input.to}'.`);
		}
		const amount = BigInt(String(input.amountBaseUnits).trim());
		if (amount <= 0n) {
			throw new Error("amountBaseUnits must be a positive integer.");
		}

		const from = input.from?.trim() || DEFAULT_SOLANA_BUYER_ADDRESS;
		const mint = input.mint?.trim() || defaultMint;
		const finalized = input.finalized ?? true;

		txCounter += 1;
		latestSlot += 1;
		if (finalized) {
			finalizedSlot = latestSlot;
		}
		const blockTime = Math.floor(now().getTime() / 1000);
		slotTimestamps.set(latestSlot, blockTime);

		const signature = deterministicBase58(
			`solana-tx-${latestSlot}-${txCounter}-${to}-${amount.toString()}`,
			64,
		);

		const transfer: MutableSolanaSandboxTransfer = {
			signature,
			slot: latestSlot,
			blockTime,
			mint,
			from,
			to,
			amountBaseUnits: amount.toString(),
			finalized,
		};
		const trimmedReference = input.reference?.trim();
		if (trimmedReference !== undefined && trimmedReference !== "") {
			transfer.reference = trimmedReference;
		}
		transfers.push(transfer);
		return transfer;
	};

	const advanceSlots = (count = 1, finalize = true) => {
		const steps = Math.max(1, Math.min(Math.trunc(count), 500));
		const timestamp = Math.floor(now().getTime() / 1000);
		for (let index = 0; index < steps; index += 1) {
			latestSlot += 1;
			slotTimestamps.set(latestSlot, timestamp);
		}
		if (finalize) {
			finalizedSlot = latestSlot;
			for (const transfer of transfers) {
				if (transfer.slot <= finalizedSlot) {
					transfer.finalized = true;
				}
			}
		}
		return { slot: latestSlot, finalizedSlot };
	};

	const handleSingleRpc = (
		payload: ParsedSolanaRpcPayload,
	): SolanaRpcMessage => {
		const { id, method, params } = payload;
		const reply = (result: SolanaJsonValue): SolanaRpcMessage => ({
			jsonrpc: "2.0",
			id,
			result,
		});

		switch (method) {
			case "getGenesisHash":
				return reply(genesisHash);
			case "getSlot": {
				const parsedConfig = slotConfigSchema.safeParse(params[0]);
				const commitment = parsedConfig.success
					? parsedConfig.data.commitment
					: undefined;
				return reply(commitment === "finalized" ? finalizedSlot : latestSlot);
			}
			case "getBlockHeight":
				return reply(latestSlot);
			case "getFirstAvailableBlock":
				return reply(0);
			case "getBlockTime": {
				const slot = Number(params[0] ?? latestSlot);
				return reply(
					slotTimestamps.get(slot) ?? Math.floor(now().getTime() / 1000),
				);
			}
			case "getBlock": {
				const slot = Number(params[0] ?? latestSlot);
				return reply({
					blockhash: deterministicBase58(`solana-block-${slot}`, 32),
					blockTime:
						slotTimestamps.get(slot) ?? Math.floor(now().getTime() / 1000),
				});
			}
			case "getAccountInfo": {
				const parsedAddress = stringSchema.safeParse(params[0]);
				const address = parsedAddress.success ? parsedAddress.data : "";
				const mintBytes = new Uint8Array(82);
				mintBytes[44] = 6; // SPL Mint decimals = 6
				mintBytes[45] = 1; // isInitialized = true
				return reply({
					context: { slot: latestSlot },
					value: {
						lamports: 1_000_000,
						owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
						executable: false,
						rentEpoch: 0,
						data: [Buffer.from(mintBytes).toString("base64"), "base64"],
						address,
					},
				});
			}
			case "getSignaturesForAddress": {
				const parsedAddress = stringSchema.safeParse(params[0]);
				const address = parsedAddress.success ? parsedAddress.data : "";
				const matched = transfers
					.filter(
						(transfer) =>
							transfer.to === address ||
							transfer.reference === address ||
							transfer.from === address,
					)
					.slice()
					.reverse()
					.map((transfer) => ({
						signature: transfer.signature,
						slot: transfer.slot,
						err: null,
						blockTime: transfer.blockTime,
						confirmationStatus: transfer.finalized ? "finalized" : "confirmed",
					}));
				return reply(matched);
			}
			case "getSignatureStatuses": {
				const signatures = Array.isArray(params[0]) ? params[0] : [];
				const statuses = signatures.map((sig) => {
					const found = transfers.find((entry) => entry.signature === sig);
					if (found === undefined) return null;
					return {
						slot: found.slot,
						confirmations: found.finalized ? null : 1,
						err: null,
						confirmationStatus: found.finalized ? "finalized" : "confirmed",
					};
				});
				return reply({ context: { slot: latestSlot }, value: statuses });
			}
			case "getTransaction": {
				const parsedSignature = stringSchema.safeParse(params[0]);
				const signature = parsedSignature.success ? parsedSignature.data : "";
				const found = transfers.find((entry) => entry.signature === signature);
				if (found === undefined) {
					return reply(null);
				}
				const accountKeys = [
					found.from,
					found.to,
					...(found.reference !== undefined ? [found.reference] : []),
					found.mint,
				];
				return reply({
					slot: found.slot,
					blockTime: found.blockTime,
					meta: {
						err: null,
						preTokenBalances: [
							{
								accountIndex: 0,
								mint: found.mint,
								owner: found.from,
								uiTokenAmount: { amount: found.amountBaseUnits },
							},
							{
								accountIndex: 1,
								mint: found.mint,
								owner: found.to,
								uiTokenAmount: { amount: "0" },
							},
						],
						postTokenBalances: [
							{
								accountIndex: 0,
								mint: found.mint,
								owner: found.from,
								uiTokenAmount: { amount: "0" },
							},
							{
								accountIndex: 1,
								mint: found.mint,
								owner: found.to,
								uiTokenAmount: { amount: found.amountBaseUnits },
							},
						],
					},
					transaction: {
						message: {
							accountKeys,
						},
					},
				});
			}
			default:
				return {
					jsonrpc: "2.0",
					id,
					error: {
						code: -32601,
						message: `Method '${method}' is not implemented in @senly/sandbox Solana rail.`,
					},
				};
		}
	};

	const handleRpc = (requestBody: unknown): SolanaRpcResponse => {
		const batch = rpcBatchSchema.safeParse(requestBody);
		if (batch.success) {
			return batch.data.map((entry) => {
				const parsed = rpcObjectSchema.safeParse(entry);
				return parsed.success
					? handleSingleRpc(parsed.data)
					: INVALID_RPC_REQUEST;
			});
		}
		const parsed = rpcObjectSchema.safeParse(requestBody);
		if (parsed.success) {
			return handleSingleRpc(parsed.data);
		}
		return INVALID_RPC_REQUEST;
	};

	return {
		genesisHash,
		defaultMint,
		recordTransfer,
		advanceSlots,
		getState: () => ({
			genesisHash,
			slot: latestSlot,
			finalizedSlot,
			defaultMint,
			transfers: [...transfers],
		}),
		handleRpc,
		reset: seedGenesis,
	};
};
