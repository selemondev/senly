import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createHttpCheckoutTransport } from "@senly/billing-core";
import { shared } from "@senly/core";
import { evm } from "@senly/provider/evm";
import { tron } from "@senly/provider/tron";
import { Redis } from "ioredis";
import { Pool } from "pg";

import { bootstrapLocalChain } from "../../../packages/cli/src/commands/dev/rpc";
import {
	ANVIL_MERCHANT_ADDRESS,
	EVM_LOCAL_CHAIN_ID,
} from "../../../packages/cli/src/commands/dev/test-usdc";
import { FOUNDRY_IMAGE } from "../../../packages/senly/tests/support/evm/anvil-harness";
import {
	createTronPayer,
	type TronPayer,
} from "../../../packages/senly/tests/support/tron/nile-payer";
import { NILE_RECORDED } from "../../../packages/senly/tests/support/tron/recorded-http";
import { POSTGRES_URL, REDIS_URL } from "./containers";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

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

function nilePayer(): TronPayer {
	const privateKey = process.env.SENLY_TRON_NILE_PAYER_KEY ?? "";
	const apiKey = process.env.SENLY_TRON_NILE_API_KEY ?? "";
	if (privateKey === "" || apiKey === "")
		throw new Error(
			"The Tron Nile checkout needs SENLY_TRON_NILE_PAYER_KEY, the key of a Nile account holding test USDT and TRX, and SENLY_TRON_NILE_API_KEY, a TronGrid API key.",
		);
	process.env.SENLY_TRON_NILE_ADDRESS ||= NILE_RECORDED.merchant;
	const payer = createTronPayer({
		privateKey,
		apiUrl: process.env.SENLY_TRON_NILE_API_URL || NILE_RECORDED.host,
		apiKey,
	});
	if (payer.address === process.env.SENLY_TRON_NILE_ADDRESS)
		throw new Error(
			"SENLY_TRON_NILE_PAYER_KEY pays SENLY_TRON_NILE_ADDRESS itself; use a different payer account.",
		);
	return payer;
}

async function readText(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString();
}

async function tronRoute(
	payer: TronPayer,
	route: string,
	req: IncomingMessage,
): Promise<string> {
	if (route === "account") return JSON.stringify({ address: payer.address });
	const body = await readText(req);
	if (route === "block") return payer.block(body);
	if (route === "trigger") return payer.trigger(body);
	if (route === "sign") return payer.sign(body);
	if (route === "broadcast") return payer.broadcast(body);
	if (route === "send") return payer.send(body);
	throw new Error(`Unknown Tron route ${route}`);
}

const tronPayer = process.argv.includes("--chain=tron_nile")
	? nilePayer()
	: null;
