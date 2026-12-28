import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
	SOLANA_LOCAL_MINT_AUTHORITY_SECRET,
	SOLANA_LOCAL_MINT_DECIMALS,
	SOLANA_LOCAL_USDC_MINT,
	solanaMintAccountFile,
} from "@senly/provider/dev-chains";
import {
	findAssociatedTokenPda,
	getCreateAssociatedTokenIdempotentInstructionAsync,
	getMintToCheckedInstruction,
	getTransferCheckedInstruction,
	TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
	AccountRole,
	type Address,
	address,
	type Blockhash,
	appendTransactionMessageInstructions,
	createKeyPairSignerFromPrivateKeyBytes,
	createTransactionMessage,
	getBase64EncodedWireTransaction,
	getSignatureFromTransaction,
	type Instruction,
	isAddress,
	type KeyPairSigner,
	pipe,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	signTransactionMessageWithSigners,
} from "@solana/kit";

import { CliError } from "../../core/errors";
import { readProjectEnv } from "../../core/project";
import { cli } from "../../core/runner";
import { findBinaryOnPath } from "./process";
import { parseHttpRpcUrls } from "./rpc";
import {
	SOLANA_DEFAULT_RPC_URL,
	SOLANA_LOCAL_BUYERS,
	SOLANA_LOCAL_MERCHANT_ADDRESS,
} from "./solana-accounts";
import {
	type RpcContext,
	solanaRpc,
	type SolanaRpcOptions,
} from "./solana-rpc";
import { DEFAULT_FUND_USDC_BASE_UNITS } from "./test-usdc";

export const AGAVE_INSTALL_URL = "https://docs.anza.xyz/cli/install";
export const AGAVE_INSTALL_COMMAND =
	'sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"';

export const SOLANA_VALIDATOR_BINARY = "solana-test-validator";
export const SOLANA_LEDGER_DIR = "solana-ledger";
export const SOLANA_MINT_FILE = "solana-usdc-mint.json";

const LAMPORTS_PER_SOL = 1_000_000_000n;
const MIN_FEE_PAYER_LAMPORTS = LAMPORTS_PER_SOL;
const AIRDROP_LAMPORTS = 10n * LAMPORTS_PER_SOL;

export const isSolanaAddress = (value: string): boolean =>
	isAddress(value.trim());

export const findSolanaValidatorBinary = (
	envPath: string | undefined = process.env.PATH,
	platform: NodeJS.Platform = process.platform,
): string | null =>
	findBinaryOnPath(SOLANA_VALIDATOR_BINARY, envPath, platform);

export const missingSolanaValidatorError = (): CliError =>
	new CliError({
		reason: "command_not_found",
		message: `Couldn't find ${SOLANA_VALIDATOR_BINARY} on PATH.`,
		rows: [
			["Binary", `${SOLANA_VALIDATOR_BINARY} (from the Agave CLI)`],
			["Install", AGAVE_INSTALL_URL],
			["Command", AGAVE_INSTALL_COMMAND],
		],
		fix: {
			text: `Install the Agave CLI (${AGAVE_INSTALL_URL}) so ${SOLANA_VALIDATOR_BINARY} is on PATH, then run:`,
			command: cli("dev", "--only", "solana"),
		},
		data: { binary: SOLANA_VALIDATOR_BINARY, installUrl: AGAVE_INSTALL_URL },
	});

export interface SolanaStatePaths {
	readonly ledger: string;
	readonly mintFile: string;
}

