import { setTimeout as sleep } from "node:timers/promises";

import { CliError } from "../../core/errors";
import { readProjectEnv } from "../../core/project";
import {
	ANVIL_BUYER_ACCOUNTS,
	ANVIL_DEFAULT_RPC_URL,
	DEFAULT_FUND_USDC_BASE_UNITS,
	EVM_LOCAL_CHAIN_ID,
	EVM_LOCAL_USDC_ADDRESS,
	encodeBalanceOfCalldata,
	encodeMintCalldata,
	encodeTransferCalldata,
	TEST_USDC_RUNTIME_BYTECODE,
} from "./test-usdc";

export const parseHttpRpcUrls = (raw: string): string[] => {
	const urls: string[] = [];
	for (const part of raw.split(",")) {
		const trimmed = part.trim();
		if (trimmed === "") continue;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol === "http:" || parsed.protocol === "https:") {
				urls.push(trimmed);
			}
		} catch {
			return [];
		}
	}
	return urls;
};

export type RpcFetcher = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export interface RpcTxReceipt {
	readonly status?: string;
	readonly blockNumber?: string;
	readonly transactionHash?: string;
}

type RpcResultValue = string | RpcTxReceipt | null;

interface RpcEnvelope {
	result?: RpcResultValue;
	error?: { code?: number; message?: string };
}

let rpcSeq = 0;

export const rpcCall = async (
	rpcUrl: string,
	method: string,
	params: readonly (string | boolean | Record<string, string>)[],
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<RpcResultValue> => {
	rpcSeq += 1;
	const doFetch = opts.fetchFn ?? fetch;
	let response: Response;
	try {
		response = await doFetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: rpcSeq,
				method,
				params,
			}),
			signal: opts.signal,
		});
	} catch (error) {
		throw new CliError({
			reason: "network_error",
			message: `Couldn't reach the local EVM node at ${rpcUrl}.`,
			why: error instanceof Error ? error.message : String(error),
			fix: {
				text: "Start the local chain with:",
				command: "npx @senly/cli dev",
			},
			data: { rpcUrl, method },
		});
	}
	if (!response.ok) {
		throw new CliError({
			reason: "network_error",
			message: `Local EVM node at ${rpcUrl} answered HTTP ${response.status} for ${method}.`,
			fix: {
				text: "Check the running chain with:",
				command: "npx @senly/cli dev",
			},
			data: { rpcUrl, method, status: response.status },
		});
	}
	let envelope: RpcEnvelope;
	try {
		// SAFETY: JSON-RPC 2.0 responses carry `{ result }` or `{ error }`.
		envelope = (await response.json()) as RpcEnvelope;
	} catch (error) {
		throw new CliError({
			reason: "api_error",
			message: `Local EVM RPC at ${rpcUrl} returned invalid JSON for ${method}.`,
			why: error instanceof Error ? error.message : String(error),
			data: { rpcUrl, method },
		});
	}
	if (envelope.error !== undefined) {
		throw new CliError({
			reason: "api_error",
			message: `Local EVM RPC ${method} failed: ${envelope.error.message ?? "unknown error"}.`,
			data: { rpcUrl, method, code: envelope.error.code ?? null },
		});
	}
	return envelope.result ?? null;
};

