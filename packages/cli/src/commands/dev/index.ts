import {
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_NETWORK_SLUG,
	SOLANA_LOCAL_USDC_MINT,
} from "@senly/provider/dev-chains";

import { reportCancel } from "../../core/abort";
import { CliError } from "../../core/errors";
import type { Output } from "../../core/output";
import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	buildAnvilArgs,
	DEV_STATE_DIR,
	FOUNDRY_INSTALL_URL,
	findAnvilBinary,
	missingAnvilError,
	prepareDevState,
} from "./anvil";
import { type SpawnChain, spawnChainProcess, superviseChain } from "./process";
import { bootstrapLocalChain, type RpcFetcher, waitForAnvilReady } from "./rpc";
import {
	AGAVE_INSTALL_URL,
	bootstrapSolanaLocalChain,
	buildSolanaValidatorArgs,
	findSolanaValidatorBinary,
	missingSolanaValidatorError,
	prepareSolanaState,
	SOLANA_VALIDATOR_BINARY,
	waitForSolanaValidatorReady,
} from "./solana";
import {
	SOLANA_DEFAULT_RPC_PORT,
	SOLANA_LOCAL_BUYERS,
	SOLANA_LOCAL_MERCHANT_ADDRESS,
} from "./solana-accounts";
import {
	ANVIL_BUYER_ACCOUNTS,
	ANVIL_DEFAULT_HOST,
	ANVIL_DEFAULT_PORT,
	ANVIL_MERCHANT_ADDRESS,
	DEFAULT_FUND_USDC_BASE_UNITS,
	EVM_LOCAL_CHAIN_ID,
	EVM_LOCAL_NETWORK_ID,
	formatUsdcBaseUnits,
} from "./test-usdc";

export interface DevRunDeps {
	readonly findAnvil?: () => string | null;
	readonly spawn?: SpawnChain;
	readonly fetchFn?: RpcFetcher;
	readonly waitReadyMs?: number;
}

const parsePort = (
	option: string,
	raw: string | undefined,
	fallback: number,
): number => {
	if (raw === undefined) return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > 65_535) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't use --${option} ${raw}.`,
			rows: [["Expected", "a TCP port between 1 and 65535"]],
			data: { option, value: raw },
		});
	}
	return value;
};

export const runDevChain = async (
	input: {
		readonly cwd: string;
		readonly host?: string;
		readonly port?: string;
		readonly reset: boolean;
		readonly output: Output;
		readonly signal: AbortSignal;
	},
	deps: DevRunDeps = {},
): Promise<{
	readonly rpcUrl: string;
	readonly chainId: number;
	readonly network: string;
	readonly tokenAddress: string;
	readonly merchantAddress: string;
	readonly buyerAccounts: readonly string[];
	readonly stateDir: string;
	readonly reset: boolean;
	readonly installed: boolean;
}> => {
	const binary = (deps.findAnvil ?? (() => findAnvilBinary()))();
	if (binary === null) {
		throw missingAnvilError();
	}
	const host = input.host?.trim() || ANVIL_DEFAULT_HOST;
	const urlHost =
		host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
	const port = parsePort("port", input.port, ANVIL_DEFAULT_PORT);
	const rpcUrl = `http://${urlHost}:${port}`;
	const paths = await prepareDevState(input.cwd, input.reset);
	const anvilArgs = buildAnvilArgs({
		host,
		port,
		stateFile: paths.file,
	});
	const supervised = superviseChain({
		child: (deps.spawn ?? spawnChainProcess)(binary, anvilArgs, input.cwd),
		name: "anvil",
		binary,
		signal: input.signal,
	});

	try {
		await Promise.race([
			waitForAnvilReady(rpcUrl, {
				timeoutMs: deps.waitReadyMs ?? 15_000,
				fetchFn: deps.fetchFn,
				signal: input.signal,
			}),
			supervised.exitedBeforeReady,
		]);
		const bootstrapped = await bootstrapLocalChain(rpcUrl, {
			fetchFn: deps.fetchFn,
			signal: input.signal,
		});

		input.output.rows([
			["Network", `${EVM_LOCAL_NETWORK_ID} (chain ${EVM_LOCAL_CHAIN_ID})`],
			["RPC", rpcUrl],
			["Test USDC", bootstrapped.tokenAddress],
			["State", paths.dir],
			[
				"Funded buyers",
				`${ANVIL_BUYER_ACCOUNTS.length} accounts (${formatUsdcBaseUnits(DEFAULT_FUND_USDC_BASE_UNITS)} USDC each)`,
			],
		]);
		input.output.note(
			[
				`SENLY_EVM_LOCAL_ADDRESS=${ANVIL_MERCHANT_ADDRESS}`,
				`SENLY_EVM_LOCAL_RPC_URLS=${rpcUrl}`,
			].join("\n"),
			"Uncomment in .env",
		);
		input.output.info("Local EVM chain running. Press Ctrl+C to stop.");
		reportCancel({ state: "Stopped the local chains." });

		await supervised.runUntilStopped();

		return {
			rpcUrl,
			chainId: EVM_LOCAL_CHAIN_ID,
			network: EVM_LOCAL_NETWORK_ID,
			tokenAddress: bootstrapped.tokenAddress,
			merchantAddress: ANVIL_MERCHANT_ADDRESS,
			buyerAccounts: [...ANVIL_BUYER_ACCOUNTS],
			stateDir: paths.dir,
			reset: input.reset,
			installed: bootstrapped.installed,
		};
	} catch (error) {
		await supervised.stopAndWait();
		throw error;
	} finally {
		supervised.release();
	}
};

