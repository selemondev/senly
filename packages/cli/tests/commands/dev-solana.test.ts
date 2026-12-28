import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describeProviders, inspectProviders } from "@senly/core";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import {
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_USDC_MINT,
	solanaMintAccountFile,
} from "@senly/provider/dev-chains";
import { solana as solanaProvider } from "@senly/provider/solana";
import { getBase58Encoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FOUNDRY_INSTALL_URL } from "../../src/commands/dev/anvil";
import { runDevFund } from "../../src/commands/dev/fund";
import { runDev } from "../../src/commands/dev/index";
import { runDevPay } from "../../src/commands/dev/pay";
import type { ChainProcess } from "../../src/commands/dev/process";
import {
	AGAVE_INSTALL_URL,
	findSolanaValidatorBinary,
} from "../../src/commands/dev/solana";
import {
	SOLANA_LOCAL_BUYERS,
	SOLANA_LOCAL_MERCHANT_ADDRESS,
} from "../../src/commands/dev/solana-accounts";
import { DEFAULT_FUND_USDC_BASE_UNITS } from "../../src/commands/dev/test-usdc";
import {
	checkLocalChains,
	checkProviderReport,
	projectResolvesPackage,
	requireProjectPackages,
} from "../../src/commands/doctor";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";
import { runMain } from "../support/cli";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-dev-solana-"));
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

class FakeChild extends EventEmitter implements ChainProcess {
	readonly pid = 4_242;
	killedSignals: (NodeJS.Signals | number)[] = [];

	kill(signal?: NodeJS.Signals | number): boolean {
		this.killedSignals.push(signal ?? "SIGTERM");
		queueMicrotask(() => this.emit("close", 0, null));
		return true;
	}
}

type RpcResult =
	| string
	| number
	| null
	| readonly RpcResult[]
	| { readonly [key: string]: RpcResult };

interface RpcRequest {
	readonly id: number;
	readonly method: string;
	readonly params: readonly (string | number | object)[];
}

const SIGNATURE = "5".repeat(88);
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

const fakeSolanaRpc = (options: { buyersFunded?: boolean } = {}) => {
	const calls: RpcRequest[] = [];
	const sent: Uint8Array[] = [];
	const fetchFn = async (_url: string, init?: RequestInit) => {
		// SAFETY: solanaRpc always posts a JSON-RPC `{ id, method, params }` body.
		const request = JSON.parse(String(init?.body)) as RpcRequest;
		calls.push(request);
		const reply = (result: RpcResult) =>
			Response.json({ jsonrpc: "2.0", id: request.id, result });
		switch (request.method) {
			case "getHealth":
				return reply("ok");
			case "getAccountInfo": {
				const isMint = request.params[0] === SOLANA_LOCAL_USDC_MINT;
				if (isMint) return reply({ context: { slot: 1 }, value: {} });
				return reply({
					context: { slot: 1 },
					value: options.buyersFunded
						? {
								data: {
									parsed: { info: { tokenAmount: { amount: "1000000000" } } },
								},
							}
						: null,
				});
			}
			case "getBalance":
				return reply({ context: { slot: 1 }, value: 0 });
			case "requestAirdrop":
				return reply(SIGNATURE);
			case "getSignatureStatuses":
				return reply({
					context: { slot: 9 },
					value: [{ slot: 9, confirmationStatus: "finalized", err: null }],
				});
			case "getLatestBlockhash":
				return reply({
					context: { slot: 9 },
					value: {
						blockhash: SOLANA_LOCAL_USDC_MINT,
						lastValidBlockHeight: 100,
					},
				});
			case "sendTransaction":
				sent.push(
					Uint8Array.from(Buffer.from(String(request.params[0]), "base64")),
				);
				return reply(SIGNATURE);
			default:
				return reply(null);
		}
	};
	return { calls, sent, fetchFn };
};

const instructionData = (tag: number, amount: bigint): Uint8Array => {
	const data = new Uint8Array(10);
	data[0] = tag;
	new DataView(data.buffer).setBigUint64(1, amount, true);
	data[9] = 6;
	return data;
};

