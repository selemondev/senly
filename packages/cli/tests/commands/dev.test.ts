import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describeProviders } from "@senly/core";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	findAnvilBinary,
	FOUNDRY_INSTALL_URL,
} from "../../src/commands/dev/anvil";
import { runDevFund } from "../../src/commands/dev/fund";
import { runDevChain } from "../../src/commands/dev/index";
import { runDevPay } from "../../src/commands/dev/pay";
import type { ChainProcess } from "../../src/commands/dev/process";
import {
	ANVIL_BUYER_ACCOUNTS,
	ANVIL_MERCHANT_ADDRESS,
	DEFAULT_FUND_USDC_BASE_UNITS,
	EVM_LOCAL_CHAIN_ID,
	EVM_LOCAL_NETWORK_ID,
	EVM_LOCAL_USDC_ADDRESS,
	encodeMintCalldata,
	encodeTransferCalldata,
	parseBaseUnits,
	parseUsdcAmountToBaseUnits,
	TEST_USDC_RUNTIME_BYTECODE,
} from "../../src/commands/dev/test-usdc";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";
import { runMain } from "../support/cli";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-dev-"));
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

interface RecordedRpcTxParam {
	to?: string;
	data?: string;
}

interface RecordedRpcRequest {
	id: number;
	method: string;
	params: readonly (string | RecordedRpcTxParam)[];
}

const parseRpcRequest = (init?: RequestInit): RecordedRpcRequest => {
	// SAFETY: JSON-RPC test requests produced by rpcCall always serialize `{ id, method, params }`.
	return JSON.parse(String(init?.body ?? "{}")) as RecordedRpcRequest;
};

const firstTxParam = (
	params: readonly (string | RecordedRpcTxParam)[] | undefined,
): RecordedRpcTxParam => {
	const first = params?.[0];
	if (first instanceof Object) {
		return first;
	}
	return {};
};

class FakeAnvilChild extends EventEmitter implements ChainProcess {
	readonly pid = 42_424;
	killedSignals: (NodeJS.Signals | number)[] = [];
	stderrMessage = "";

	kill(signal?: NodeJS.Signals | number): boolean {
		this.killedSignals.push(signal ?? "SIGTERM");
		queueMicrotask(() => this.emit("close", 0, null));
		return true;
	}

	stderrTail(): string {
		return this.stderrMessage;
	}
}

