import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { type AddressInfo, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import {
	FOUNDRY_IMAGE,
	MINIMAL_ERC20_RUNTIME_BYTECODE,
} from "../../../packages/senly/tests/support/evm/anvil-harness";

const BASE_CHAIN_ID = 8453;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

async function freePort(): Promise<number> {
	const server = createServer();
	const listening = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	// SAFETY: a TCP server listening on a host and port reports an AddressInfo.
	const address = server.address() as AddressInfo;
	const closed = Promise.withResolvers<void>();
	server.close(() => closed.resolve());
	await closed.promise;
	return address.port;
}

type Anvil = { url: string; stop: () => void };

function startAnvil(port: number): Anvil {
	const args = [
		"--host",
		"127.0.0.1",
		"--port",
		String(port),
		"--chain-id",
		String(BASE_CHAIN_ID),
		"--silent",
	];
	const url = `http://127.0.0.1:${port}`;
	if (spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0) {
		const child: ChildProcess = spawn("anvil", args, { stdio: "inherit" });
		return { url, stop: () => child.kill("SIGTERM") };
	}
	const name = `senly-checkout-anvil-${process.pid}`;
	const started = spawnSync(
		"docker",
		[
			"run",
			"-d",
			"--rm",
			"--name",
			name,
			"-p",
			`127.0.0.1:${port}:8545`,
			"--entrypoint",
			"anvil",
			FOUNDRY_IMAGE,
			"--host",
			"0.0.0.0",
			"--port",
			"8545",
			"--chain-id",
			String(BASE_CHAIN_ID),
		],
		{ encoding: "utf8" },
	);
	if (started.status !== 0)
		throw new Error(
			`anvil is not on PATH and docker failed: ${started.stderr}`,
		);
	return {
		url,
		stop: () => {
			spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
		},
	};
}

async function rpc(url: string, method: string, params: readonly string[]) {
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	// SAFETY: anvil answers with a JSON-RPC 2.0 envelope.
	const payload = (await response.json()) as { error?: { message: string } };
	if (payload.error) throw new Error(payload.error.message);
}

async function untilReady(url: string) {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		const ready = await rpc(url, "eth_chainId", []).then(
			() => true,
			() => false,
		);
		if (ready) return;
		await sleep(200);
	}
	throw new Error("anvil did not start within 60 seconds");
}

const build = spawnSync("bun", ["run", "build"], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

const anvil = startAnvil(await freePort());
let vite: ChildProcess | null = null;
const stop = () => {
	vite?.kill("SIGTERM");
	anvil.stop();
	process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

try {
	await untilReady(anvil.url);
	await rpc(anvil.url, "anvil_setCode", [
		BASE_USDC,
		MINIMAL_ERC20_RUNTIME_BYTECODE,
	]);
} catch (error) {
	anvil.stop();
	throw error;
}

vite = spawn(
	"bunx",
	["vite", "preview", "--host", "127.0.0.1", "--port", "4310", "--strictPort"],
	{
		stdio: "inherit",
		env: { ...process.env, CHECKOUT_FIXTURE_ANVIL_URL: anvil.url },
	},
);
vite.on("exit", (code) => {
	anvil.stop();
	process.exit(code ?? 0);
});