const countBytes = (haystack: Uint8Array, needle: Uint8Array): number => {
	let count = 0;
	for (let i = 0; i + needle.length <= haystack.length; i += 1) {
		if (needle.every((byte, offset) => haystack[i + offset] === byte)) {
			count += 1;
		}
	}
	return count;
};

const MINT_TO_CHECKED = 14;
const TRANSFER_CHECKED = 12;

const quietOutput = () =>
	createOutput(
		detectMode({
			json: false,
			nonInteractive: true,
			color: false,
			debug: false,
		}),
	);

const captureStderr = (onChunk: (text: string) => void) => {
	const chunks: string[] = [];
	const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		const text = String(chunk);
		chunks.push(text);
		onChunk(text);
		return true;
	});
	return { chunks, restore: () => spy.mockRestore() };
};

describe("senly dev on Local Solana", () => {
	it("lists solana_local as a local catalogue row with SENLY_SOLANA_LOCAL_* variables", () => {
		const row = describeProviders(PROVIDER_CATALOG)
			.flatMap((provider) => provider.networks)
			.find((network) => network.id === SOLANA_LOCAL_NETWORK_ID);
		expect(row).toMatchObject({
			slug: "solana_local",
			name: "Local Solana",
			local: true,
		});
		expect(row?.variables).toEqual(
			expect.arrayContaining([
				"SENLY_SOLANA_LOCAL_ADDRESS",
				"SENLY_SOLANA_LOCAL_RPC_URLS",
			]),
		);
	});

	it("starts solana-test-validator with .senly/dev state and the pinned mint, mints 1,000 test USDC to each buyer, and prints the receiving address, buyers and lines to uncomment", async () => {
		const rpc = fakeSolanaRpc();
		const child = new FakeChild();
		const controller = new AbortController();
		let spawnedBinary = "";
		let spawnedArgs: readonly string[] = [];
		const stderr = captureStderr((text) => {
			if (text.includes("Local Solana chain running")) controller.abort();
		});
		let started: Awaited<ReturnType<typeof runDev>>;
		try {
			started = await runDev(
				{
					cwd: dir,
					only: "solana",
					reset: false,
					output: quietOutput(),
					signal: controller.signal,
				},
				{
					evm: {
						findAnvil: () => {
							throw new Error("--only solana must not look for anvil");
						},
					},
					solana: {
						findValidator: () => "/opt/agave/bin/solana-test-validator",
						spawn: (binary, args) => {
							spawnedBinary = binary;
							spawnedArgs = args;
							return child;
						},
						fetchFn: rpc.fetchFn,
					},
				},
			);
		} finally {
			stderr.restore();
		}

		expect(started.evm).toBeNull();
		expect(started.solana).toMatchObject({
			rpcUrl: "http://127.0.0.1:8899",
			network: SOLANA_LOCAL_NETWORK_ID,
			mint: SOLANA_LOCAL_USDC_MINT,
			merchantAddress: SOLANA_LOCAL_MERCHANT_ADDRESS,
			installed: true,
		});
		expect(spawnedBinary).toBe("/opt/agave/bin/solana-test-validator");
		const ledger = join(dir, ".senly", "dev", "solana-ledger");
		const mintFile = join(dir, ".senly", "dev", "solana-usdc-mint.json");
		expect(spawnedArgs).toEqual(
			expect.arrayContaining(["--ledger", ledger, "--rpc-port", "8899"]),
		);
		const accountAt = spawnedArgs.indexOf("--account");
		expect(spawnedArgs.slice(accountAt, accountAt + 3)).toEqual([
			"--account",
			SOLANA_LOCAL_USDC_MINT,
			mintFile,
		]);
		expect(JSON.parse(await readFile(mintFile, "utf8"))).toEqual(
			solanaMintAccountFile(),
		);

		expect(rpc.sent).toHaveLength(1);
		expect(
			countBytes(
				rpc.sent[0]!,
				instructionData(MINT_TO_CHECKED, DEFAULT_FUND_USDC_BASE_UNITS),
			),
		).toBe(SOLANA_LOCAL_BUYERS.length);

		const printed = stderr.chunks.join("");
		expect(printed).toContain(
			`SENLY_SOLANA_LOCAL_ADDRESS=${SOLANA_LOCAL_MERCHANT_ADDRESS}`,
		);
		expect(printed).toContain(
			"SENLY_SOLANA_LOCAL_RPC_URLS=http://127.0.0.1:8899",
		);
		for (const buyer of SOLANA_LOCAL_BUYERS) {
			expect(printed).toContain(buyer.address);
		}
		expect(printed).toContain("1000.000000 USDC each");
		expect(child.killedSignals).toEqual(["SIGINT"]);
		await expect(readFile(join(dir, ".env"), "utf8")).rejects.toThrow();
	});

	it("keeps the saved ledger and skips minting when buyers are already funded, and wipes only the ledger on --reset", async () => {
		const ledgerFile = join(
			dir,
			".senly",
			"dev",
			"solana-ledger",
			"genesis.bin",
		);
		const anvilState = join(dir, ".senly", "dev", "anvil-state.json");
		await mkdir(join(dir, ".senly", "dev", "solana-ledger"), {
			recursive: true,
		});
		await writeFile(ledgerFile, "old");
		await writeFile(anvilState, "{}");

		const run = async (reset: boolean) => {
			const rpc = fakeSolanaRpc({ buyersFunded: true });
			const controller = new AbortController();
			const stderr = captureStderr((text) => {
				if (text.includes("Local Solana chain running")) controller.abort();
			});
			try {
				const started = await runDev(
					{
						cwd: dir,
						only: "solana",
						reset,
						output: quietOutput(),
						signal: controller.signal,
					},
					{
						solana: {
							findValidator: () => "/opt/agave/bin/solana-test-validator",
							spawn: () => new FakeChild(),
							fetchFn: rpc.fetchFn,
						},
					},
				);
				return { started, rpc };
			} finally {
				stderr.restore();
			}
		};

		const kept = await run(false);
		expect(kept.started.solana?.installed).toBe(false);
		expect(kept.rpc.sent).toHaveLength(0);
		expect(await readFile(ledgerFile, "utf8")).toBe("old");

		await run(true);
		await expect(readFile(ledgerFile, "utf8")).rejects.toThrow();
		expect(await readFile(anvilState, "utf8")).toBe("{}");
	});

	it("names solana-test-validator with its Agave install page and still starts the EVM chain when the validator is missing", async () => {
		expect(findSolanaValidatorBinary(dir)).toBeNull();
		const anvil = new FakeChild();
		const controller = new AbortController();
		const stderr = captureStderr((text) => {
			if (text.includes("Local EVM chain running")) controller.abort();
		});
		let started: Awaited<ReturnType<typeof runDev>>;
		try {
			started = await runDev(
				{
					cwd: dir,
					reset: false,
					output: quietOutput(),
					signal: controller.signal,
				},
				{
					evm: {
						findAnvil: () => "/usr/local/bin/anvil",
						spawn: () => anvil,
						fetchFn: async (_url, init) => {
							// SAFETY: rpcCall posts a JSON-RPC `{ id, method }` body.
							const payload = JSON.parse(String(init?.body)) as RpcRequest;
							const result =
								payload.method === "eth_chainId"
									? "0x7a69"
									: payload.method === "eth_sendTransaction"
										? `0x${"11".repeat(32)}`
										: payload.method === "eth_getTransactionReceipt"
											? { status: "0x1", blockNumber: "0x3" }
											: payload.method === "eth_getCode"
												? "0x"
												: null;
							return Response.json({ jsonrpc: "2.0", id: payload.id, result });
						},
					},
					solana: { findValidator: () => null },
				},
			);
		} finally {
			stderr.restore();
		}
		expect(started.solana).toBeNull();
		expect(started.evm?.network).toBe("eip155:31337");
		const printed = stderr.chunks.join("");
		expect(printed).toContain("solana-test-validator");
		expect(printed).toContain(AGAVE_INSTALL_URL);
	});

	it("fails with both install pages when neither anvil nor solana-test-validator is on PATH, and refuses an unknown --only", async () => {
		vi.stubEnv("PATH", dir);
		const result = await runMain(["dev", "--cwd", dir]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(FOUNDRY_INSTALL_URL);
		expect(result.stderr).toContain(AGAVE_INSTALL_URL);

		const onlyMissing = await runMain([
			"dev",
			"--cwd",
			dir,
			"--only",
			"solana",
		]);
		expect(onlyMissing.code).toBe(1);
		expect(onlyMissing.stderr).toContain("solana-test-validator");
		expect(onlyMissing.stderr).toContain(AGAVE_INSTALL_URL);

		await expect(
			runDev({
				cwd: dir,
				only: "bitcoin",
				reset: false,
				output: quietOutput(),
				signal: new AbortController().signal,
			}),
		).rejects.toThrow("Can't use --only bitcoin");
	});

	it("mints test USDC to a Solana address in dev fund", async () => {
		const rpc = fakeSolanaRpc({ buyersFunded: true });
		const target = SOLANA_LOCAL_BUYERS[1].address;
		const funded = await runDevFund(
			{
				cwd: dir,
				address: target,
				amount: "250.5",
				rpcUrl: "http://127.0.0.1:8899",
			},
			{ fetchFn: rpc.fetchFn },
		);
		expect(funded).toMatchObject({
			address: target,
			token: SOLANA_LOCAL_USDC_MINT,
			amountBaseUnits: "250500000",
			txHash: expect.stringMatching(SIGNATURE_PATTERN),
			rpcUrl: "http://127.0.0.1:8899",
		});
		expect(
			countBytes(rpc.sent[0]!, instructionData(MINT_TO_CHECKED, 250_500_000n)),
		).toBe(1);
	});

	it("reads a Local Solana pat_... from the local app and sends a USD 10.35 transferChecked carrying the attempt reference", async () => {
		const attemptId = "pat_01923f3a-7c2e-7000-8000-000000001035";
		const reference = SOLANA_LOCAL_BUYERS[2].address;
		const assetId = `${SOLANA_LOCAL_NETWORK_ID}/token:${SOLANA_LOCAL_USDC_MINT}`;
		const server: Server = createServer((req, res) => {
			if (req.url?.startsWith("/api/billing/payment_intents")) {
				res.setHeader("content-type", "application/json");
				res.end(
					JSON.stringify({
						object: "list",
						has_more: false,
						data: [
							{
								id: "pi_pro_plan",
								latest_attempt: {
									id: attemptId,
									network: SOLANA_LOCAL_NETWORK_ID,
									flow: "PAYER_TRANSFER",
									status: "PENDING",
									asset_id: assetId,
									asset_symbol: "USDC",
									asset_amount: "10350000",
									next_action: {
										type: "send_transfer",
										network: SOLANA_LOCAL_NETWORK_ID,
										asset_id: assetId,
										recipient: SOLANA_LOCAL_MERCHANT_ADDRESS,
										amount: "10350000",
										reference,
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
		const rpc = fakeSolanaRpc({ buyersFunded: true });
		try {
			const paid = await runDevPay(
				{
					cwd: dir,
					attemptId,
					url: `http://127.0.0.1:${port}`,
					rpcUrl: "http://127.0.0.1:8899",
				},
				{ fetchFn: rpc.fetchFn },
			);
			expect(paid).toMatchObject({
				network: SOLANA_LOCAL_NETWORK_ID,
				token: SOLANA_LOCAL_USDC_MINT,
				from: SOLANA_LOCAL_BUYERS[0].address,
				recipient: SOLANA_LOCAL_MERCHANT_ADDRESS,
				amountBaseUnits: "10350000",
				amountFormatted: "10.350000",
				txHash: expect.stringMatching(SIGNATURE_PATTERN),
				blockNumber: "9",
			});
			const wire = rpc.sent[0]!;
			expect(
				countBytes(wire, instructionData(TRANSFER_CHECKED, 10_350_000n)),
			).toBe(1);
			expect(
				countBytes(wire, new Uint8Array(getBase58Encoder().encode(reference))),
			).toBe(1);

			await expect(
				runDevPay(
					{
						cwd: dir,
						attemptId,
						from: SOLANA_LOCAL_MERCHANT_ADDRESS,
						url: `http://127.0.0.1:${port}`,
						rpcUrl: "http://127.0.0.1:8899",
					},
					{ fetchFn: rpc.fetchFn },
				),
			).rejects.toThrow("isn't one of the funded Local Solana buyers");
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("reports a refused Local Solana RPC under localChains with the hint to start senly dev", async () => {
		const check = await checkLocalChains({
			env: {
				SENLY_SOLANA_LOCAL_ADDRESS: SOLANA_LOCAL_MERCHANT_ADDRESS,
				SENLY_SOLANA_LOCAL_RPC_URLS: "http://127.0.0.1:1",
			},
			report: null,
			cursors: [],
		});
		expect(check).toMatchObject({ id: "localChains", status: "warn" });
		expect(check.message).toContain("Local Solana");
		expect(check.message).toContain("http://127.0.0.1:1");
		expect(check.message).toMatch(/Start it with .*senly\/cli dev/);
	});
	it("throws the error of the chain that failed first when the validator dies before the EVM chain", async () => {
		const solanaChild = new FakeChild();
		const stderr = captureStderr(() => {});
		try {
			await expect(
				runDev(
					{
						cwd: dir,
						reset: false,
						output: quietOutput(),
						signal: new AbortController().signal,
					},
					{
						evm: {
							findAnvil: () => "/usr/local/bin/anvil",
							spawn: () => new FakeChild(),
							fetchFn: async () => {
								throw new TypeError("fetch failed");
							},
						},
						solana: {
							findValidator: () => "/opt/agave/bin/solana-test-validator",
							spawn: () => {
								queueMicrotask(() => solanaChild.emit("close", 1, null));
								return solanaChild;
							},
							fetchFn: async () => {
								throw new TypeError("fetch failed");
							},
						},
					},
				),
			).rejects.toThrow("solana-test-validator exited before becoming ready");
		} finally {
			stderr.restore();
		}
	});

	it("reports missing_package in doctor when SENLY_SOLANA_LOCAL_* is set but the project lacks the Solana packages", async () => {
		vi.stubEnv("NODE_ENV", "test");
		vi.stubEnv("SENLY_SOLANA_LOCAL_ADDRESS", SOLANA_LOCAL_MERCHANT_ADDRESS);
		vi.stubEnv("SENLY_SOLANA_LOCAL_RPC_URLS", "http://127.0.0.1:8899");
		const loaded = await inspectProviders({
			providers: { solana: solanaProvider() },
		});
		const solanaBefore = loaded.providers.find(
			(provider) => provider.key === "solana",
		);
		expect(solanaBefore?.status).toBe("active");

		const resolves = projectResolvesPackage(dir);
		expect(resolves("@solana/kit")).toBe(false);
		const report = requireProjectPackages(loaded, resolves);
		const solana = report.providers.find(
			(provider) => provider.key === "solana",
		);
		expect(solana?.status).toBe("inactive");
		const local = solana?.networks.find(
			(network) => network.id === SOLANA_LOCAL_NETWORK_ID,
		);
		expect(local?.state).toBe("peer_missing");
		expect(local?.reasons).toEqual([
			expect.objectContaining({
				kind: "missing_package",
				package: "@solana/kit",
			}),
			expect.objectContaining({
				kind: "missing_package",
				package: "@solana-program/token",
			}),
		]);
		expect(local?.reasons[0]).toMatchObject({
			kind: "missing_package",
			install: { npm: expect.stringMatching(/^npm install @solana/) },
		});
		const check = checkProviderReport(report, []);
		expect(
			check.findings?.map((finding) => finding.message).join("\n"),
		).toMatch(
			/Local Solana is inactive: @solana\/(kit|program-token) is not installed/,
		);

		const app = join(dir, "app");
		const kit = join(app, "node_modules", "@solana", "kit");
		await mkdir(kit, { recursive: true });
		await writeFile(join(app, "package.json"), JSON.stringify({ name: "app" }));
		await writeFile(
			join(kit, "package.json"),
			JSON.stringify({ name: "@solana/kit", main: "index.js" }),
		);
		await writeFile(join(kit, "index.js"), "");
		expect(projectResolvesPackage(app)("@solana/kit")).toBe(true);
	});
});