export const prepareSolanaState = async (
	cwd: string,
	stateDir: string,
	reset: boolean,
): Promise<SolanaStatePaths> => {
	const dir = join(cwd, stateDir);
	const paths = {
		ledger: join(dir, SOLANA_LEDGER_DIR),
		mintFile: join(dir, SOLANA_MINT_FILE),
	};
	if (reset) await rm(paths.ledger, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	await writeFile(paths.mintFile, JSON.stringify(solanaMintAccountFile()));
	return paths;
};

export const buildSolanaValidatorArgs = (input: {
	readonly host: string;
	readonly port: number;
	readonly paths: SolanaStatePaths;
}): string[] => [
	"--ledger",
	input.paths.ledger,
	"--bind-address",
	input.host,
	"--rpc-port",
	String(input.port),
	"--faucet-port",
	String(input.port + 2),
	"--gossip-port",
	String(input.port + 3),
	"--dynamic-port-range",
	`${input.port + 4}-${input.port + 40}`,
	"--account",
	SOLANA_LOCAL_USDC_MINT,
	input.paths.mintFile,
	"--quiet",
];

interface SignatureStatus {
	readonly slot: number;
	readonly confirmationStatus: "processed" | "confirmed" | "finalized" | null;
	readonly err: object | null;
}

interface ParsedTokenAccount {
	readonly data: {
		readonly parsed: {
			readonly info: { readonly tokenAmount: { readonly amount: string } };
		};
	};
}

export const waitForSolanaValidatorReady = async (
	rpcUrl: string,
	opts: SolanaRpcOptions & {
		readonly timeoutMs?: number;
		readonly intervalMs?: number;
	} = {},
): Promise<void> => {
	const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
	let lastError: Error | undefined;
	while (Date.now() < deadline) {
		if (opts.signal?.aborted) {
			throw new CliError({
				reason: "canceled",
				message: "Canceled before the local Solana chain became ready.",
			});
		}
		try {
			if ((await solanaRpc<string>(rpcUrl, "getHealth", [], opts)) === "ok")
				return;
		} catch (error) {
			if (error instanceof Error) lastError = error;
		}
		await sleep(opts.intervalMs ?? 250, undefined, {
			signal: opts.signal,
		}).catch(() => {});
	}
	throw new CliError({
		reason: "network_error",
		message: `Timed out waiting for ${SOLANA_VALIDATOR_BINARY} at ${rpcUrl}.`,
		why: lastError?.message,
		data: { rpcUrl },
	});
};

export const solanaSigner = (secretHex: string): Promise<KeyPairSigner> =>
	createKeyPairSignerFromPrivateKeyBytes(
		Uint8Array.from(Buffer.from(secretHex, "hex")),
	);

export const associatedTokenAccount = async (owner: string): Promise<Address> =>
	(
		await findAssociatedTokenPda({
			owner: address(owner),
			mint: address(SOLANA_LOCAL_USDC_MINT),
			tokenProgram: TOKEN_PROGRAM_ADDRESS,
		})
	)[0];

type Commitment = "confirmed" | "finalized";

const waitForSignature = async (
	rpcUrl: string,
	signature: string,
	opts: SolanaRpcOptions,
	commitment: Commitment = "confirmed",
): Promise<bigint> => {
	for (let attempt = 0; attempt < 240; attempt += 1) {
		const { value } = await solanaRpc<
			RpcContext<readonly (SignatureStatus | null)[]>
		>(
			rpcUrl,
			"getSignatureStatuses",
			[[signature], { searchTransactionHistory: true }],
			opts,
		);
		const status = value[0] ?? null;
		if (
			status?.confirmationStatus === "finalized" ||
			(commitment === "confirmed" && status?.confirmationStatus === "confirmed")
		) {
			if (status.err !== null) {
				throw new CliError({
					reason: "api_error",
					message: `Local Solana transaction ${signature} failed.`,
					why: JSON.stringify(status.err),
					data: { rpcUrl, signature },
				});
			}
			return BigInt(status.slot);
		}
		await sleep(250, undefined, { signal: opts.signal });
	}
	throw new CliError({
		reason: "network_error",
		message: `Local Solana transaction ${signature} never confirmed.`,
		data: { rpcUrl, signature },
	});
};

export const sendSolanaInstructions = async (
	rpcUrl: string,
	payer: KeyPairSigner,
	instructions: readonly Instruction[],
	opts: SolanaRpcOptions = {},
	commitment: Commitment = "confirmed",
): Promise<{ readonly signature: string; readonly slot: bigint }> => {
	const { value: latest } = await solanaRpc<
		RpcContext<{
			readonly blockhash: Blockhash;
			readonly lastValidBlockHeight: number;
		}>
	>(rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }], opts);
	const message = pipe(
		createTransactionMessage({ version: 0 }),
		(m) => setTransactionMessageFeePayerSigner(payer, m),
		(m) =>
			setTransactionMessageLifetimeUsingBlockhash(
				{
					blockhash: latest.blockhash,
					lastValidBlockHeight: BigInt(latest.lastValidBlockHeight),
				},
				m,
			),
		(m) => appendTransactionMessageInstructions(instructions, m),
	);
	const signed = await signTransactionMessageWithSigners(message);
	const signature = getSignatureFromTransaction(signed);
	await solanaRpc<string>(
		rpcUrl,
		"sendTransaction",
		[
			getBase64EncodedWireTransaction(signed),
			{ encoding: "base64", preflightCommitment: "confirmed" },
		],
		opts,
	);
	return {
		signature,
		slot: await waitForSignature(rpcUrl, signature, opts, commitment),
	};
};

