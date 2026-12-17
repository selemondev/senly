import { spawn, spawnSync } from "node:child_process";

import { chainNodesRequired, chainNodeUnavailable } from "../chain-nodes";
import { isDockerAvailable, startTestContainer } from "../docker-container";

export const FOUNDRY_IMAGE = "ghcr.io/foundry-rs/foundry:latest";

/** Runtime bytecode implementing ERC-20 transfer, decimals (6), paused (false), blacklist (false), and basisPointsRate (0). */
export const MINIMAL_ERC20_RUNTIME_BYTECODE =
	"0x60003560e01c8063a9059cbb146046578063313ce5671460815780635c975abb14608c578063fe575a8714608c578063e47d606014608c578063dd644f7214608c57600080fd5b602435600052600435337fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef60206000a3600160005260206000f35b600660005260206000f35b600060005260206000f3";

export const ANVIL_DEFAULT_SENDER =
	"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

export const ANVIL_DEFAULT_RECIPIENT =
	"0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const anvilOnPath = (): boolean =>
	spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0;

export const anvilUnavailableReason = (): string | null => {
	if (anvilOnPath()) return null;
	if (chainNodesRequired()) return chainNodeUnavailable("anvil is not on PATH");
	return isDockerAvailable() ? null : "Neither anvil nor Docker is available";
};

interface AnvilNode {
	readonly rpcUrl: string;
	stop(): void;
}

const ANVIL_LISTENING = /Listening on ([^\s]+):(\d+)/;

const startLocalAnvil = async (args: readonly string[]): Promise<AnvilNode> => {
	const child = spawn(
		"anvil",
		["--host", "127.0.0.1", "--port", "0", ...args],
		{
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	const listening = Promise.withResolvers<string>();
	let banner: string | null = "";
	child.stdout.on("data", (chunk: Buffer) => {
		if (banner === null) return;
		banner += chunk.toString("utf8");
		const match = ANVIL_LISTENING.exec(banner);
		if (match === null) return;
		banner = null;
		listening.resolve(`http://${match[1]}:${match[2]}`);
	});
	child.once("error", listening.reject);
	child.once("exit", (code) =>
		listening.reject(
			new Error(`anvil exited with code ${code} before listening`),
		),
	);
	const rpcUrl = await listening.promise.catch((error: Error) => {
		child.kill("SIGKILL");
		throw error;
	});
	return { rpcUrl, stop: () => child.kill("SIGKILL") };
};

const startDockerAnvil = (args: readonly string[]): AnvilNode => {
	const container = startTestContainer({
		prefix: "senly-test-anvil",
		image: FOUNDRY_IMAGE,
		containerPort: 8545,
		command: [`anvil --host 0.0.0.0 --port 8545 ${args.join(" ")}`],
	});
	return {
		rpcUrl: `http://${container.host}:${container.port}`,
		stop: container.remove,
	};
};

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

const encodeTransferCalldata = (to: string, amount: bigint): string => {
	const paddedTo = to.slice(2).toLowerCase().padStart(64, "0");
	const paddedAmount = amount.toString(16).padStart(64, "0");
	return `0xa9059cbb${paddedTo}${paddedAmount}`;
};

export interface AnvilHarness {
	readonly rpcUrl: string;
	readonly chainId: number;
	rpc<T = unknown>(method: string, params?: readonly unknown[]): Promise<T>;
	deployMinimalErc20(address: string): Promise<void>;
	sendErc20Transfer(input: {
		readonly token: string;
		readonly from?: string;
		readonly to: string;
		readonly amount: bigint;
	}): Promise<string>;
	sendRevertingCall(input: {
		readonly token: string;
		readonly from?: string;
	}): Promise<string>;
	mine(blocks?: number): Promise<void>;
	blockNumber(tag: "latest" | "finalized"): Promise<bigint>;
	teardown(): Promise<void>;
}

export const createAnvilHarness = async (options?: {
	readonly chainId?: number;
	readonly slotsInAnEpoch?: number;
}): Promise<AnvilHarness> => {
	const chainId = options?.chainId ?? 8453;
	const slotsInAnEpoch = options?.slotsInAnEpoch ?? 1;
	const args = [
		"--chain-id",
		String(chainId),
		"--slots-in-an-epoch",
		String(slotsInAnEpoch),
	];
	const node = anvilOnPath()
		? await startLocalAnvil(args)
		: startDockerAnvil(args);
	const { rpcUrl } = node;

	let requestId = 0;
	const rpc = async <T = unknown>(
		method: string,
		params: readonly unknown[] = [],
	): Promise<T> => {
		requestId += 1;
		const response = await fetch(rpcUrl, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
		});
		// SAFETY: Anvil JSON-RPC responses follow the JSON-RPC 2.0 envelope { result?, error? }.
		const payload = (await response.json()) as {
			result?: T;
			error?: { code: number; message: string };
		};
		if (payload.error !== undefined) {
			throw new Error(
				`Anvil RPC ${method} failed (${payload.error.code}): ${payload.error.message}`,
			);
		}
		// SAFETY: JSON-RPC 2.0 responses without an error field carry the requested result value.
		return payload.result as T;
	};

	const deadline = Date.now() + 30_000;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			await rpc("eth_chainId");
			lastError = undefined;
			break;
		} catch (error) {
			lastError = error;
			await sleep(100);
		}
	}
	if (lastError !== undefined) {
		node.stop();
		throw new Error(`Anvil did not become ready: ${String(lastError)}`);
	}

	return {
		rpcUrl,
		chainId,
		rpc,
		deployMinimalErc20: async (address) => {
			await rpc("anvil_setCode", [address, MINIMAL_ERC20_RUNTIME_BYTECODE]);
		},
		sendErc20Transfer: async ({ token, from, to, amount }) => {
			const txHash = await rpc<string>("eth_sendTransaction", [
				{
					from: from ?? ANVIL_DEFAULT_SENDER,
					to: token,
					data: encodeTransferCalldata(to, amount),
					gas: "0x30000",
				},
			]);
			return txHash.toLowerCase();
		},
		sendRevertingCall: async ({ token, from }) => {
			const txHash = await rpc<string>("eth_sendTransaction", [
				{
					from: from ?? ANVIL_DEFAULT_SENDER,
					to: token,
					data: "0xdeadbeef",
					gas: "0x30000",
				},
			]);
			return txHash.toLowerCase();
		},
		mine: async (blocks = 1) => {
			await rpc("anvil_mine", [`0x${blocks.toString(16)}`]);
		},
		blockNumber: async (tag) => {
			const block = await rpc<{ number: string }>("eth_getBlockByNumber", [
				tag,
				false,
			]);
			return BigInt(block.number);
		},
		teardown: async () => {
			node.stop();
		},
	};
};
