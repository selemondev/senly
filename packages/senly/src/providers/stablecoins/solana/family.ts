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
	canonicalSolanaAddress,
	canonicalSolanaTransaction,
	isSolanaSignature,
	solanaDestinationProblem,
	solanaReference,
	solanaSimulatedAccount,
} from "./address";

interface AssociatedTokenSeeds {
	readonly owner: never;
	readonly tokenProgram: never;
	readonly mint: never;
}

export interface SolanaTokenModule {
	readonly TOKEN_PROGRAM_ADDRESS: string;
	findAssociatedTokenPda(
		seeds: AssociatedTokenSeeds,
	): Promise<readonly [string, number]>;
}

export interface SolanaLibs {
	readonly token: SolanaTokenModule;
}

export interface SolanaFamilyAssetConfig {
	readonly id: string;
	readonly mint: string;
	readonly decimals: number;
}

export interface SolanaFamilyNetworkConfig {
	readonly id: string;
	readonly genesisHash: string | null;
	readonly rpcUrls: readonly string[];
	readonly assets: readonly SolanaFamilyAssetConfig[];
	readonly receivingAccount?: string;
	readonly stallAfterSeconds?: number;
	readonly local?: boolean;
}

export interface SolanaFamilyInput {
	readonly libs: SolanaLibs;
	readonly networks: readonly SolanaFamilyNetworkConfig[];
	readonly label?: string;
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxScanTransactions?: number;
	readonly signaturePageLimit?: number;
	readonly now?: () => Date;
}

type RpcParam =
	| string
	| number
	| boolean
	| null
	| readonly RpcParam[]
	| { readonly [key: string]: RpcParam };

type Commitment = "confirmed" | "finalized";

const DEFAULT_SIGNATURE_PAGE_LIMIT = 1_000;
const DEFAULT_MAX_SCAN_TRANSACTIONS = 200;
const SYSTEM_PROGRAM_ADDRESS = "11111111111111111111111111111111";

const rpcEnvelopeSchema = z.looseObject({
	result: z.unknown().optional(),
	error: z
		.looseObject({ code: z.number(), message: z.string().optional() })
		.optional(),
});
const slotSchema = z.number().int().nonnegative();
const stringSchema = z.string();
const blockSchema = z
	.looseObject({
		blockhash: z.string(),
		blockTime: z.number().nullable(),
	})
	.nullable();
const blockTimeSchema = z.number().nullable();
const signaturesSchema = z.array(
	z.looseObject({
		signature: z.string(),
		slot: slotSchema,
		err: z.unknown().optional(),
	}),
);
type SignaturePage = z.infer<typeof signaturesSchema>;
const tokenBalanceSchema = z.looseObject({
	accountIndex: z.number().int().nonnegative(),
	mint: z.string(),
	owner: z.string().optional(),
	uiTokenAmount: z.looseObject({ amount: z.string().regex(/^\d+$/) }),
});
const transactionSchema = z
	.looseObject({
		slot: slotSchema,
		meta: z
			.looseObject({
				err: z.unknown().optional(),
				preTokenBalances: z.array(tokenBalanceSchema).nullable().optional(),
				postTokenBalances: z.array(tokenBalanceSchema).nullable().optional(),
			})
			.nullable(),
		transaction: z.looseObject({
			message: z.looseObject({
				accountKeys: z.array(
					z.looseObject({
						pubkey: z.string(),
						signer: z.boolean(),
						writable: z.boolean(),
					}),
				),
				instructions: z.array(z.looseObject({ programId: z.string() })),
			}),
		}),
	})
	.nullable();
type ParsedTransaction = NonNullable<z.infer<typeof transactionSchema>>;
const signatureStatusesSchema = z.looseObject({
	value: z.array(
		z
			.looseObject({
				slot: slotSchema,
				err: z.unknown().optional(),
				confirmationStatus: z
					.enum(["processed", "confirmed", "finalized"])
					.nullable()
					.optional(),
			})
			.nullable(),
	),
});
const accountInfoSchema = z.looseObject({
	value: z
		.looseObject({
			owner: z.string(),
			data: z.unknown(),
		})
		.nullable(),
});
const parsedTokenDataSchema = z.looseObject({
	parsed: z.looseObject({
		type: z.string(),
		info: z.looseObject({
			decimals: z.number().optional(),
			state: z.string().optional(),
		}),
	}),
});