const rpcString = async (
	rpcUrl: string,
	method: string,
	params: readonly (string | boolean | Record<string, string>)[],
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<string> => {
	const result = await rpcCall(rpcUrl, method, params, opts);
	return result === null || result instanceof Object ? "" : result;
};

const rpcReceipt = async (
	rpcUrl: string,
	txHash: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<RpcTxReceipt | null> => {
	const result = await rpcCall(
		rpcUrl,
		"eth_getTransactionReceipt",
		[txHash],
		opts,
	);
	return result !== null && result instanceof Object ? result : null;
};

export const resolveLocalRpcUrl = async (
	cwd: string,
	explicit?: string,
): Promise<string> => {
	const candidate = explicit?.trim();
	if (candidate) {
		const urls = parseHttpRpcUrls(candidate);
		if (urls[0] !== undefined) return urls[0];
		throw new CliError({
			reason: "invalid_url",
			message: `Can't use ${candidate} as the local RPC URL.`,
			rows: [
				[
					"Expected",
					`an http:// or https:// URL such as ${ANVIL_DEFAULT_RPC_URL}`,
				],
			],
			data: { url: candidate },
		});
	}
	const fromProcess = process.env.SENLY_EVM_LOCAL_RPC_URLS?.trim();
	if (fromProcess) {
		const urls = parseHttpRpcUrls(fromProcess);
		if (urls[0] !== undefined) return urls[0];
	}
	const projectEnv = await readProjectEnv(cwd);
	const fromEnvFile = projectEnv.values.SENLY_EVM_LOCAL_RPC_URLS?.trim();
	if (fromEnvFile) {
		const urls = parseHttpRpcUrls(fromEnvFile);
		if (urls[0] !== undefined) return urls[0];
	}
	return ANVIL_DEFAULT_RPC_URL;
};

export const waitForAnvilReady = async (
	rpcUrl: string,
	opts: {
		timeoutMs?: number;
		intervalMs?: number;
		fetchFn?: RpcFetcher;
		signal?: AbortSignal;
	} = {},
): Promise<number> => {
	const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
	const intervalMs = opts.intervalMs ?? 100;
	let lastError: unknown;
	while (Date.now() < deadline) {
		if (opts.signal?.aborted) {
			throw new CliError({
				reason: "canceled",
				message: "Canceled before the local EVM chain became ready.",
			});
		}
		try {
			const chainHex = await rpcString(rpcUrl, "eth_chainId", [], opts);
			if (chainHex !== "") {
				return Number(BigInt(chainHex));
			}
		} catch (error) {
			lastError = error;
		}
		await sleep(intervalMs, undefined, { signal: opts.signal }).catch(() => {});
	}
	throw new CliError({
		reason: "network_error",
		message: `Timed out waiting for anvil at ${rpcUrl}.`,
		why: lastError instanceof Error ? lastError.message : undefined,
		data: { rpcUrl },
	});
};

export const readTokenBalance = async (
	rpcUrl: string,
	tokenAddress: string,
	account: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<bigint> => {
	const raw = await rpcString(
		rpcUrl,
		"eth_call",
		[
			{
				to: tokenAddress,
				data: encodeBalanceOfCalldata(account),
			},
			"latest",
		],
		opts,
	);
	if (!/^0x[0-9a-fA-F]+$/.test(raw)) return 0n;
	return BigInt(raw);
};

export const readChainHeadNumber = async (
	rpcUrl: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<bigint> => {
	const raw = await rpcString(rpcUrl, "eth_blockNumber", [], opts);
	if (!/^0x[0-9a-fA-F]+$/.test(raw)) return 0n;
	return BigInt(raw);
};

export const ensureChainIdMatches = async (
	rpcUrl: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<number> => {
	const raw = await rpcString(rpcUrl, "eth_chainId", [], opts);
	const chainId = /^0x[0-9a-fA-F]+$/.test(raw) ? Number(BigInt(raw)) : 0;
	if (chainId !== EVM_LOCAL_CHAIN_ID) {
		throw new CliError({
			reason: "invalid_config",
			message: `Expected local EVM chain ID ${EVM_LOCAL_CHAIN_ID}, got ${chainId}.`,
			rows: [
				["RPC", rpcUrl],
				["Expected", String(EVM_LOCAL_CHAIN_ID)],
				["Got", String(chainId)],
			],
			fix: {
				text: "Start the local chain with:",
				command: "npx @senly/cli dev",
			},
			data: { rpcUrl, expectedChainId: EVM_LOCAL_CHAIN_ID, chainId },
		});
	}
	return chainId;
};

const ensureTokenDeployed = async (
	rpcUrl: string,
	tokenAddress: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<void> => {
	const code = await rpcString(
		rpcUrl,
		"eth_getCode",
		[tokenAddress, "latest"],
		opts,
	);
	if (code === "" || code === "0x" || code === "0x0") {
		throw new CliError({
			reason: "invalid_config",
			message: `Test USDC contract is not deployed at ${tokenAddress} on ${rpcUrl}.`,
			rows: [
				["RPC", rpcUrl],
				["Token", tokenAddress],
			],
			fix: {
				text: "Start and bootstrap the local chain with:",
				command: "npx @senly/cli dev",
			},
			data: { rpcUrl, tokenAddress },
		});
	}
};

const waitForTxReceipt = async (
	rpcUrl: string,
	txHash: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<RpcTxReceipt> => {
	let receipt: RpcTxReceipt | null = null;
	for (let attempt = 0; attempt < 10; attempt += 1) {
		receipt = await rpcReceipt(rpcUrl, txHash, opts);
		if (receipt !== null) break;
		await sleep(50, undefined, { signal: opts.signal }).catch(() => {});
	}
	if (receipt === null) {
		throw new CliError({
			reason: "api_error",
			message: `Transaction ${txHash} was not mined on ${rpcUrl}.`,
			data: { rpcUrl, txHash },
		});
	}
	if (receipt.status?.toLowerCase() !== "0x1") {
		throw new CliError({
			reason: "api_error",
			message: `Transaction ${txHash} reverted on ${rpcUrl} (status ${receipt.status ?? "unknown"}).`,
			data: { rpcUrl, txHash, status: receipt.status ?? null },
		});
	}
	return receipt;
};

export interface BootstrapResult {
	readonly installed: boolean;
	readonly tokenAddress: string;
	readonly fundedAccounts: readonly string[];
}

export const bootstrapLocalChain = async (
	rpcUrl: string,
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<BootstrapResult> => {
	await ensureChainIdMatches(rpcUrl, opts);
	const existingCode = await rpcString(
		rpcUrl,
		"eth_getCode",
		[EVM_LOCAL_USDC_ADDRESS, "latest"],
		opts,
	);
	if (existingCode !== "" && existingCode !== "0x" && existingCode !== "0x0") {
		return {
			installed: false,
			tokenAddress: EVM_LOCAL_USDC_ADDRESS,
			fundedAccounts: [...ANVIL_BUYER_ACCOUNTS],
		};
	}
	await rpcCall(
		rpcUrl,
		"anvil_setCode",
		[EVM_LOCAL_USDC_ADDRESS, TEST_USDC_RUNTIME_BYTECODE],
		opts,
	);
	const txHashes: string[] = [];
	for (const buyer of ANVIL_BUYER_ACCOUNTS) {
		const txHash = (
			await rpcString(
				rpcUrl,
				"eth_sendTransaction",
				[
					{
						from: ANVIL_BUYER_ACCOUNTS[0],
						to: EVM_LOCAL_USDC_ADDRESS,
						data: encodeMintCalldata(buyer, DEFAULT_FUND_USDC_BASE_UNITS),
						gas: "0x30000",
					},
				],
				opts,
			)
		).toLowerCase();
		txHashes.push(txHash);
	}
	await rpcCall(rpcUrl, "anvil_mine", ["0x2"], opts);
	for (const txHash of txHashes) {
		await waitForTxReceipt(rpcUrl, txHash, opts);
	}
	return {
		installed: true,
		tokenAddress: EVM_LOCAL_USDC_ADDRESS,
		fundedAccounts: [...ANVIL_BUYER_ACCOUNTS],
	};
};

export const mintTestUsdc = async (
	rpcUrl: string,
	input: {
		readonly to: string;
		readonly amountBaseUnits: bigint;
		readonly from?: string;
		readonly tokenAddress?: string;
	},
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<{ readonly txHash: string; readonly balanceBaseUnits: bigint }> => {
	await ensureChainIdMatches(rpcUrl, opts);
	const token = input.tokenAddress ?? EVM_LOCAL_USDC_ADDRESS;
	await ensureTokenDeployed(rpcUrl, token, opts);
	const txHash = (
		await rpcString(
			rpcUrl,
			"eth_sendTransaction",
			[
				{
					from: input.from ?? ANVIL_BUYER_ACCOUNTS[0],
					to: token,
					data: encodeMintCalldata(input.to, input.amountBaseUnits),
					gas: "0x30000",
				},
			],
			opts,
		)
	).toLowerCase();
	await rpcCall(rpcUrl, "anvil_mine", ["0x1"], opts);
	await waitForTxReceipt(rpcUrl, txHash, opts);
	const balanceBaseUnits = await readTokenBalance(
		rpcUrl,
		token,
		input.to,
		opts,
	);
	return { txHash, balanceBaseUnits };
};

export const sendTestUsdcTransfer = async (
	rpcUrl: string,
	input: {
		readonly tokenAddress: string;
		readonly from: string;
		readonly to: string;
		readonly amountBaseUnits: bigint;
	},
	opts: { fetchFn?: RpcFetcher; signal?: AbortSignal } = {},
): Promise<{ readonly txHash: string; readonly blockNumber: bigint }> => {
	await ensureChainIdMatches(rpcUrl, opts);
	await ensureTokenDeployed(rpcUrl, input.tokenAddress, opts);
	const txHash = (
		await rpcString(
			rpcUrl,
			"eth_sendTransaction",
			[
				{
					from: input.from,
					to: input.tokenAddress,
					data: encodeTransferCalldata(input.to, input.amountBaseUnits),
					gas: "0x30000",
				},
			],
			opts,
		)
	).toLowerCase();
	await rpcCall(rpcUrl, "anvil_mine", ["0x1"], opts);
	const receipt = await waitForTxReceipt(rpcUrl, txHash, opts);
	const blockNumber =
		receipt.blockNumber !== undefined &&
		/^0x[0-9a-fA-F]+$/.test(receipt.blockNumber)
			? BigInt(receipt.blockNumber)
			: await readChainHeadNumber(rpcUrl, opts);
	await rpcCall(rpcUrl, "anvil_mine", ["0x2"], opts);
	return { txHash, blockNumber };
};
