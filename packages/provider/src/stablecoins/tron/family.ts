import { ProviderUnavailableError } from "@senly/errors";
import { trimTrailing } from "@senly/shared";
import * as z from "zod";

import { discardResponse } from "../../http";
import type { ChainFamily, DoctorResult, ObservedTransfer } from "../contract";
import { PAYMENT_NETWORK_STALLED } from "../contract";
import { parseRetryAfterMs } from "../errors";
import type { RequestBudget } from "../networks/registry";
import { SourcePool, type SourcePoolOptions } from "../networks/source-pool";
import {
	DEFAULT_STALL_AFTER_SECONDS,
	HISTORY_PROBE_DEPTH_BLOCKS,
} from "../networks/thresholds";
import { keccakText } from "../primitives/keccak";
import {
	identity,
	canonicalTransaction,
	addressBody,
	addressFromBody,
	chainReference,
} from "./address";
import { validApiKey } from "./settings";

export interface FamilyAssetConfig {
	readonly id: string;
	readonly contract: string;
	readonly decimals: number;
}

export interface FamilySource {
	readonly url: string;
	readonly apiKey: string | null;
}

export interface FamilyNetworkConfig {
	readonly id: string;
	readonly chainReference: string;
	readonly sources: readonly FamilySource[];
	readonly assets: readonly FamilyAssetConfig[];
	readonly receivingAccount?: string;
	readonly stallAfterSeconds?: number;
	readonly requestBudget: RequestBudget;
}

export interface FamilyInput {
	readonly networks: readonly FamilyNetworkConfig[];
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxScanTransactions?: number;
	readonly now?: () => Date;
	readonly sourcePoolOptions?: SourcePoolOptions;
}

export const checkRequestCount = (assets: number): number => 6 + 6 * assets;
export const SCAN_FIXED_REQUESTS = 4;
export const SCAN_REQUESTS_PER_TRANSACTION = 2;

type Body = string | number | boolean | { readonly [key: string]: Body };

interface Target {
	readonly network: string;
	readonly source: number;
	readonly url: string;
	readonly apiKey: string | null;
}

interface BlockMeta {
	readonly number: bigint;
	readonly id: string;
	readonly time: Date;
}

const DEFAULT_MAX_SCAN_TRANSACTIONS = 200;
const HISTORY_PAGE_LIMIT = 200;
const TRANSFER_TOPIC = keccakText("Transfer(address,address,uint256)");
const RATE_LIMIT_STATUSES = new Set([403, 429]);
const RATE_LIMIT_BODY = /lack of computing resources/i;
const HEX_WORD = /^[0-9a-f]{64}$/;

const nodeErrorSchema = z.looseObject({ Error: z.string() });
const blockSchema = z.looseObject({
	blockID: z.string(),
	block_header: z.looseObject({
		raw_data: z.looseObject({
			number: z.number().int().nonnegative().optional(),
			timestamp: z.number().int().nonnegative().optional(),
		}),
	}),
});
const logSchema = z.looseObject({
	address: z.string().optional(),
	topics: z.array(z.string()).optional(),
	data: z.string().optional(),
});
const transactionInfoSchema = z.looseObject({
	id: z.string().optional(),
	blockNumber: z.number().int().nonnegative().optional(),
	result: z.string().optional(),
	receipt: z.looseObject({ result: z.string().optional() }).optional(),
	log: z.array(logSchema).optional(),
});
type TransactionInfo = z.infer<typeof transactionInfoSchema>;
const historySchema = z.looseObject({
	success: z.literal(true),
	data: z.array(
		z.looseObject({
			transaction_id: z.string(),
			block_timestamp: z.number().int().nonnegative(),
			type: z.string().optional(),
		}),
	),
	meta: z.looseObject({ fingerprint: z.string().optional() }).optional(),
});
const indexedEventsSchema = z.looseObject({
	success: z.literal(true),
	data: z.array(
		z.looseObject({ block_timestamp: z.number().int().nonnegative() }),
	),
});
const constantSchema = z.looseObject({
	result: z.looseObject({ result: z.boolean().optional() }).optional(),
	constant_result: z.array(z.string()).optional(),
});
const accountSchema = z.looseObject({ address: z.string().optional() });