class RpcErrorResponse extends Error {
	readonly code: number;

	constructor(code: number) {
		super(`JSON-RPC error ${code}`);
		this.code = code;
	}
}

interface TransportFailure {
	readonly status?: number;
	readonly code?: number;
	readonly headers?: Headers;
}

const unavailableFor = (
	cause: Error | TransportFailure,
	source: number,
): ProviderUnavailableError => {
	const classified = classifyTransportError(cause, realClock.now().getTime());
	return classified.rateLimited
		? new ProviderUnavailableError({
				source,
				retryAfterMs: classified.retryAfterMs ?? 0,
			})
		: new ProviderUnavailableError({ source });
};

interface BlockMeta {
	readonly slot: bigint;
	readonly hash: string;
	readonly time: Date;
}

const formatTokenAmount = (amount: bigint, decimals: number): string => {
	const scale = 10n ** BigInt(decimals);
	const whole = amount / scale;
	const fraction = (amount % scale)
		.toString()
		.padStart(decimals, "0")
		.replace(/0+$/, "");
	return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
};

const tokenAmountAt = (
	balances: readonly z.infer<typeof tokenBalanceSchema>[] | null | undefined,
	accountIndex: number,
	mint: string,
): bigint => {
	const entry = balances?.find(
		(balance) => balance.accountIndex === accountIndex && balance.mint === mint,
	);
	return entry === undefined ? 0n : BigInt(entry.uiTokenAmount.amount);
};