const ensureLamports = async (
	rpcUrl: string,
	owner: string,
	opts: SolanaRpcOptions,
): Promise<void> => {
	const { value: balance } = await solanaRpc<RpcContext<number>>(
		rpcUrl,
		"getBalance",
		[owner, { commitment: "confirmed" }],
		opts,
	);
	if (BigInt(balance) >= MIN_FEE_PAYER_LAMPORTS) return;
	const signature = await solanaRpc<string>(
		rpcUrl,
		"requestAirdrop",
		[owner, Number(AIRDROP_LAMPORTS), { commitment: "confirmed" }],
		opts,
	);
	await waitForSignature(rpcUrl, signature, opts);
};

export const readSolanaTokenBalance = async (
	rpcUrl: string,
	owner: string,
	opts: SolanaRpcOptions = {},
): Promise<bigint | null> => {
	const { value: account } = await solanaRpc<
		RpcContext<ParsedTokenAccount | null>
	>(
		rpcUrl,
		"getAccountInfo",
		[
			await associatedTokenAccount(owner),
			{ commitment: "confirmed", encoding: "jsonParsed" },
		],
		opts,
	);
	return account === null
		? null
		: BigInt(account.data.parsed.info.tokenAmount.amount);
};

const mintInstructions = async (
	authority: KeyPairSigner,
	owner: string,
	amount: bigint,
): Promise<Instruction[]> => [
	await getCreateAssociatedTokenIdempotentInstructionAsync({
		payer: authority,
		owner: address(owner),
		mint: address(SOLANA_LOCAL_USDC_MINT),
	}),
	getMintToCheckedInstruction({
		mint: address(SOLANA_LOCAL_USDC_MINT),
		token: await associatedTokenAccount(owner),
		mintAuthority: authority,
		amount,
		decimals: SOLANA_LOCAL_MINT_DECIMALS,
	}),
];

export const bootstrapSolanaLocalChain = async (
	rpcUrl: string,
	opts: SolanaRpcOptions = {},
): Promise<{ readonly installed: boolean }> => {
	const { value: mint } = await solanaRpc<RpcContext<object | null>>(
		rpcUrl,
		"getAccountInfo",
		[SOLANA_LOCAL_USDC_MINT, { commitment: "confirmed", encoding: "base64" }],
		opts,
	);
	if (mint === null) {
		throw new CliError({
			reason: "api_error",
			message: `The local Solana ledger has no test USDC mint at ${SOLANA_LOCAL_USDC_MINT}.`,
			fix: {
				text: "Start from a clean ledger with:",
				command: cli("dev", "--only", "solana", "--reset"),
			},
			data: { rpcUrl, mint: SOLANA_LOCAL_USDC_MINT },
		});
	}
	const authority = await solanaSigner(SOLANA_LOCAL_MINT_AUTHORITY_SECRET);
	await ensureLamports(rpcUrl, authority.address, opts);
	for (const buyer of SOLANA_LOCAL_BUYERS) {
		await ensureLamports(rpcUrl, buyer.address, opts);
	}
	const firstBuyer = SOLANA_LOCAL_BUYERS[0].address;
	if ((await readSolanaTokenBalance(rpcUrl, firstBuyer, opts)) !== null) {
		return { installed: false };
	}
	const instructions: Instruction[] = [
		await getCreateAssociatedTokenIdempotentInstructionAsync({
			payer: authority,
			owner: address(SOLANA_LOCAL_MERCHANT_ADDRESS),
			mint: address(SOLANA_LOCAL_USDC_MINT),
		}),
	];
	for (const buyer of SOLANA_LOCAL_BUYERS) {
		instructions.push(
			...(await mintInstructions(
				authority,
				buyer.address,
				DEFAULT_FUND_USDC_BASE_UNITS,
			)),
		);
	}
	await sendSolanaInstructions(
		rpcUrl,
		authority,
		instructions,
		opts,
		"finalized",
	);
	return { installed: true };
};