export interface SolanaRunDeps {
	readonly findValidator?: () => string | null;
	readonly spawn?: SpawnChain;
	readonly fetchFn?: RpcFetcher;
	readonly waitReadyMs?: number;
}

export interface SolanaChainStarted {
	readonly rpcUrl: string;
	readonly network: string;
	readonly mint: string;
	readonly merchantAddress: string;
	readonly buyerAccounts: readonly string[];
	readonly ledgerDir: string;
	readonly installed: boolean;
}

export const runSolanaChain = async (
	input: {
		readonly cwd: string;
		readonly host?: string;
		readonly port?: string;
		readonly reset: boolean;
		readonly output: Output;
		readonly signal: AbortSignal;
	},
	deps: SolanaRunDeps = {},
): Promise<SolanaChainStarted> => {
	const binary = (deps.findValidator ?? (() => findSolanaValidatorBinary()))();
	if (binary === null) {
		throw missingSolanaValidatorError();
	}
	const host = input.host?.trim() || ANVIL_DEFAULT_HOST;
	const urlHost =
		host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
	const port = parsePort("solana-port", input.port, SOLANA_DEFAULT_RPC_PORT);
	const rpcUrl = `http://${urlHost}:${port}`;
	const paths = await prepareSolanaState(input.cwd, DEV_STATE_DIR, input.reset);
	const supervised = superviseChain({
		child: (deps.spawn ?? spawnChainProcess)(
			binary,
			buildSolanaValidatorArgs({ host, port, paths }),
			input.cwd,
		),
		name: SOLANA_VALIDATOR_BINARY,
		binary,
		signal: input.signal,
	});
	const rpcOpts = { fetchFn: deps.fetchFn, signal: input.signal };

	try {
		await Promise.race([
			waitForSolanaValidatorReady(rpcUrl, {
				...rpcOpts,
				timeoutMs: deps.waitReadyMs ?? 60_000,
			}),
			supervised.exitedBeforeReady,
		]);
		const bootstrapped = await bootstrapSolanaLocalChain(rpcUrl, rpcOpts);
		const buyerAccounts = SOLANA_LOCAL_BUYERS.map((buyer) => buyer.address);

		input.output.rows([
			["Network", `${SOLANA_LOCAL_NETWORK_ID} (${SOLANA_LOCAL_NETWORK_SLUG})`],
			["RPC", rpcUrl],
			["Test USDC mint", SOLANA_LOCAL_USDC_MINT],
			["Receiving address", SOLANA_LOCAL_MERCHANT_ADDRESS],
			["State", paths.ledger],
			[
				"Funded buyers",
				`${buyerAccounts.join(", ")} (${formatUsdcBaseUnits(DEFAULT_FUND_USDC_BASE_UNITS)} USDC each)`,
			],
		]);
		input.output.note(
			[
				`SENLY_SOLANA_LOCAL_ADDRESS=${SOLANA_LOCAL_MERCHANT_ADDRESS}`,
				`SENLY_SOLANA_LOCAL_RPC_URLS=${rpcUrl}`,
			].join("\n"),
			"Uncomment in .env",
		);
		input.output.info("Local Solana chain running. Press Ctrl+C to stop.");
		reportCancel({ state: "Stopped the local chains." });

		await supervised.runUntilStopped();

		return {
			rpcUrl,
			network: SOLANA_LOCAL_NETWORK_ID,
			mint: SOLANA_LOCAL_USDC_MINT,
			merchantAddress: SOLANA_LOCAL_MERCHANT_ADDRESS,
			buyerAccounts,
			ledgerDir: paths.ledger,
			installed: bootstrapped.installed,
		};
	} catch (error) {
		await supervised.stopAndWait();
		throw error;
	} finally {
		supervised.release();
	}
};

