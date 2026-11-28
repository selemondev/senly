import { once } from "node:events";

import { reportCancel } from "../../core/abort";
import { CliError } from "../../core/errors";
import type { Output } from "../../core/output";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	type AnvilProcess,
	buildAnvilArgs,
	findAnvilBinary,
	missingAnvilError,
	prepareDevState,
	spawnAnvil,
} from "./anvil";
import { bootstrapLocalChain, type RpcFetcher, waitForAnvilReady } from "./rpc";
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
	readonly spawn?: (
		binary: string,
		args: readonly string[],
		cwd: string,
	) => AnvilProcess;
	readonly fetchFn?: RpcFetcher;
	readonly waitReadyMs?: number;
}

const parsePort = (raw: string | undefined): number => {
	if (raw === undefined) return ANVIL_DEFAULT_PORT;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > 65_535) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't use --port ${raw}.`,
			rows: [["Expected", "a TCP port between 1 and 65535"]],
			data: { option: "port", value: raw },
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
	const port = parsePort(input.port);
	const rpcUrl = `http://${urlHost}:${port}`;
	const paths = await prepareDevState(input.cwd, input.reset);
	const anvilArgs = buildAnvilArgs({
		host,
		port,
		stateFile: paths.file,
	});
	const child = (deps.spawn ?? spawnAnvil)(binary, anvilArgs, input.cwd);

	interface ChildExit {
		readonly code: number | null;
		readonly signal: NodeJS.Signals | null;
	}

	let exited = false;
	let stopping = false;
	const childClosed = new Promise<ChildExit>((resolve, reject) => {
		child.once("error", (error) => {
			exited = true;
			reject(
				new CliError({
					reason: "spawn_failed",
					message: `Failed to start anvil (${binary}).`,
					why: error instanceof Error ? error.message : String(error),
					data: { binary },
				}),
			);
		});
		child.once("close", (code, exitSignal) => {
			exited = true;
			resolve({ code, signal: exitSignal });
		});
	});
	childClosed.catch(() => {});

	const stopChild = () => {
		if (exited || stopping) return;
		stopping = true;
		child.kill("SIGINT");
	};
	const stopChildAndWait = async () => {
		stopChild();
		if (exited) return;
		const killTimer = setTimeout(() => {
			if (!exited) child.kill("SIGKILL");
		}, 1_500);
		killTimer.unref?.();
		try {
			await childClosed;
		} catch {
			return;
		} finally {
			clearTimeout(killTimer);
		}
	};
	const formatExitWhy = (): string | undefined => {
		const tail = child.stderrTail?.();
		return tail && tail !== "" ? tail : undefined;
	};
	const onAbort = () => stopChild();
	input.signal.addEventListener("abort", onAbort, { once: true });

	try {
		await Promise.race([
			waitForAnvilReady(rpcUrl, {
				timeoutMs: deps.waitReadyMs ?? 15_000,
				fetchFn: deps.fetchFn,
				signal: input.signal,
			}),
			childClosed.then(({ code, signal: exitSignal }) => {
				throw new CliError({
					reason: "spawn_failed",
					message: `anvil exited before becoming ready (${exitSignal ? `signal ${exitSignal}` : `exit ${code ?? 1}`}).`,
					why: formatExitWhy(),
					data: { code: code ?? 1, signal: exitSignal },
				});
			}),
		]);
		const bootstrapped = await bootstrapLocalChain(rpcUrl, {
			fetchFn: deps.fetchFn,
			signal: input.signal,
		});

		const envSnippet = [
			`SENLY_EVM_LOCAL_ADDRESS=${ANVIL_MERCHANT_ADDRESS}`,
			`SENLY_EVM_LOCAL_RPC_URLS=${rpcUrl}`,
		].join("\n");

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
		input.output.note(envSnippet, "Uncomment in .env");
		input.output.info("Local EVM chain running. Press Ctrl+C to stop.");
		reportCancel({ state: "Stopped the local EVM chain." });

		if (!exited && !input.signal.aborted) {
			const outcome = await Promise.race([
				childClosed.then((exit) => ({ kind: "exited" as const, exit })),
				once(input.signal, "abort").then(() => ({ kind: "aborted" as const })),
			]);
			if (outcome.kind === "aborted") {
				await stopChildAndWait();
			} else if (!input.signal.aborted) {
				const { code, signal: exitSignal } = outcome.exit;
				throw new CliError({
					reason: "spawn_failed",
					message: `anvil exited unexpectedly (${exitSignal ? `signal ${exitSignal}` : `exit ${code ?? 1}`}).`,
					why: formatExitWhy(),
					data: { code: code ?? 1, signal: exitSignal },
				});
			}
		} else if (input.signal.aborted) {
			await stopChildAndWait();
		}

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
		await stopChildAndWait();
		throw error;
	} finally {
		input.signal.removeEventListener("abort", onAbort);
	}
};

export default defineCommand({
	name: "dev",
	summary: "Run a local EVM chain and pay local attempts",
	group: "Test payments",
	options: {
		host: {
			type: "string",
			hint: "<HOST>",
			summary: `Host interface for anvil (default ${ANVIL_DEFAULT_HOST})`,
		},
		port: {
			type: "string",
			hint: "<PORT>",
			summary: `Port for anvil (default ${ANVIL_DEFAULT_PORT})`,
		},
		reset: {
			type: "boolean",
			summary: "Wipe saved .senly/dev chain state before starting anvil",
		},
	},
	examples: [
		"npx @senly/cli dev",
		"npx @senly/cli dev --reset",
		"npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
		"npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001",
	],
	notes: [
		"Runs anvil from PATH in the foreground; never downloads binaries, uses Docker, or writes .env.",
		"State persists in .senly/dev; pass --reset to start from a clean chain.",
	],
	commands: {
		fund: {
			summary: "Mint local test USDC to an EVM address",
			load: () => import("./fund").then((m) => m.default),
		},
		pay: {
			summary: "Send a local EVM test USDC transfer for a payment attempt",
			load: () => import("./pay").then((m) => m.default),
		},
	},
	result: t.object({
		rpcUrl: t.string("Local EVM RPC URL"),
		chainId: t.integer("EVM chain ID"),
		network: t.string("Network ID"),
		tokenAddress: t.string("Test USDC contract address"),
		merchantAddress: t.string("Default merchant receiving address"),
		buyerAccounts: t.array(t.string(), "Deterministic funded buyer accounts"),
		stateDir: t.string("Directory storing local chain state"),
		reset: t.boolean("Whether .senly/dev state was wiped before start"),
		installed: t.boolean("Whether test USDC was freshly installed"),
	}),
	run: async ({ options, cwd, output, signal }) => {
		const started = await runDevChain({
			cwd,
			host: options.host,
			port: options.port,
			reset: options.reset,
			output,
			signal,
		});
		return {
			json: { ...started },
		};
	},
});