export const mintSolanaTestUsdc = async (
	rpcUrl: string,
	input: { readonly to: string; readonly amountBaseUnits: bigint },
	opts: SolanaRpcOptions = {},
): Promise<{
	readonly signature: string;
	readonly balanceBaseUnits: bigint;
}> => {
	const authority = await solanaSigner(SOLANA_LOCAL_MINT_AUTHORITY_SECRET);
	await ensureLamports(rpcUrl, authority.address, opts);
	const { signature } = await sendSolanaInstructions(
		rpcUrl,
		authority,
		await mintInstructions(authority, input.to, input.amountBaseUnits),
		opts,
	);
	return {
		signature,
		balanceBaseUnits:
			(await readSolanaTokenBalance(rpcUrl, input.to, opts)) ?? 0n,
	};
};

export const sendSolanaTestUsdcTransfer = async (
	rpcUrl: string,
	input: {
		readonly fromSecret: string;
		readonly to: string;
		readonly amountBaseUnits: bigint;
		readonly reference: string | null;
	},
	opts: SolanaRpcOptions = {},
): Promise<{ readonly signature: string; readonly slot: bigint }> => {
	const from = await solanaSigner(input.fromSecret);
	await ensureLamports(rpcUrl, from.address, opts);
	const transfer = getTransferCheckedInstruction({
		source: await associatedTokenAccount(from.address),
		mint: address(SOLANA_LOCAL_USDC_MINT),
		destination: await associatedTokenAccount(input.to),
		authority: from,
		amount: input.amountBaseUnits,
		decimals: SOLANA_LOCAL_MINT_DECIMALS,
	});
	const withReference: Instruction =
		input.reference === null
			? transfer
			: {
					...transfer,
					accounts: [
						...transfer.accounts,
						{ address: address(input.reference), role: AccountRole.READONLY },
					],
				};
	return sendSolanaInstructions(
		rpcUrl,
		from,
		[
			await getCreateAssociatedTokenIdempotentInstructionAsync({
				payer: from,
				owner: address(input.to),
				mint: address(SOLANA_LOCAL_USDC_MINT),
			}),
			withReference,
		],
		opts,
	);
};

export const resolveSolanaRpcUrl = async (
	cwd: string,
	explicit?: string,
): Promise<string> => {
	const candidate = explicit?.trim();
	if (candidate) {
		const urls = parseHttpRpcUrls(candidate);
		if (urls[0] !== undefined) return urls[0];
		throw new CliError({
			reason: "invalid_url",
			message: `Can't use ${candidate} as the local Solana RPC URL.`,
			rows: [
				[
					"Expected",
					`an http:// or https:// URL such as ${SOLANA_DEFAULT_RPC_URL}`,
				],
			],
			data: { url: candidate },
		});
	}
	const fromProcess = process.env.SENLY_SOLANA_LOCAL_RPC_URLS?.trim();
	if (fromProcess) {
		const urls = parseHttpRpcUrls(fromProcess);
		if (urls[0] !== undefined) return urls[0];
	}
	const projectEnv = await readProjectEnv(cwd);
	const fromEnvFile = projectEnv.values.SENLY_SOLANA_LOCAL_RPC_URLS?.trim();
	if (fromEnvFile) {
		const urls = parseHttpRpcUrls(fromEnvFile);
		if (urls[0] !== undefined) return urls[0];
	}
	return SOLANA_DEFAULT_RPC_URL;
};