const databaseName = `senly_wallet_e2e_${process.pid}`;
const admin = new Pool({ connectionString: POSTGRES_URL, max: 1 });
const anvilPort = tronPayer === null ? await freePort() : null;
const anvilURL = anvilPort === null ? null : `http://127.0.0.1:${anvilPort}`;
const stopAnvil = anvilPort === null ? () => {} : startAnvil(anvilPort);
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
	if (anvilURL !== null) {
		await untilAnvilReady(anvilURL);
		await bootstrapLocalChain(anvilURL);
	}
	await admin.query(`create database ${databaseName}`);

	const databaseURL = new URL(POSTGRES_URL);
	databaseURL.pathname = `/${databaseName}`;
	const serverPort = await freePort();
	process.env.DATABASE_URL = databaseURL.href;
	process.env.REDIS_URL = `${REDIS_URL}/${REDIS_DB}`;
	const checkoutOrigin = `http://127.0.0.1:${CHECKOUT_PORT}`;
	const serverOrigin = `http://127.0.0.1:${serverPort}`;
	process.env.SENLY_BASE_URL = checkoutOrigin;
	if (anvilURL !== null) {
		process.env.SENLY_EVM_LOCAL_ADDRESS = ANVIL_MERCHANT_ADDRESS;
		process.env.SENLY_EVM_LOCAL_RPC_URLS = anvilURL;
	}

	const redis = new Redis(process.env.REDIS_URL);
	await redis.flushdb();
	redis.disconnect();

	const { migrateDatabase, pool } = await import("./database");
	migrateDatabase();
	const { createFixtureSenly } = await import("./create-senly");
	const senly = createFixtureSenly(
		tronPayer === null ? { evm: evm() } : { tron: tron() },
	);
	await senly.$context;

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

	const receiptForTransaction = async (txid: string) => {
		const { rows } = await pool.query<{
			id: string;
			status: string;
			asset_amount: string;
		}>(
			`select id, status, asset_amount::text as asset_amount
			   from payment_receipts
			  where raw->>'transaction' = $1
			  order by created_at desc
			  limit 1`,
			[txid],
		);
		return rows[0] ?? null;
	};

	const applyToLatestAttempt = async (token: string, txid: string) => {
		const receipt = await receiptForTransaction(txid);
		const { rows } = await pool.query<{ id: string }>(
			`select a.id
			   from payment_attempts a
			   join checkout_sessions s on s.payment_intent_id = a.payment_intent_id
			  where s.public_token = $1
			  order by a.created_at desc
			  limit 1`,
			[token],
		);
		const attempt = rows[0];
		if (receipt === null || attempt === undefined)
			throw new Error(`No receipt for ${txid} or no attempt for ${token}`);
		const resolved = await senly.paymentReceipts.resolve(
			{
				id: `rcpt_${receipt.id}`,
				actor: "e2e-operator",
				action: "apply_to_attempt",
				note: "The buyer sent a different amount from the one checkout showed.",
				payment_attempt: `pat_${attempt.id}`,
			},
			{ idempotencyKey: `apply-${receipt.id}` },
		);
		return { status: resolved.status };
	};

	const refunds = async (token: string) => {
		const { rows } = await pool.query<{
			status: string;
			currency: string;
			amount: string;
		}>(
			`select r.status, r.currency, r.amount::text as amount
			   from refunds r
			   join checkout_sessions s on s.payment_intent_id = r.payment_intent_id
			  where s.public_token = $1
			  order by r.created_at`,
			[token],
		);
		return rows;
	};

	const server = createHttpServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", checkoutOrigin);
			const token = url.searchParams.get("token") ?? "";
			const txid = url.searchParams.get("txid") ?? "";
			const answer = (value: Json) => {
				res.setHeader("content-type", "application/json");
				res.end(JSON.stringify(value));
			};
			if (tronPayer !== null && url.pathname.startsWith("/e2e/tron/")) {
				const text = await tronRoute(
					tronPayer,
					url.pathname.slice("/e2e/tron/".length),
					req,
				);
				res.setHeader("content-type", "application/json");
				res.end(text);
				return;
			}
			if (url.pathname === "/e2e/seed" && req.method === "POST")
				return answer(await seed());
			if (url.pathname === "/e2e/attempts")
				return answer(await attempts(token));
			if (url.pathname === "/e2e/receipt")
				return answer(await receiptForTransaction(txid));
			if (url.pathname === "/e2e/apply" && req.method === "POST")
				return answer(await applyToLatestAttempt(token, txid));
			if (url.pathname === "/e2e/refunds") return answer(await refunds(token));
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

	const { token } = await seed();
	if (token === null)
		throw new Error("The seeded checkout session has no public token.");
	const probe = createHttpCheckoutTransport({
		apiURL: `${serverOrigin}/api/billing`,
		token,
		kind: "checkout",
	});
	const offeredBy = Date.now() + 120_000;
	while (
		!(await probe.paymentOptions(AbortSignal.timeout(10_000))).options.some(
			(option) => option.type === "stablecoin" && option.networks.length > 0,
		)
	) {
		if (Date.now() > offeredBy)
			throw new Error("Senly offered no stablecoin network within 120 seconds");
		await sleep(1_000);
	}

	const viteEnv: NodeJS.ProcessEnv = {
		...process.env,
		SENLY_DEMO_API_ORIGIN: serverOrigin,
	};
	if (anvilURL !== null) viteEnv.CHECKOUT_FIXTURE_ANVIL_URL = anvilURL;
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
			env: viteEnv,
		},
	);
	vite.on("exit", (code) => void stop(code ?? 0));
} catch (error) {
	console.error(error);
	await stop(1);
}
