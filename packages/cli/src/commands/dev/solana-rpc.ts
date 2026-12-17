import { CliError } from "../../core/errors";
import { cli } from "../../core/runner";
import type { RpcFetcher } from "./rpc";

export interface SolanaRpcOptions {
	readonly fetchFn?: RpcFetcher;
	readonly signal?: AbortSignal;
}

type RpcParam =
	| string
	| number
	| boolean
	| readonly RpcParam[]
	| { readonly [key: string]: RpcParam };

export interface RpcContext<T> {
	readonly value: T;
}

let solanaRpcSeq = 0;

export const solanaRpc = async <T>(
	rpcUrl: string,
	method: string,
	params: readonly RpcParam[],
	opts: SolanaRpcOptions = {},
): Promise<T> => {
	solanaRpcSeq += 1;
	const doFetch = opts.fetchFn ?? fetch;
	let response: Response;
	try {
		response = await doFetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: solanaRpcSeq,
				method,
				params,
			}),
			signal: opts.signal,
		});
	} catch (error) {
		throw new CliError({
			reason: "network_error",
			message: `Couldn't reach the local Solana validator at ${rpcUrl}.`,
			why: error instanceof Error ? error.message : String(error),
			fix: { text: "Start the local chain with:", command: cli("dev") },
			data: { rpcUrl, method },
		});
	}
	let envelope: {
		readonly result?: T;
		readonly error?: { readonly code?: number; readonly message?: string };
	};
	try {
		// SAFETY: Solana JSON-RPC 2.0 answers carry `{ result }` shaped by the called method, or `{ error }`.
		envelope = (await response.json()) as typeof envelope;
	} catch (error) {
		throw new CliError({
			reason: "api_error",
			message: `Local Solana RPC at ${rpcUrl} answered HTTP ${response.status} without JSON for ${method}.`,
			why: error instanceof Error ? error.message : String(error),
			data: { rpcUrl, method },
		});
	}
	if (envelope.error !== undefined || envelope.result === undefined) {
		throw new CliError({
			reason: "api_error",
			message: `Local Solana RPC ${method} failed: ${envelope.error?.message ?? "no result"}.`,
			data: { rpcUrl, method, code: envelope.error?.code ?? null },
		});
	}
	return envelope.result;
};

export const readSolanaSlot = (
	rpcUrl: string,
	opts: SolanaRpcOptions = {},
): Promise<bigint> =>
	solanaRpc<number>(
		rpcUrl,
		"getSlot",
		[{ commitment: "confirmed" }],
		opts,
	).then(BigInt);