export const createSolanaFamily = (input: SolanaFamilyInput): ChainFamily => {
	const { token } = input.libs;
	const baseFetch = input.fetchFn ?? globalThis.fetch;
	const clockNow = input.now ?? (() => now());
	const maxScanTransactions =
		input.maxScanTransactions ?? DEFAULT_MAX_SCAN_TRANSACTIONS;
	const associatedAccounts = new Map<string, Promise<string>>();
	const signaturePageLimit =
		input.signaturePageLimit ?? DEFAULT_SIGNATURE_PAGE_LIMIT;
	let requestId = 0;

	const networkEntries = new Map(
		input.networks.map((config) => [
			config.id,
			{
				config,
				assetById: new Map(config.assets.map((asset) => [asset.id, asset])),
				assetByMint: new Map(config.assets.map((asset) => [asset.mint, asset])),
			},
		]),
	);

	const requireEntry = (network: string, source: number) => {
		const entry = networkEntries.get(network);
		const url = entry?.config.rpcUrls[source];
		if (entry === undefined || url === undefined) {
			throw new ProviderUnavailableError({ source });
		}
		return { entry, url };
	};

	const request = async <T>(
		target: { readonly url: string; readonly source: number },
		signal: AbortSignal,
		schema: z.ZodType<T>,
		method: string,
		params: readonly RpcParam[],
	): Promise<T> => {
		const { url, source } = target;
		if (signal.aborted) throw new ProviderUnavailableError({ source });
		requestId += 1;
		let response: Response;
		try {
			response = await baseFetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
				signal,
			});
		} catch (error) {
			if (signal.aborted || !(error instanceof Error)) {
				throw new ProviderUnavailableError({ source });
			}
			throw unavailableFor(error, source);
		}
		if (!response.ok) {
			throw unavailableFor(
				{ status: response.status, headers: response.headers },
				source,
			);
		}
		let body: z.infer<typeof rpcEnvelopeSchema>;
		try {
			body = rpcEnvelopeSchema.parse(await response.json());
		} catch {
			throw new ProviderUnavailableError({ source });
		}
		if (body.error !== undefined) {
			const classified = unavailableFor({ code: body.error.code }, source);
			if (classified.retryAfterMs !== null) throw classified;
			throw new RpcErrorResponse(body.error.code);
		}
		const parsed = schema.safeParse(body.result);
		if (!parsed.success) throw new ProviderUnavailableError({ source });
		return parsed.data;
	};

	const call = async <T>(
		target: { readonly url: string; readonly source: number },
		signal: AbortSignal,
		schema: z.ZodType<T>,
		method: string,
		params: readonly RpcParam[],
	): Promise<T> => {
		try {
			return await request(target, signal, schema, method, params);
		} catch (error) {
			if (error instanceof ProviderUnavailableError) throw error;
			throw new ProviderUnavailableError({ source: target.source });
		}
	};

	const associatedAccount = async (
		owner: string,
		mint: string,
		source: number,
	): Promise<string> => {
		const key = `${owner}:${mint}`;
		let pending = associatedAccounts.get(key);
		if (pending === undefined) {
			pending = token
				.findAssociatedTokenPda(
					// SAFETY: owner and mint are base58 strings, the runtime form of the @solana/kit Address brand; findAssociatedTokenPda rejects any other value and the catch below maps that to ProviderUnavailableError.
					{
						owner,
						mint,
						tokenProgram: token.TOKEN_PROGRAM_ADDRESS,
					} as never,
				)
				.then(([address]) => address);
			associatedAccounts.set(key, pending);
		}
		try {
			return await pending;
		} catch {
			associatedAccounts.delete(key);
			throw new ProviderUnavailableError({ source });
		}
	};

	const blockAt = async (
		target: { readonly url: string; readonly source: number },
		signal: AbortSignal,
		slot: bigint,
		commitment: Commitment,
	): Promise<BlockMeta> => {
		const block = await call(target, signal, blockSchema, "getBlock", [
			Number(slot),
			{
				commitment,
				encoding: "json",
				transactionDetails: "none",
				rewards: false,
				maxSupportedTransactionVersion: 0,
			},
		]);
		if (block === null || block.blockTime === null) {
			throw new ProviderUnavailableError({ source: target.source });
		}
		return {
			slot,
			hash: block.blockhash,
			time: new Date(block.blockTime * 1000),
		};
	};

	const transactionAt = (
		target: { readonly url: string; readonly source: number },
		signal: AbortSignal,
		signature: string,
		commitment: Commitment,
	) =>
		call(target, signal, transactionSchema, "getTransaction", [
			signature,
			{
				commitment,
				encoding: "jsonParsed",
				maxSupportedTransactionVersion: 0,
			},
		]);

	const creditTo = (
		transaction: ParsedTransaction,
		account: string,
		mint: string,
	): {
		readonly accountIndex: number;
		readonly amount: bigint;
		readonly from: string;
		readonly references: readonly string[];
	} | null => {
		const { accountKeys, instructions } = transaction.transaction.message;
		const meta = transaction.meta;
		const index = accountKeys.findIndex((key) => key.pubkey === account);
		if (meta === null || index < 0) return null;
		const amount =
			tokenAmountAt(meta.postTokenBalances, index, mint) -
			tokenAmountAt(meta.preTokenBalances, index, mint);
		if (amount <= 0n) return null;
		const debited = (meta.preTokenBalances ?? []).find(
			(balance) =>
				balance.mint === mint &&
				balance.accountIndex !== index &&
				balance.owner !== undefined &&
				tokenAmountAt(meta.postTokenBalances, balance.accountIndex, mint) <
					BigInt(balance.uiTokenAmount.amount),
		);
		const excluded = new Set([
			SYSTEM_PROGRAM_ADDRESS,
			mint,
			...instructions.map((instruction) => instruction.programId),
			...[
				...(meta.preTokenBalances ?? []),
				...(meta.postTokenBalances ?? []),
			].flatMap((balance) =>
				balance.owner === undefined
					? [balance.mint]
					: [balance.mint, balance.owner],
			),
		]);
		return {
			accountIndex: index,
			amount,
			from: debited?.owner ?? accountKeys[0]?.pubkey ?? "",
			references: accountKeys
				.filter(
					(key) =>
						!key.signer &&
						!key.writable &&
						!excluded.has(key.pubkey) &&
						!key.pubkey.startsWith("Sysvar"),
				)
				.map((key) => key.pubkey),
		};
	};

	const transfersIn = async (
		networkId: string,
		assetByMint: ReadonlyMap<string, SolanaFamilyAssetConfig>,
		transaction: ParsedTransaction,
		txId: string,
		block: BlockMeta,
		source: number,
	): Promise<ObservedTransfer[]> => {
		const transfers: ObservedTransfer[] = [];
		const accountKeys = transaction.transaction.message.accountKeys;
		for (const balance of transaction.meta?.postTokenBalances ?? []) {
			const asset = assetByMint.get(balance.mint);
			const account = accountKeys[balance.accountIndex]?.pubkey;
			if (
				asset === undefined ||
				balance.owner === undefined ||
				account === undefined
			) {
				continue;
			}
			const expected = await associatedAccount(
				balance.owner,
				asset.mint,
				source,
			);
			if (expected !== account) continue;
			const credit = creditTo(transaction, account, asset.mint);
			if (credit === null) continue;
			transfers.push({
				network: networkId,
				assetId: asset.id,
				txId,
				eventIndex: credit.accountIndex,
				from: credit.from,
				to: balance.owner,
				amount: credit.amount,
				references: credit.references,
				blockRef: block.slot,
				blockId: block.hash,
				blockTime: block.time,
			});
		}
		return transfers;
	};

	const finalizedSignatures = async (
		target: { readonly url: string; readonly source: number },
		signal: AbortSignal,
		account: string,
		afterSlot: bigint,
		upToSlot: bigint,
	) => {
		const collected: { readonly signature: string; readonly slot: bigint }[] =
			[];
		let before: string | null = null;
		for (;;) {
			const pageOptions: RpcParam =
				before === null
					? { commitment: "finalized", limit: signaturePageLimit }
					: { commitment: "finalized", limit: signaturePageLimit, before };
			const page: SignaturePage = await call(
				target,
				signal,
				signaturesSchema,
				"getSignaturesForAddress",
				[account, pageOptions],
			);
			let reachedAfter = false;
			for (const item of page) {
				const slot = BigInt(item.slot);
				if (slot <= afterSlot) {
					reachedAfter = true;
					break;
				}
				if (slot <= upToSlot && (item.err === undefined || item.err === null)) {
					collected.push({ signature: item.signature, slot });
				}
			}
			const last = page.at(-1);
			if (reachedAfter || page.length < signaturePageLimit || !last) break;
			before = last.signature;
		}
		return collected.reverse();
	};

	return {
		family: "solana",
		networks: () =>
			[...networkEntries.values()].map(({ config }) => ({
				id: config.id,
				sources: config.rpcUrls.length,
			})),
		canonicalAddress: (_network, value) => canonicalSolanaAddress(value),
		addressBody: (_network, canonical) => canonical,
		destinationProblem: (_network, value) => solanaDestinationProblem(value),
		canonicalTransaction: (_network, value) =>
			canonicalSolanaTransaction(value),
		simulatedAccount: solanaSimulatedAccount,
		reference: solanaReference,
		describePayment: ({
			network,
			asset,
			recipient,
			amount,
			reference,
		}): PaymentInstructions => {
			const assetConfig = networkEntries.get(network)?.assetById.get(asset);
			const query = new URLSearchParams();
			if (assetConfig !== undefined) {
				query.set("amount", formatTokenAmount(amount, assetConfig.decimals));
				query.set("spl-token", assetConfig.mint);
			}
			if (reference !== undefined) query.set("reference", reference);
			if (input.label !== undefined) query.set("label", input.label);
			return {
				type: "send_transfer",
				network,
				assetId: asset,
				recipient,
				amount,
				paymentUri:
					assetConfig === undefined
						? null
						: `solana:${recipient}?${query.toString().replaceAll("+", "%20")}`,
				reference: reference ?? null,
			};
		},
		finalHead: async ({ network, source }, signal) => {
			const { url } = requireEntry(network, source);
			const target = { url, source };
			const slot = await call(target, signal, slotSchema, "getSlot", [
				{ commitment: "finalized" },
			]);
			const block = await blockAt(target, signal, BigInt(slot), "finalized");
			return {
				position: block.slot.toString(),
				height: block.slot,
				blockId: block.hash,
				blockTime: block.time,
			};
		},
		scan: async (
			{ network, asset, recipient, after, upTo, source },
			signal,
		) => {
			const { entry, url } = requireEntry(network, source);
			const assetConfig = entry.assetById.get(asset);
			if (assetConfig === undefined) {
				throw new ProviderUnavailableError({ source });
			}
			let afterSlot: bigint;
			let upToSlot: bigint;
			try {
				afterSlot = BigInt(after);
				upToSlot = BigInt(upTo);
			} catch {
				throw new ProviderUnavailableError({ source });
			}
			if (upToSlot <= afterSlot) {
				return {
					transfers: [],
					upToBlockId: null,
					next: after,
					nextHeight: afterSlot,
					nextTime: null,
				};
			}
			const target = { url, source };
			const account = await associatedAccount(
				recipient,
				assetConfig.mint,
				source,
			);
			const signatures = await finalizedSignatures(
				target,
				signal,
				account,
				afterSlot,
				upToSlot,
			);
			const capped = signatures[maxScanTransactions - 1];
			const endSlot =
				signatures.length > maxScanTransactions && capped !== undefined
					? capped.slot
					: upToSlot;
			const blocks = new Map<bigint, BlockMeta>();
			const blockFor = async (slot: bigint) => {
				const known = blocks.get(slot);
				if (known !== undefined) return known;
				const fetched = await blockAt(target, signal, slot, "finalized");
				blocks.set(slot, fetched);
				return fetched;
			};
			const endBlock = await blockFor(endSlot);
			const transfers: ObservedTransfer[] = [];
			for (const item of signatures) {
				if (item.slot > endSlot) break;
				const transaction = await transactionAt(
					target,
					signal,
					item.signature,
					"finalized",
				);
				if (transaction === null) {
					throw new ProviderUnavailableError({ source });
				}
				const credit = creditTo(transaction, account, assetConfig.mint);
				if (credit === null) continue;
				const block = await blockFor(item.slot);
				transfers.push({
					network,
					assetId: asset,
					txId: item.signature,
					eventIndex: credit.accountIndex,
					from: credit.from,
					to: recipient,
					amount: credit.amount,
					references: credit.references,
					blockRef: block.slot,
					blockId: block.hash,
					blockTime: block.time,
				});
			}
			return {
				transfers,
				upToBlockId: endBlock.hash,
				next: endSlot.toString(),
				nextHeight: endSlot,
				nextTime: endBlock.time,
			};
		},
		lookup: async ({ network, txId, source }, signal) => {
			const { entry, url } = requireEntry(network, source);
			const signature = txId.trim();
			if (!isSolanaSignature(signature)) return { status: "not_found" };
			const target = { url, source };
			const statuses = await call(
				target,
				signal,
				signatureStatusesSchema,
				"getSignatureStatuses",
				[[signature], { searchTransactionHistory: true }],
			);
			const status = statuses.value[0];
			if (status === undefined || status === null) {
				return { status: "not_found" };
			}
			if (status.err !== undefined && status.err !== null) {
				return { status: "reverted" };
			}
			const finalStatus = status.confirmationStatus === "finalized";
			const finalized = finalStatus
				? await transactionAt(target, signal, signature, "finalized")
				: null;
			const final = finalized !== null;
			const commitment: Commitment = final ? "finalized" : "confirmed";
			const transaction =
				finalized ??
				(await transactionAt(target, signal, signature, "confirmed"));
			if (transaction === null) return { status: "not_found" };
			const block = await blockAt(
				target,
				signal,
				BigInt(transaction.slot),
				commitment,
			);
			const transfers = await transfersIn(
				network,
				entry.assetByMint,
				transaction,
				signature,
				block,
				source,
			);
			return final
				? { status: "final", transfers }
				: { status: "pending", transfers };
		},
		check: async ({ network, source }, signal) => {
			const { entry, url } = requireEntry(network, source);
			const target = { url, source };
			const { config } = entry;
			const results: DoctorResult[] = [];

			if (config.genesisHash !== null) {
				const genesisHash = await call(
					target,
					signal,
					stringSchema,
					"getGenesisHash",
					[],
				);
				const sameChain = genesisHash === config.genesisHash;
				results.push({
					id: `source_${source}_genesis_hash`,
					status: sameChain ? "pass" : "fail",
					code: sameChain ? null : "STABLECOIN_CHAIN_MISMATCH",
				});
			}

			let finalized: BlockMeta | null = null;
			try {
				const slot = await request(target, signal, slotSchema, "getSlot", [
					{ commitment: "finalized" },
				]);
				finalized = await blockAt(target, signal, BigInt(slot), "finalized");
				results.push({
					id: `source_${source}_finalized_head`,
					status: "pass",
					code: null,
				});
			} catch (error) {
				if (!(error instanceof RpcErrorResponse)) throw error;
				results.push({
					id: `source_${source}_finalized_head`,
					status: "fail",
					code: "STABLECOIN_FINALIZED_TAG_UNSUPPORTED",
				});
			}

			const latestSlot = await call(target, signal, slotSchema, "getSlot", [
				{ commitment: "confirmed" },
			]);
			const latestTime = await call(
				target,
				signal,
				blockTimeSchema,
				"getBlockTime",
				[latestSlot],
			);
			const latestBlockTime =
				latestTime === null ? null : new Date(latestTime * 1000);
			const stallAfterSeconds =
				config.stallAfterSeconds ?? DEFAULT_STALL_AFTER_SECONDS;
			const stalled =
				config.local !== true &&
				(latestBlockTime === null ||
					(clockNow().getTime() - latestBlockTime.getTime()) / 1000 >
						stallAfterSeconds);
			results.push({
				id: `source_${source}_latest_head`,
				status: stalled ? "fail" : "pass",
				code: stalled ? PAYMENT_NETWORK_STALLED : null,
				latestBlockTime,
			});

			if (finalized !== null) {
				const probeSlot =
					finalized.slot > HISTORY_PROBE_DEPTH_BLOCKS
						? finalized.slot - HISTORY_PROBE_DEPTH_BLOCKS
						: 0n;
				const firstAvailable = await call(
					target,
					signal,
					slotSchema,
					"getFirstAvailableBlock",
					[],
				);
				const served = BigInt(firstAvailable) <= probeSlot;
				results.push({
					id: `source_${source}_history`,
					status: served ? "pass" : "fail",
					code: served ? null : "STABLECOIN_HISTORY_UNAVAILABLE",
				});
			}

			const accountInfo = (address: string) =>
				call(target, signal, accountInfoSchema, "getAccountInfo", [
					address,
					{ commitment: "finalized", encoding: "jsonParsed" },
				]);
			const parsedToken = (
				value: z.infer<typeof accountInfoSchema>["value"],
			) => {
				if (value === null || value.owner !== token.TOKEN_PROGRAM_ADDRESS) {
					return null;
				}
				const parsed = parsedTokenDataSchema.safeParse(value.data);
				return parsed.success ? parsed.data.parsed : null;
			};

			for (const asset of config.assets) {
				const mint = parsedToken((await accountInfo(asset.mint)).value);
				const decimalsOk =
					mint !== null &&
					mint.type === "mint" &&
					mint.info.decimals === asset.decimals;
				results.push({
					id: `source_${source}_decimals_${asset.id}`,
					status: decimalsOk ? "pass" : "fail",
					code: decimalsOk
						? null
						: mint === null
							? "STABLECOIN_CONTRACT_NOT_DEPLOYED"
							: "STABLECOIN_DECIMALS_MISMATCH",
				});
			}

			const receiving = config.receivingAccount;
			if (receiving !== undefined) {
				const configured = (await accountInfo(receiving)).value;
				const isTokenAccount =
					configured !== null &&
					configured.owner === token.TOKEN_PROGRAM_ADDRESS;
				results.push({
					id: `source_${source}_receiving_account`,
					status: isTokenAccount ? "fail" : "pass",
					code: isTokenAccount
						? "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY"
						: null,
				});
				if (!isTokenAccount) {
					for (const asset of config.assets) {
						const account = await associatedAccount(
							receiving,
							asset.mint,
							source,
						);
						const tokenAccount = parsedToken(
							(await accountInfo(account)).value,
						);
						const code =
							tokenAccount === null || tokenAccount.type !== "account"
								? "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY"
								: tokenAccount.info.state === "frozen"
									? "STABLECOIN_RECEIVING_ADDRESS_BLOCKED"
									: null;
						results.push({
							id: `source_${source}_token_account_${asset.id}`,
							status: code === null ? "pass" : "fail",
							code,
							holdSettlement: code === "STABLECOIN_RECEIVING_ADDRESS_BLOCKED",
						});
					}
				}
			}
			return results;
		},
	};
};
