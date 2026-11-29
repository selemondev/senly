import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { shared } from "@senly/core";
import { Redis } from "ioredis";
import { Pool } from "pg";

import { bootstrapLocalChain } from "../../../packages/cli/src/commands/dev/rpc";
import {
	ANVIL_MERCHANT_ADDRESS,
	EVM_LOCAL_CHAIN_ID,
} from "../../../packages/cli/src/commands/dev/test-usdc";
import { FOUNDRY_IMAGE } from "../../../packages/senly/tests/support/evm/anvil-harness";
import { POSTGRES_URL, REDIS_URL } from "./containers";

const CHECKOUT_PORT = Number(process.env.WALLET_E2E_CHECKOUT_PORT ?? "4311");
const REDIS_DB = 11;
const DEMO_USD_CENTS = 1035;
const CHECKOUT_FIXTURE_DIR = fileURLToPath(
	new URL("../../checkout-fixture", import.meta.url),
);

async function freePort(): Promise<number> {
	const server = createNetServer();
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

function startAnvil(port: number): () => void {
	const args = [
		"--chain-id",
		String(EVM_LOCAL_CHAIN_ID),
		"--slots-in-an-epoch",
		"1",
		"--block-time",
		"1",
	];
	if (spawnSync("anvil", ["--version"], { stdio: "ignore" }).status === 0) {
		const child = spawn(
			"anvil",
			["--host", "127.0.0.1", "--port", String(port), "--silent", ...args],
			{ stdio: "inherit" },
		);
		return () => child.kill("SIGTERM");
	}
	const name = `senly-wallet-e2e-anvil-${process.pid}`;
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
			...args,
		],
		{ encoding: "utf8" },
	);
	if (started.status !== 0)
		throw new Error(
			`anvil is not on PATH and docker failed: ${started.stderr}`,
		);
	return () => {
		spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
	};
}

async function untilAnvilReady(url: string) {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		const ready = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "eth_chainId",
				params: [],
			}),
		}).then(
			(response) => response.ok,
			() => false,
		);
		if (ready) return;
		await sleep(200);
	}
	throw new Error("anvil did not start within 60 seconds");
}

const databaseName = `senly_wallet_e2e_${process.pid}`;
const admin = new Pool({ connectionString: POSTGRES_URL, max: 1 });
const anvilPort = await freePort();
const anvilURL = `http://127.0.0.1:${anvilPort}`;
const stopAnvil = startAnvil(anvilPort);
let vite: ChildProcess | null = null;
let closeServer: (() => Promise<void>) | null = null;
let stopping = false;

const stop = async (code: number) => {
	if (stopping) return;
	stopping = true;
	vite?.kill("SIGTERM");
	await closeServer?.().catch(() => undefined);
	stopAnvil();
	await admin
		.query(`drop database if exists ${databaseName} with (force)`)
		.catch((error: Error) => console.error(error.message));
	await admin.end().catch(() => undefined);
	process.exit(code);
};
process.on("SIGTERM", () => void stop(0));
process.on("SIGINT", () => void stop(0));

try {
	await untilAnvilReady(anvilURL);
	await bootstrapLocalChain(anvilURL);
	await admin.query(`create database ${databaseName}`);

	const databaseURL = new URL(POSTGRES_URL);
	databaseURL.pathname = `/${databaseName}`;
	const serverPort = await freePort();
	process.env.DATABASE_URL = databaseURL.href;
	process.env.REDIS_URL = `${REDIS_URL}/${REDIS_DB}`;
	const checkoutOrigin = `http://127.0.0.1:${CHECKOUT_PORT}`;
	const serverOrigin = `http://127.0.0.1:${serverPort}`;
	process.env.SENLY_BASE_URL = checkoutOrigin;
	process.env.SENLY_EVM_LOCAL_ADDRESS = ANVIL_MERCHANT_ADDRESS;
	process.env.SENLY_EVM_LOCAL_RPC_URLS = anvilURL;

	const redis = new Redis(process.env.REDIS_URL);
	await redis.flushdb();
	redis.disconnect();

	const { migrateDatabase, pool } = await import("./database");
	migrateDatabase();
	const { senly } = await import("./senly");

	const seed = async () => {
		const product = await senly.products.create({
			name: `Pro Plan ${crypto.randomUUID().slice(0, 8)}`,
		});
		const price = await senly.prices.create({
			product_id: product.id,
			currency: shared.Currency.USD,
			unit_amount: DEMO_USD_CENTS,
			type: shared.Price.ONE_TIME,
		});
		const session = await senly.checkout.sessions.create(
			{
				mode: shared.CheckoutSessionMode.PAYMENT,
				customer_email: "ada@example.com",
				customer_name: "Ada Lovelace",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: checkoutOrigin },
				success_url: "/paid",
				cancel_url: "/canceled",
			},
			{ idempotencyKey: crypto.randomUUID() },
		);
		return { token: session.public_token, amount_total: DEMO_USD_CENTS };
	};

	const attempts = async (token: string) => {
		const { rows } = await pool.query<{
			status: string;
			network: string;
			currency: string;
			amount: string;
		}>(
			`select a.status, a.network, a.currency, a.amount::text as amount
			   from payment_attempts a
			   join checkout_sessions s on s.payment_intent_id = a.payment_intent_id
			  where s.public_token = $1
			  order by a.created_at`,
			[token],
		);
		return rows;
	};

	const server = createHttpServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", checkoutOrigin);
			if (url.pathname === "/e2e/seed" && req.method === "POST") {
				res.setHeader("content-type", "application/json");
				res.end(JSON.stringify(await seed()));
				return;
			}
			if (url.pathname === "/e2e/attempts") {
				res.setHeader("content-type", "application/json");
				res.end(
					JSON.stringify(await attempts(url.searchParams.get("token") ?? "")),
				);
				return;
			}
			const headers = new Headers();
			for (const [key, value] of Object.entries(req.headers)) {
				if (value === undefined) continue;
				for (const item of [value].flat()) headers.append(key, item);
			}
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(Buffer.from(chunk));
			const body =
				req.method === "GET" || req.method === "HEAD" || chunks.length === 0
					? undefined
					: new Uint8Array(Buffer.concat(chunks));
			const response = await senly.handler(
				new Request(url, { method: req.method, headers, body }),
			);
			res.statusCode = response.status;
			response.headers.forEach((value, key) => res.setHeader(key, value));
			res.end(Buffer.from(await response.arrayBuffer()));
		} catch (error) {
			res.statusCode = 500;
			res.end(error instanceof Error ? error.message : String(error));
		}
	});
	const listening = Promise.withResolvers<void>();
	server.listen(serverPort, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	closeServer = async () => {
		server.close();
		const queues = await senly.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		await pool.end();
	};

	vite = spawn(
		"bunx",
		[
			"vite",
			"--host",
			"127.0.0.1",
			"--port",
			String(CHECKOUT_PORT),
			"--strictPort",
		],
		{
			cwd: CHECKOUT_FIXTURE_DIR,
			stdio: "inherit",
			env: {
				...process.env,
				SENLY_DEMO_API_ORIGIN: serverOrigin,
				CHECKOUT_FIXTURE_ANVIL_URL: anvilURL,
			},
		},
	);
	vite.on("exit", (code) => void stop(code ?? 0));
} catch (error) {
	console.error(error);
	await stop(1);
}