const DEV_CHAINS = ["evm", "solana"] as const;
type DevChain = (typeof DEV_CHAINS)[number];

const parseOnly = (raw: string | undefined): readonly DevChain[] => {
	if (raw === undefined) return DEV_CHAINS;
	const chain = DEV_CHAINS.find((candidate) => candidate === raw.trim());
	if (chain === undefined) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't use --only ${raw}.`,
			rows: [["Expected", DEV_CHAINS.join(" or ")]],
			data: { option: "only", value: raw },
		});
	}
	return [chain];
};

export const runDev = async (
	input: {
		readonly cwd: string;
		readonly host?: string;
		readonly port?: string;
		readonly solanaPort?: string;
		readonly only?: string;
		readonly reset: boolean;
		readonly output: Output;
		readonly signal: AbortSignal;
	},
	deps: { readonly evm?: DevRunDeps; readonly solana?: SolanaRunDeps } = {},
): Promise<{
	readonly evm: Awaited<ReturnType<typeof runDevChain>> | null;
	readonly solana: SolanaChainStarted | null;
}> => {
	const chains = parseOnly(input.only);
	const findAnvil = deps.evm?.findAnvil ?? (() => findAnvilBinary());
	const findValidator =
		deps.solana?.findValidator ?? (() => findSolanaValidatorBinary());
	const missing = new Map<DevChain, CliError>();
	if (chains.includes("evm") && findAnvil() === null) {
		missing.set("evm", missingAnvilError());
	}
	if (chains.includes("solana") && findValidator() === null) {
		missing.set("solana", missingSolanaValidatorError());
	}
	const startable = chains.filter((chain) => !missing.has(chain));
	if (startable.length === 0) {
		const errors = [...missing.values()];
		if (errors.length === 1) throw errors[0]!;
		throw new CliError({
			reason: "command_not_found",
			message: `Couldn't find anvil or ${SOLANA_VALIDATOR_BINARY} on PATH.`,
			rows: [
				["anvil", FOUNDRY_INSTALL_URL],
				[SOLANA_VALIDATOR_BINARY, AGAVE_INSTALL_URL],
			],
			fix: {
				text: "Install Foundry or the Agave CLI so one of them is on PATH, then run:",
				command: cli("dev"),
			},
			data: {
				binaries: ["anvil", SOLANA_VALIDATOR_BINARY],
				installUrls: [FOUNDRY_INSTALL_URL, AGAVE_INSTALL_URL],
			},
		});
	}
	for (const error of missing.values()) {
		input.output.warn(
			`${error.message} Install: ${String(error.data?.installUrl ?? "")}. The other chain still starts.`,
		);
	}

	const controller = new AbortController();
	const stopAll = () => controller.abort();
	input.signal.addEventListener("abort", stopAll, { once: true });
	const shared = { ...input, signal: controller.signal };
	let firstFailure: Error | null = null;
	const stopOthersOnFailure = <T>(run: Promise<T>): Promise<T> =>
		run.catch((error: Error) => {
			firstFailure ??= error;
			stopAll();
			throw error;
		});
	try {
		const [evm, solana] = await Promise.allSettled([
			startable.includes("evm")
				? stopOthersOnFailure(runDevChain(shared, { ...deps.evm, findAnvil }))
				: Promise.resolve(null),
			startable.includes("solana")
				? stopOthersOnFailure(
						runSolanaChain(
							{ ...shared, port: input.solanaPort },
							{ ...deps.solana, findValidator },
						),
					)
				: Promise.resolve(null),
		]);
		if (firstFailure !== null) throw firstFailure;
		if (evm.status === "rejected") throw evm.reason;
		if (solana.status === "rejected") throw solana.reason;
		return { evm: evm.value, solana: solana.value };
	} finally {
		input.signal.removeEventListener("abort", stopAll);
	}
};