describe("senly dev", () => {
	it("names anvil and its Foundry install page and exits non-zero when anvil is not on PATH", async () => {
		const localCatalogNetwork = describeProviders(PROVIDER_CATALOG)
			.flatMap((provider) => provider.networks)
			.find((network) => network.local === true);
		expect(localCatalogNetwork).toMatchObject({
			id: EVM_LOCAL_NETWORK_ID,
			slug: "evm_local",
			local: true,
		});
		expect(findAnvilBinary(dir)).toBeNull();
		vi.stubEnv("PATH", dir);
		const result = await runMain(["dev", "--cwd", dir, "--only", "evm"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("anvil");
		expect(result.stderr).toContain(FOUNDRY_INSTALL_URL);
		await expect(readFile(join(dir, ".env"), "utf8")).rejects.toThrow();
	});

	it("starts anvil with .senly/dev state, installs test USDC, mints 1,000 USDC to each buyer, wipes state on --reset, and writes no .env", async () => {
		const staleFile = join(dir, ".senly", "dev", "anvil-state.json");
		await mkdir(join(dir, ".senly", "dev"), { recursive: true });
		await writeFile(staleFile, "old");

		const rpcCalls: {
			method: string;
			params: readonly (string | RecordedRpcTxParam)[];
		}[] = [];
		const fetchFn = async (_url: string, init?: RequestInit) => {
			const payload = parseRpcRequest(init);
			rpcCalls.push({ method: payload.method, params: payload.params });
			if (payload.method === "eth_chainId") {
				return Response.json({
					jsonrpc: "2.0",
					id: payload.id,
					result: `0x${EVM_LOCAL_CHAIN_ID.toString(16)}`,
				});
			}
			if (payload.method === "eth_getCode") {
				return Response.json({ jsonrpc: "2.0", id: payload.id, result: "0x" });
			}
			if (payload.method === "eth_sendTransaction") {
				return Response.json({
					jsonrpc: "2.0",
					id: payload.id,
					result: `0x${"11".repeat(32)}`,
				});
			}
			if (payload.method === "eth_getTransactionReceipt") {
				return Response.json({
					jsonrpc: "2.0",
					id: payload.id,
					result: { status: "0x1", blockNumber: "0x3" },
				});
			}
			return Response.json({ jsonrpc: "2.0", id: payload.id, result: null });
		};

		let spawnedArgs: readonly string[] = [];
		const child = new FakeAnvilChild();
		const controller = new AbortController();
		const stderrChunks: string[] = [];
		const stderrSpy = vi
			.spyOn(process.stderr, "write")
			.mockImplementation((chunk) => {
				const text = String(chunk);
				stderrChunks.push(text);
				if (text.includes("Local EVM chain running")) {
					controller.abort();
				}
				return true;
			});
		const mode = detectMode({
			json: false,
			nonInteractive: true,
			color: false,
			debug: false,
		});
		const output = createOutput(mode);

		let started: Awaited<ReturnType<typeof runDevChain>>;
		try {
			started = await runDevChain(
				{
					cwd: dir,
					reset: true,
					output,
					signal: controller.signal,
				},
				{
					findAnvil: () => "/usr/local/bin/anvil",
					spawn: (_binary, args) => {
						spawnedArgs = args;
						return child;
					},
					fetchFn,
				},
			);
		} finally {
			stderrSpy.mockRestore();
		}

		await expect(readFile(staleFile, "utf8")).rejects.toThrow();
		await expect(readFile(join(dir, ".env"), "utf8")).rejects.toThrow();
		expect(spawnedArgs).toContain("--chain-id");
		expect(spawnedArgs).toContain(String(EVM_LOCAL_CHAIN_ID));
		expect(spawnedArgs).toContain("--state");
		expect(spawnedArgs).toContain(
			join(dir, ".senly", "dev", "anvil-state.json"),
		);
		expect(started.installed).toBe(true);
		expect(started.tokenAddress).toBe(EVM_LOCAL_USDC_ADDRESS);

		const setCode = rpcCalls.find((call) => call.method === "anvil_setCode");
		expect(setCode?.params).toEqual([
			EVM_LOCAL_USDC_ADDRESS,
			TEST_USDC_RUNTIME_BYTECODE,
		]);

		const mintTxs = rpcCalls.filter(
			(call) => call.method === "eth_sendTransaction",
		);
		expect(mintTxs).toHaveLength(ANVIL_BUYER_ACCOUNTS.length);
		for (let i = 0; i < ANVIL_BUYER_ACCOUNTS.length; i += 1) {
			const txParam = firstTxParam(mintTxs[i]?.params);
			expect(txParam.to).toBe(EVM_LOCAL_USDC_ADDRESS);
			expect(txParam.data).toBe(
				encodeMintCalldata(
					ANVIL_BUYER_ACCOUNTS[i]!,
					DEFAULT_FUND_USDC_BASE_UNITS,
				),
			);
		}

		const printed = stderrChunks.join("");
		expect(printed).toContain(
			`SENLY_EVM_LOCAL_ADDRESS=${ANVIL_MERCHANT_ADDRESS}`,
		);
		expect(printed).toContain("SENLY_EVM_LOCAL_RPC_URLS=http://127.0.0.1:8545");
		expect(child.killedSignals).toEqual(["SIGINT"]);
	});

	it("mints test USDC to a target address in dev fund", async () => {
		const target = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
		const calls: {
			method: string;
			params: readonly (string | RecordedRpcTxParam)[];
		}[] = [];
		const funded = await runDevFund(
			{
				cwd: dir,
				address: target,
				amount: "250.5",
				rpcUrl: "http://127.0.0.1:8545",
			},
			{
				fetchFn: async (_url, init) => {
					const payload = parseRpcRequest(init);
					calls.push({ method: payload.method, params: payload.params });
					if (payload.method === "eth_chainId") {
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: "0x7a69",
						});
					}
					if (payload.method === "eth_getCode") {
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: TEST_USDC_RUNTIME_BYTECODE,
						});
					}
					if (payload.method === "eth_sendTransaction") {
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: `0x${"aa".repeat(32)}`,
						});
					}
					if (payload.method === "eth_getTransactionReceipt") {
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: { status: "0x1", blockNumber: "0x4" },
						});
					}
					if (payload.method === "eth_call") {
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: `0x${250_500_000n.toString(16).padStart(64, "0")}`,
						});
					}
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: null,
					});
				},
			},
		);

		expect(funded.amountBaseUnits).toBe("250500000");
		expect(funded.amountFormatted).toBe("250.500000");
		expect(funded.balanceBaseUnits).toBe("250500000");
		const sendTx = calls.find((call) => call.method === "eth_sendTransaction");
		expect(firstTxParam(sendTx?.params).data).toBe(
			encodeMintCalldata(target, 250_500_000n),
		);
	});

	it("fails cleanly when test USDC is not deployed, a tx reverts, or RPC returns invalid JSON", async () => {
		const target = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
		await expect(
			runDevFund(
				{
					cwd: dir,
					address: target,
					amount: "10",
					rpcUrl: "http://127.0.0.1:8545",
				},
				{
					fetchFn: async (_url, init) => {
						const payload = parseRpcRequest(init);
						if (payload.method === "eth_chainId") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: "0x7a69",
							});
						}
						if (payload.method === "eth_getCode") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: "0x",
							});
						}
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: null,
						});
					},
				},
			),
		).rejects.toThrow("not deployed");

		await expect(
			runDevFund(
				{
					cwd: dir,
					address: target,
					amount: "10",
					rpcUrl: "http://127.0.0.1:8545",
				},
				{
					fetchFn: async (_url, init) => {
						const payload = parseRpcRequest(init);
						if (payload.method === "eth_chainId") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: "0x7a69",
							});
						}
						if (payload.method === "eth_getCode") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: TEST_USDC_RUNTIME_BYTECODE,
							});
						}
						if (payload.method === "eth_sendTransaction") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: `0x${"cc".repeat(32)}`,
							});
						}
						if (payload.method === "eth_getTransactionReceipt") {
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: { status: "0x0", blockNumber: "0x4" },
							});
						}
						return Response.json({
							jsonrpc: "2.0",
							id: payload.id,
							result: null,
						});
					},
				},
			),
		).rejects.toThrow("reverted");

		await expect(
			runDevFund(
				{
					cwd: dir,
					address: target,
					amount: "10",
					rpcUrl: "http://127.0.0.1:8545",
				},
				{
					fetchFn: async () => new Response("<html>bad gateway</html>"),
				},
			),
		).rejects.toThrow("invalid JSON");
	});

	it("ignores a directory named anvil on PATH, brackets IPv6 hosts, rejects uint256 overflow, and throws on unexpected anvil exit", async () => {
		await mkdir(join(dir, "anvil"), { recursive: true });
		expect(findAnvilBinary(dir)).toBeNull();
		expect(parseBaseUnits((1n << 256n).toString())).toBeNull();
		expect(parseUsdcAmountToBaseUnits((1n << 256n).toString())).toBeNull();

		const child = new FakeAnvilChild();
		child.stderrMessage = "address already in use";
		const controller = new AbortController();
		const stderrSpy = vi
			.spyOn(process.stderr, "write")
			.mockImplementation((chunk) => {
				if (String(chunk).includes("Local EVM chain running")) {
					queueMicrotask(() => child.emit("close", 1, null));
				}
				return true;
			});
		const mode = detectMode({
			json: false,
			nonInteractive: true,
			color: false,
			debug: false,
		});
		const output = createOutput(mode);
		let seenRpcUrl = "";
		try {
			await expect(
				runDevChain(
					{
						cwd: dir,
						host: "::1",
						reset: false,
						output,
						signal: controller.signal,
					},
					{
						findAnvil: () => "/usr/local/bin/anvil",
						spawn: () => child,
						fetchFn: async (url, init) => {
							seenRpcUrl = url;
							const payload = parseRpcRequest(init);
							if (payload.method === "eth_chainId") {
								return Response.json({
									jsonrpc: "2.0",
									id: payload.id,
									result: `0x${EVM_LOCAL_CHAIN_ID.toString(16)}`,
								});
							}
							if (payload.method === "eth_getCode") {
								return Response.json({
									jsonrpc: "2.0",
									id: payload.id,
									result: TEST_USDC_RUNTIME_BYTECODE,
								});
							}
							return Response.json({
								jsonrpc: "2.0",
								id: payload.id,
								result: null,
							});
						},
					},
				),
			).rejects.toThrow("anvil exited unexpectedly");
		} finally {
			stderrSpy.mockRestore();
		}
		expect(seenRpcUrl).toBe("http://[::1]:8545");
	});

	it("reads pat_... from the local app and sends the ERC-20 transfer in dev pay, honoring --amount-base-units", async () => {
		const attemptId = "pat_01923f3a-7c2e-7000-8000-000000000099";
		const server: Server = createServer((req, res) => {
			if (req.url?.startsWith("/api/billing/payment_intents")) {
				res.setHeader("content-type", "application/json");
				res.end(
					JSON.stringify({
						object: "list",
						has_more: false,
						data: [
							{
								id: "pi_1",
								latest_attempt: {
									id: attemptId,
									network: EVM_LOCAL_NETWORK_ID,
									flow: "PAYER_TRANSFER",
									status: "PENDING",
									asset_id: `eip155:31337/erc20:${EVM_LOCAL_USDC_ADDRESS.toLowerCase()}`,
									asset_symbol: "USDC",
									asset_amount: "7750000",
									next_action: {
										type: "send_transfer",
										network: EVM_LOCAL_NETWORK_ID,
										asset_id: `eip155:31337/erc20:${EVM_LOCAL_USDC_ADDRESS.toLowerCase()}`,
										recipient: ANVIL_MERCHANT_ADDRESS.toLowerCase(),
										amount: "7750000",
									},
								},
							},
						],
					}),
				);
				return;
			}
			res.statusCode = 404;
			res.end();
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		// SAFETY: server.listen(0, "127.0.0.1") binds a TCP socket so address() returns AddressInfo.
		const port = (server.address() as AddressInfo).port;
		const appUrl = `http://127.0.0.1:${port}`;

		try {
			const sentPayloads: RecordedRpcTxParam[] = [];
			const mockRpc = async (_url: string, init?: RequestInit) => {
				const payload = parseRpcRequest(init);
				if (payload.method === "eth_chainId") {
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: "0x7a69",
					});
				}
				if (payload.method === "eth_getCode") {
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: TEST_USDC_RUNTIME_BYTECODE,
					});
				}
				if (payload.method === "eth_sendTransaction") {
					sentPayloads.push(firstTxParam(payload.params));
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: `0x${"bb".repeat(32)}`,
					});
				}
				if (payload.method === "eth_getTransactionReceipt") {
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: { status: "0x1", blockNumber: "0x5" },
					});
				}
				if (payload.method === "eth_blockNumber") {
					return Response.json({
						jsonrpc: "2.0",
						id: payload.id,
						result: "0x5",
					});
				}
				return Response.json({ jsonrpc: "2.0", id: payload.id, result: null });
			};

			const exact = await runDevPay(
				{
					cwd: dir,
					attemptId,
					url: appUrl,
					rpcUrl: "http://127.0.0.1:8545",
				},
				{ fetchFn: mockRpc },
			);
			expect(exact.amountBaseUnits).toBe("7750000");
			expect(exact.recipient).toBe(ANVIL_MERCHANT_ADDRESS.toLowerCase());
			expect(sentPayloads[0]?.data).toBe(
				encodeTransferCalldata(
					ANVIL_MERCHANT_ADDRESS.toLowerCase(),
					7_750_000n,
				),
			);

			const partial = await runDevPay(
				{
					cwd: dir,
					attemptId,
					amountBaseUnits: "5000000",
					url: appUrl,
					rpcUrl: "http://127.0.0.1:8545",
				},
				{ fetchFn: mockRpc },
			);
			expect(partial.amountBaseUnits).toBe("5000000");
			expect(sentPayloads[1]?.data).toBe(
				encodeTransferCalldata(
					ANVIL_MERCHANT_ADDRESS.toLowerCase(),
					5_000_000n,
				),
			);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