const rateLimited = (
	source: number,
	retryAfter: string | null,
): ProviderUnavailableError =>
	new ProviderUnavailableError({
		source,
		retryAfterMs: parseRetryAfterMs(retryAfter, Date.now()) ?? 0,
	});

const emptyObjectSchema = z.strictObject({});

const executionFailed = (info: TransactionInfo): boolean =>
	info.result === "FAILED" ||
	(info.receipt?.result !== undefined && info.receipt.result !== "SUCCESS");

const addressWord = (address: string): string =>
	addressBody(address).padStart(64, "0");

export const createFamily = (input: FamilyInput): ChainFamily => {
	for (const { sources } of input.networks) {
		if (sources.some(({ apiKey }) => apiKey !== null && !validApiKey(apiKey)))
			throw new TypeError(
				"Expected a single Tron API key without spaces or line breaks.",
			);
	}
	const baseFetch = input.fetchFn ?? globalThis.fetch;
	const clockNow = input.now ?? (() => new Date());
	const pacer = new SourcePool(
		input.networks.map((config) => ({
			id: config.id,
			sources: config.sources.length,
			budget: config.requestBudget,
		})),
		input.sourcePoolOptions,
	);
	const maxScanTransactions =
		input.maxScanTransactions ?? DEFAULT_MAX_SCAN_TRANSACTIONS;
	if (!Number.isSafeInteger(maxScanTransactions) || maxScanTransactions < 1)
		throw new RangeError("maxScanTransactions must be a positive integer.");

	const networkEntries = new Map(
		input.networks.map((config) => [
			config.id,
			{
				config,
				assetById: new Map(config.assets.map((asset) => [asset.id, asset])),
				assetByBody: new Map(
					config.assets.map((asset) => [addressBody(asset.contract), asset]),
				),
			},
		]),
	);

	const requireEntry = (network: string, source: number) => {
		const entry = networkEntries.get(network);
		const sourceConfig = entry?.config.sources[source];
		if (entry === undefined || sourceConfig === undefined) {
			throw new ProviderUnavailableError({ source });
		}
		const target: Target = {
			network,
			source,
			url: trimTrailing(sourceConfig.url, "/"),
			apiKey: sourceConfig.apiKey,
		};
		return { entry, target };
	};

	const request = async <T>(
		target: Target,
		signal: AbortSignal,
		schema: z.ZodType<T>,
		path: string,
		body: Body | null,
	): Promise<T> => {
		const { source } = target;
		if (signal.aborted) throw new ProviderUnavailableError({ source });
		await pacer.acquire(target.network, source, signal);
		if (signal.aborted) throw new ProviderUnavailableError({ source });
		let response: Response;
		try {
			const headers = new Headers({ accept: "application/json" });
			if (target.apiKey !== null)
				headers.set("TRON-PRO-API-KEY", target.apiKey);
			if (body !== null) headers.set("content-type", "application/json");
			response = await baseFetch(`${target.url}${path}`, {
				redirect: "error",
				method: body === null ? "GET" : "POST",
				headers,
				body: body === null ? undefined : JSON.stringify(body),
				signal,
			});
		} catch {
			throw new ProviderUnavailableError({ source });
		}
		if (!response.ok) await discardResponse(response);
		if (RATE_LIMIT_STATUSES.has(response.status)) {
			throw rateLimited(source, response.headers.get("retry-after"));
		}
		if (!response.ok) throw new ProviderUnavailableError({ source });
		let parsedBody: z.infer<typeof z.json>;
		try {
			parsedBody = z.json().parse(JSON.parse(await response.text()));
		} catch {
			throw new ProviderUnavailableError({ source });
		}
		const nodeError = nodeErrorSchema.safeParse(parsedBody);
		if (nodeError.success) {
			if (RATE_LIMIT_BODY.test(nodeError.data.Error)) {
				throw rateLimited(source, response.headers.get("retry-after"));
			}
			throw new ProviderUnavailableError({ source });
		}
		const parsed = schema.safeParse(parsedBody);
		if (!parsed.success) throw new ProviderUnavailableError({ source });
		return parsed.data;
	};

	const optionalBlock = async (
		target: Target,
		signal: AbortSignal,
		path: "/walletsolidity/getblock" | "/wallet/getblock",
		blockNumber: bigint | null,
	): Promise<BlockMeta | null> => {
		const blockResponse = await request(
			target,
			signal,
			z.json(),
			path,
			blockNumber === null
				? { detail: false }
				: { id_or_num: blockNumber.toString(), detail: false },
		);
		if (emptyObjectSchema.safeParse(blockResponse).success) return null;
		const block = blockSchema.safeParse(blockResponse);
		const header = block.success ? block.data.block_header.raw_data : null;
		const number = BigInt(header?.number ?? 0);
		const timestamp = header?.timestamp ?? (number === 0n ? 0 : undefined);
		if (
			!block.success ||
			timestamp === undefined ||
			!HEX_WORD.test(block.data.blockID)
		) {
			throw new ProviderUnavailableError({ source: target.source });
		}
		return {
			number,
			id: block.data.blockID,
			time: new Date(timestamp),
		};
	};

	const blockAt = async (
		target: Target,
		signal: AbortSignal,
		path: "/walletsolidity/getblock" | "/wallet/getblock",
		blockNumber: bigint | null,
	): Promise<BlockMeta> => {
		const block = await optionalBlock(target, signal, path, blockNumber);
		if (
			block === null ||
			(blockNumber !== null && block.number !== blockNumber)
		) {
			throw new ProviderUnavailableError({ source: target.source });
		}
		return block;
	};

	const transactionInfo = async (
		target: Target,
		signal: AbortSignal,
		path:
			| "/walletsolidity/gettransactioninfobyid"
			| "/wallet/gettransactioninfobyid",
		txId: string,
	): Promise<(TransactionInfo & { readonly blockNumber: number }) | null> => {
		const transactionResponse = await request(target, signal, z.json(), path, {
			value: txId,
		});
		if (emptyObjectSchema.safeParse(transactionResponse).success) return null;
		const info = transactionInfoSchema.safeParse(transactionResponse);
		if (
			!info.success ||
			info.data.blockNumber === undefined ||
			info.data.id?.toLowerCase() !== txId
		) {
			throw new ProviderUnavailableError({ source: target.source });
		}
		return { ...info.data, blockNumber: info.data.blockNumber };
	};

	const transfersIn = (
		networkId: string,
		assetByBody: ReadonlyMap<string, FamilyAssetConfig>,
		info: TransactionInfo,
		txId: string,
		block: BlockMeta,
	): ObservedTransfer[] => {
		if (executionFailed(info)) return [];
		const transfers: ObservedTransfer[] = [];
		for (const [eventIndex, log] of (info.log ?? []).entries()) {
			const asset = assetByBody.get(log.address?.toLowerCase() ?? "");
			const [topic, fromWord, toWord] = log.topics ?? [];
			const data = log.data?.toLowerCase() ?? "";
			if (
				asset === undefined ||
				log.topics?.length !== 3 ||
				topic?.toLowerCase() !== TRANSFER_TOPIC ||
				!HEX_WORD.test(fromWord?.toLowerCase() ?? "") ||
				!HEX_WORD.test(toWord?.toLowerCase() ?? "") ||
				!HEX_WORD.test(data)
			) {
				continue;
			}
			const from = addressFromBody(fromWord!.slice(24));
			const to = addressFromBody(toWord!.slice(24));
			const amount = BigInt(`0x${data}`);
			if (from === null || to === null || amount === 0n) continue;
			transfers.push({
				network: networkId,
				assetId: asset.id,
				txId,
				eventIndex,
				from,
				to,
				amount,
				references: [],
				blockRef: block.number,
				blockId: block.id,
				blockTime: block.time,
			});
		}
		return transfers;
	};

	const historyPath = (
		recipient: string,
		contract: string,
		minTimestamp: number,
		maxTimestamp: number | null,
		limit: number,
		fingerprint: string | null,
	): string => {
		const query = new URLSearchParams({
			only_to: "true",
			contract_address: contract,
			min_timestamp: minTimestamp.toString(),
			order_by: "block_timestamp,asc",
			limit: limit.toString(),
		});
		if (maxTimestamp !== null) {
			query.set("max_timestamp", maxTimestamp.toString());
		}
		if (fingerprint !== null) query.set("fingerprint", fingerprint);
		return `/v1/accounts/${recipient}/transactions/trc20?${query.toString()}`;
	};

	const candidateTransfers = async (
		target: Target,
		signal: AbortSignal,
		recipient: string,
		contract: string,
		minTimestamp: number,
		maxTimestamp: number,
	) => {
		const seen = new Set<string>();
		const candidates: { readonly txId: string; readonly time: number }[] = [];
		const cursors = new Set<string>();
		let fingerprint: string | null = null;
		for (;;) {
			const page: z.infer<typeof historySchema> = await request(
				target,
				signal,
				historySchema,
				historyPath(
					recipient,
					contract,
					minTimestamp,
					maxTimestamp,
					HISTORY_PAGE_LIMIT,
					fingerprint,
				),
				null,
			);
			for (const item of page.data) {
				const txId = canonicalTransaction(item.transaction_id);
				if (txId === null) {
					throw new ProviderUnavailableError({ source: target.source });
				}
				if (item.type !== undefined && item.type !== "Transfer") continue;
				if (item.block_timestamp > maxTimestamp || seen.has(txId)) continue;
				seen.add(txId);
				candidates.push({ txId, time: item.block_timestamp });
			}
			const capTime = candidates[maxScanTransactions - 1]?.time;
			const lastTime = page.data.at(-1)?.block_timestamp;
			fingerprint = page.meta?.fingerprint ?? null;
			if (
				fingerprint === null ||
				page.data.length === 0 ||
				(capTime !== undefined && lastTime !== undefined && lastTime > capTime)
			) {
				break;
			}
			if (!fingerprint || cursors.has(fingerprint))
				throw new ProviderUnavailableError({ source: target.source });
			cursors.add(fingerprint);
		}
		return candidates;
	};

	const constantWord = async (
		target: Target,
		signal: AbortSignal,
		contract: string,
		selector: string,
		parameter: string,
	): Promise<bigint | null> => {
		const response = await request(
			target,
			signal,
			constantSchema,
			"/walletsolidity/triggerconstantcontract",
			{
				owner_address: contract,
				contract_address: contract,
				function_selector: selector,
				parameter,
				visible: true,
			},
		);
		const word = response.constant_result?.[0]?.toLowerCase() ?? "";
		if (response.result?.result !== true || !HEX_WORD.test(word)) return null;
		return BigInt(`0x${word}`);
	};

	const requiredWord = async (
		target: Target,
		signal: AbortSignal,
		contract: string,
		selector: string,
		parameter = "",
	): Promise<bigint> => {
		const word = await constantWord(
			target,
			signal,
			contract,
			selector,
			parameter,
		);
		if (word === null) {
			throw new ProviderUnavailableError({ source: target.source });
		}
		return word;
	};

	return {
		family: "tron",
		networks: () =>
			[...networkEntries.values()].map(({ config }) => ({
				id: config.id,
				sources: config.sources.length,
			})),
		...identity,
		describePayment: ({ network, asset, recipient, amount }) => ({
			type: "send_transfer",
			network,
			assetId: asset,
			recipient,
			amount,
			paymentUri: null,
			reference: null,
		}),
		finalHead: async ({ network, source }, signal) => {
			const { target } = requireEntry(network, source);
			const block = await blockAt(
				target,
				signal,
				"/walletsolidity/getblock",
				null,
			);
			return {
				position: block.number.toString(),
				height: block.number,
				blockId: block.id,
				blockTime: block.time,
			};
		},
		scan: async (
			{ network, asset, recipient, after, upTo, source },
			signal,
		) => {
			const { entry, target } = requireEntry(network, source);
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
			const solid = "/walletsolidity/getblock" as const;
			const startBlock = await blockAt(target, signal, solid, afterBlock);
			const endBlock = await blockAt(target, signal, solid, upToBlock);
			const indexed = await request(
				target,
				signal,
				indexedEventsSchema,
				`/v1/contracts/${assetConfig.contract}/events?${new URLSearchParams({
					event_name: "Transfer",
					min_timestamp: endBlock.time.getTime().toString(),
					order_by: "block_timestamp,asc",
					limit: "1",
				}).toString()}`,
				null,
			);
			if (
				!indexed.data.some(
					(event) => event.block_timestamp >= endBlock.time.getTime(),
				)
			) {
				throw new ProviderUnavailableError({ source });
			}
			const candidates = await candidateTransfers(
				target,
				signal,
				recipient,
				assetConfig.contract,
				startBlock.time.getTime() + 1,
				endBlock.time.getTime(),
			);
			const capped =
				candidates.length > maxScanTransactions
					? candidates[maxScanTransactions - 1]
					: undefined;
			const lastTime = capped?.time ?? endBlock.time.getTime();
			const blocks = new Map<bigint, BlockMeta>([
				[startBlock.number, startBlock],
				[endBlock.number, endBlock],
			]);
			const blockFor = async (number: bigint) => {
				const known = blocks.get(number);
				if (known !== undefined) return known;
				const fetched = await blockAt(target, signal, solid, number);
				blocks.set(number, fetched);
				return fetched;
			};
			const singleAsset = new Map([
				[addressBody(assetConfig.contract), assetConfig],
			]);
			const transfers: ObservedTransfer[] = [];
			let lastBlock = upToBlock;
			for (const candidate of candidates) {
				if (candidate.time > lastTime) break;
				const info = await transactionInfo(
					target,
					signal,
					"/walletsolidity/gettransactioninfobyid",
					candidate.txId,
				);
				if (info === null) throw new ProviderUnavailableError({ source });
				const number = BigInt(info.blockNumber);
				if (candidate === capped) {
					if (number <= afterBlock || number > upToBlock) {
						throw new ProviderUnavailableError({ source });
					}
					lastBlock = number;
				}
				if (number <= afterBlock || number > upToBlock) continue;
				const block = await blockFor(number);
				for (const transfer of transfersIn(
					network,
					singleAsset,
					info,
					candidate.txId,
					block,
				)) {
					if (transfer.to === recipient) transfers.push(transfer);
				}
			}
			const nextBlock =
				capped === undefined ? endBlock : await blockFor(lastBlock);
			return {
				transfers: transfers.filter(
					(transfer) => transfer.blockRef <= nextBlock.number,
				),
				upToBlockId: nextBlock.id,
				next: nextBlock.number.toString(),
				nextHeight: nextBlock.number,
				nextTime: nextBlock.time,
			};
		},
		lookup: async ({ network, txId, source }, signal) => {
			const { entry, target } = requireEntry(network, source);
			const canonical = canonicalTransaction(txId);
			if (canonical === null) return { status: "not_found" };
			const solid = await transactionInfo(
				target,
				signal,
				"/walletsolidity/gettransactioninfobyid",
				canonical,
			);
			if (solid !== null) {
				if (executionFailed(solid)) return { status: "reverted" };
				const block = await blockAt(
					target,
					signal,
					"/walletsolidity/getblock",
					BigInt(solid.blockNumber),
				);
				return {
					status: "final",
					transfers: transfersIn(
						network,
						entry.assetByBody,
						solid,
						canonical,
						block,
					),
				};
			}
			const seen = await transactionInfo(
				target,
				signal,
				"/wallet/gettransactioninfobyid",
				canonical,
			);
			if (seen === null) return { status: "not_found" };
			const block = await blockAt(
				target,
				signal,
				"/wallet/getblock",
				BigInt(seen.blockNumber),
			);
			return {
				status: "pending",
				transfers: transfersIn(
					network,
					entry.assetByBody,
					seen,
					canonical,
					block,
				),
			};
		},
		check: async ({ network, source }, signal) => {
			const { entry, target } = requireEntry(network, source);
			const { config } = entry;
			const results: DoctorResult[] = [];
			const solid = "/walletsolidity/getblock" as const;
			const prefix = `source_${source}`;

			const genesis = await blockAt(target, signal, solid, 0n);
			const sameChain = chainReference(genesis.id) === config.chainReference;
			results.push({
				id: `${prefix}_chain_reference`,
				status: sameChain ? "pass" : "fail",
				code: sameChain ? null : "STABLECOIN_CHAIN_MISMATCH",
			});
			if (!sameChain) return results;

			const head = await blockAt(target, signal, solid, null);
			results.push({
				id: `${prefix}_finalized_head`,
				status: "pass",
				code: null,
			});

			const latest = await blockAt(target, signal, "/wallet/getblock", null);
			const stallAfterSeconds =
				config.stallAfterSeconds ?? DEFAULT_STALL_AFTER_SECONDS;
			const stalled =
				(clockNow().getTime() - latest.time.getTime()) / 1000 >
				stallAfterSeconds;
			results.push({
				id: `${prefix}_latest_head`,
				status: stalled ? "fail" : "pass",
				code: stalled ? PAYMENT_NETWORK_STALLED : null,
				latestBlockTime: latest.time,
			});

			const probeNumber =
				head.number > HISTORY_PROBE_DEPTH_BLOCKS
					? head.number - HISTORY_PROBE_DEPTH_BLOCKS
					: 0n;
			const probe = await optionalBlock(target, signal, solid, probeNumber);
			const receiving = config.receivingAccount;
			const firstAsset = config.assets[0];
			if (
				probe !== null &&
				receiving !== undefined &&
				firstAsset !== undefined
			) {
				await request(
					target,
					signal,
					historySchema,
					historyPath(
						receiving,
						firstAsset.contract,
						probe.time.getTime(),
						null,
						1,
						null,
					),
					null,
				);
			}
			results.push({
				id: `${prefix}_history`,
				status: probe === null ? "fail" : "pass",
				code: probe === null ? "STABLECOIN_HISTORY_UNAVAILABLE" : null,
			});

			for (const asset of config.assets) {
				const decimals = await constantWord(
					target,
					signal,
					asset.contract,
					"decimals()",
					"",
				);
				const decimalsOk = decimals === BigInt(asset.decimals);
				results.push({
					id: `${prefix}_decimals_${asset.id}`,
					status: decimalsOk ? "pass" : "fail",
					code: decimalsOk
						? null
						: decimals === null
							? "STABLECOIN_CONTRACT_NOT_DEPLOYED"
							: "STABLECOIN_DECIMALS_MISMATCH",
				});
				if (!decimalsOk) continue;
				const paused =
					(await requiredWord(target, signal, asset.contract, "paused()")) !==
						0n ||
					(await requiredWord(
						target,
						signal,
						asset.contract,
						"deprecated()",
					)) !== 0n;
				results.push({
					id: `${prefix}_paused_${asset.id}`,
					status: paused ? "fail" : "pass",
					code: paused ? "STABLECOIN_ASSET_PAUSED" : null,
					holdSettlement: paused,
				});
				const feeEnabled =
					(await requiredWord(
						target,
						signal,
						asset.contract,
						"basisPointsRate()",
					)) !== 0n;
				results.push({
					id: `${prefix}_fee_${asset.id}`,
					status: feeEnabled ? "fail" : "pass",
					code: feeEnabled ? "STABLECOIN_ASSET_FEE_ENABLED" : null,
				});
				if (receiving === undefined) continue;
				const blocked =
					(await requiredWord(
						target,
						signal,
						asset.contract,
						"isBlackListed(address)",
						addressWord(receiving),
					)) !== 0n;
				results.push({
					id: `${prefix}_blacklist_${asset.id}`,
					status: blocked ? "fail" : "pass",
					code: blocked ? "STABLECOIN_RECEIVING_ADDRESS_BLOCKED" : null,
					holdSettlement: blocked,
				});
				const balance = await requiredWord(
					target,
					signal,
					asset.contract,
					"balanceOf(address)",
					addressWord(receiving),
				);
				results.push({
					id: `${prefix}_balance_${asset.id}`,
					status: balance === 0n ? "warn" : "pass",
					code: balance === 0n ? "STABLECOIN_RECEIVING_ACCOUNT_EMPTY" : null,
				});
			}

			if (receiving !== undefined) {
				const account = await request(
					target,
					signal,
					accountSchema,
					"/walletsolidity/getaccount",
					{ address: receiving, visible: true },
				);
				const activated = account.address !== undefined;
				results.push({
					id: `${prefix}_receiving_account`,
					status: activated ? "pass" : "fail",
					code: activated ? null : "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
				});
			}

			if (source === 0 && config.sources.length < 2) {
				results.push({
					id: "verify_source",
					status: "warn",
					code: "STABLECOIN_VERIFY_SOURCE_UNSET",
				});
			}
			return results;
		},
	};
};