const evmResult = t.object({
	rpcUrl: t.string("Local EVM RPC URL"),
	chainId: t.integer("EVM chain ID"),
	network: t.string("Network ID"),
	tokenAddress: t.string("Test USDC contract address"),
	merchantAddress: t.string("Default merchant receiving address"),
	buyerAccounts: t.array(t.string(), "Deterministic funded buyer accounts"),
	stateDir: t.string("Directory storing local chain state"),
	reset: t.boolean("Whether .senly/dev state was wiped before start"),
	installed: t.boolean("Whether test USDC was freshly installed"),
});

const solanaResult = t.object({
	rpcUrl: t.string("Local Solana RPC URL"),
	network: t.string("Network ID"),
	mint: t.string("Test USDC mint address"),
	merchantAddress: t.string("Default merchant receiving address"),
	buyerAccounts: t.array(t.string(), "Deterministic funded buyer accounts"),
	ledgerDir: t.string("Directory storing the validator ledger"),
	installed: t.boolean("Whether buyers were freshly funded"),
});

export default defineCommand({
	name: "dev",
	summary: "Run local EVM and Solana chains and pay local attempts",
	group: "Test payments",
	options: {
		host: {
			type: "string",
			hint: "<HOST>",
			summary: `Host interface for both chains (default ${ANVIL_DEFAULT_HOST})`,
		},
		port: {
			type: "string",
			hint: "<PORT>",
			summary: `Port for anvil (default ${ANVIL_DEFAULT_PORT})`,
		},
		"solana-port": {
			type: "string",
			hint: "<PORT>",
			summary: `RPC port for ${SOLANA_VALIDATOR_BINARY} (default ${SOLANA_DEFAULT_RPC_PORT})`,
		},
		only: {
			type: "string",
			hint: "<CHAIN>",
			summary: "Start only one chain: evm or solana",
		},
		reset: {
			type: "boolean",
			summary: "Wipe saved .senly/dev chain state before starting",
		},
	},
	examples: [
		"npx @senly/cli dev",
		"npx @senly/cli dev --only solana",
		"npx @senly/cli dev --reset",
		"npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
		"npx @senly/cli dev fund 6gb8RfLNmBn3dqKPJYS1mAFhgzVmsJLkTXXgGKH4n5aD",
		"npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001",
	],
	notes: [
		`Runs anvil and ${SOLANA_VALIDATOR_BINARY} from PATH in the foreground; never downloads binaries, uses Docker, or writes .env.`,
		"A missing binary skips its chain with its install page; the other chain still starts.",
		"State persists in .senly/dev; pass --reset to start from clean chains.",
	],
	commands: {
		fund: {
			summary: "Mint local test USDC to an EVM or Solana address",
			load: () => import("./fund").then((m) => m.default),
		},
		pay: {
			summary: "Send a local test USDC transfer for a payment attempt",
			load: () => import("./pay").then((m) => m.default),
		},
	},
	result: t.object({
		evm: t.nullable(evmResult),
		solana: t.nullable(solanaResult),
	}),
	run: async ({ options, cwd, output, signal }) => {
		const started = await runDev({
			cwd,
			host: options.host,
			port: options.port,
			solanaPort: options["solana-port"],
			only: options.only,
			reset: options.reset,
			output,
			signal,
		});
		return {
			json: { ...started },
		};
	},
});
