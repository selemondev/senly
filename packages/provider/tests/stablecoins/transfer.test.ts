import { expect, test } from "vitest";

import {
	evm,
	evmSimulatedAccount,
	isPublicRpcHost,
	parseRpcUrls,
	toEip55Address,
} from "../../src/evm";
import { solana, solanaSimulatedAccount } from "../../src/solana";
import {
	createTronFamily,
	createSolanaFamily,
	SourcePool,
} from "../../src/stablecoins";
import { tron, tronSimulatedAccount } from "../../src/tron";

const merchant = new TextEncoder().encode("merchant");
const nile = {
	SENLY_TRON_NILE_ADDRESS: tronSimulatedAccount(merchant),
	SENLY_TRON_NILE_API_KEY: "private",
};

function reader(env: Readonly<Record<string, string | undefined>>) {
	return (name: string) => env[name];
}

test("RPC checks ignore trailing dots and preserve internal dots", () => {
	const host = "node" + ".".repeat(262_144) + "example";
	const network = { public_rpc_hosts: [host, "RPC.EXAMPLE..."] };
	expect(isPublicRpcHost("https://rpc.example./", network)).toBe(true);
	expect(isPublicRpcHost("https://node.example/", network)).toBe(false);
	expect(parseRpcUrls("https://rpc.example.,https://RPC.EXAMPLE")).toEqual({
		ok: false,
	});
});

test("an explicit empty asset list never enables the default assets", () => {
	const { report } = tron().inspect(
		reader({ ...nile, SENLY_TRON_NILE_ASSETS: " " }),
		"test",
	);
	expect(report.currencies).toEqual([]);
	expect(
		report.providers[0]?.networks.find(
			(network) => network.slug === "tron_nile",
		)?.reasons,
	).toContainEqual(
		expect.objectContaining({ type: "invalid_variable", code: "ASSETS_EMPTY" }),
	);
});

const previousMerchant = new TextEncoder().encode("previous");
const networks = [
	{
		provider: evm(),
		previousAccount: evmSimulatedAccount(previousMerchant),
		prefix: "EVM_LOCAL",
		account: evmSimulatedAccount(merchant),
		env: { SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545" },
	},
	{
		provider: solana(),
		previousAccount: solanaSimulatedAccount(previousMerchant),
		prefix: "SOLANA_LOCAL",
		account: solanaSimulatedAccount(merchant),
		env: { SENLY_SOLANA_LOCAL_RPC_URLS: "http://127.0.0.1:8899" },
	},
	{
		provider: tron(),
		previousAccount: tronSimulatedAccount(previousMerchant),
		prefix: "TRON_NILE",
		account: nile.SENLY_TRON_NILE_ADDRESS,
		env: nile,
	},
].map(({ env, prefix, account, ...network }) => ({
	...network,
	prefix,
	account,
	readEnv: reader({
		...env,
		[`SENLY_${prefix}_ADDRESS`]:
			prefix === "EVM_LOCAL" ? toEip55Address(account) : account,
	}),
}));

test.each(networks)(
	"$prefix registers a USD transfer and observation adapter",
	async ({ provider, account, readEnv }) => {
		const { report } = provider.inspect(readEnv, "test");
		expect(report.currencies).toEqual(["USD"]);
		expect(JSON.stringify(report)).not.toContain("private");
		const adapter = await provider.connect({ mode: "test", readEnv });
		expect(adapter.describe().networks).toMatchObject([
			{ flow: "PAYER_TRANSFER", accounts: [account] },
		]);
		expect(adapter.observe).toBeDefined();
		expect(adapter.collect).toBeDefined();
		await expect(provider.connect({ mode: "live", readEnv })).rejects.toThrow(
			/No active/,
		);
	},
);

test.each(networks)(
	"$prefix allows observation only for the pinned account after a destination change",
	async ({ provider, previousAccount, readEnv, prefix, account }) => {
		const catalog = provider.catalog();
		const network = catalog.networks.find(
			(entry) => entry.slug === prefix.toLowerCase(),
		);
		if (!network) throw new Error("Missing test network");
		const pins = {
			[network.id]: account,
			[catalog.adapterId + ":" + network.id]: previousAccount,
		};
		await expect(
			provider.connect({ mode: "test", readEnv, pins }),
		).rejects.toThrow(/No active/);
		const watcher = await provider.connect({
			mode: "test",
			readEnv,
			pins,
			watchOnly: true,
		});
		expect(watcher.collect).toBeUndefined();
		expect(watcher.observe).toBeDefined();
		expect(watcher.describe().networks).toMatchObject([
			{ accounts: [previousAccount] },
		]);
	},
);

test("EVM supports a local x402 facilitator only in development and test", async () => {
	const provider = evm();
	const env = {
		NODE_ENV: "test",
		SENLY_BASE_SEPOLIA_ADDRESS: toEip55Address(evmSimulatedAccount(merchant)),
		SENLY_BASE_SEPOLIA_RPC_URLS: "http://localhost:8545",
		SENLY_X402_FACILITATOR_URL: "http://localhost:8000/private",
		SENLY_X402_FACILITATOR_TOKEN: "secret",
	};
	const readEnv = reader(env);
	const { report } = provider.inspect(readEnv, "test");
	expect(report.x402).toEqual({
		state: "configured",
		origin: "http://localhost:8000",
		reasons: [],
	});
	expect(JSON.stringify(report)).not.toContain("secret");
	expect(
		provider.inspect(reader({ ...env, NODE_ENV: "production" }), "test").report
			.x402.state,
	).toBe("invalid");
	expect(provider.inspect(readEnv, "live").report.x402.state).toBe("invalid");
	const adapter = await provider.connect({ mode: "test", readEnv });
	expect(adapter.authorization).toBeDefined();
	expect(adapter.describe().networks[0]?.assets[0]?.x402).toBe(true);
});

test("a rate-limited source waits for its retry window and resets after a successful read", async () => {
	let nowMs = 0;
	const pool = new SourcePool(
		[{ id: "base", sources: 1, budget: { requestsPerSecond: 5, burst: 10 } }],
		{ clock: () => nowMs, baseBackoffMs: 100 },
	);
	const signal = new AbortController().signal;
	let requests = 0;
	const limited = () =>
		pool.runAcrossSources(
			"base",
			async () => {
				requests++;
				throw new Error("rate limit exceeded");
			},
			signal,
		);
	await expect(limited()).rejects.toMatchObject({ retryAfterMs: 100 });
	nowMs = 99;
	await expect(limited()).rejects.toMatchObject({ retryAfterMs: 1 });
	expect(requests).toBe(1);
	nowMs = 100;
	await expect(limited()).rejects.toMatchObject({ retryAfterMs: 200 });
	nowMs = 300;
	await pool.request("base", 0, async () => true, signal);
	await expect(limited()).rejects.toMatchObject({ retryAfterMs: 100 });
	expect(requests).toBe(3);
});

test("network settings reject credentials, invalid base URLs and duplicate verification sources", async () => {
	for (const url of [
		"https://user:password@rpc.example",
		"https:rpc.example",
		"https://rpc.example/one two",
		"http://.",
	]) {
		expect(parseRpcUrls(url)).toEqual({ ok: false });
	}
	const url = "https://rpc.example/path?access_token=abc";
	expect(parseRpcUrls(url)).toEqual({ ok: true, urls: [url] });
	for (const verifyUrl of [
		"https://rpc.example/v1/",
		"https://rpc.example/other?key=invalid",
		"https://name:secret@rpc.example/other",
	]) {
		const readEnv = reader({
			...nile,
			SENLY_TRON_NILE_API_URL: "https://rpc.example/v1",
			SENLY_TRON_NILE_VERIFY_URL: verifyUrl,
		});
		await expect(tron().connect({ readEnv, mode: "test" })).rejects.toThrow(
			"SENLY_TRON_NILE_VERIFY_URL",
		);
	}
});

test("a late success cannot reopen a rate-limited source", async () => {
	const pool = new SourcePool(
		[{ id: "base", sources: 1, budget: { requestsPerSecond: 10, burst: 2 } }],
		{ clock: () => 0, baseBackoffMs: 500 },
	);
	const signal = new AbortController().signal;
	const pending = Promise.withResolvers<string>();
	const slow = pool.request("base", 0, () => pending.promise, signal);
	await expect(
		pool.request(
			"base",
			0,
			async () => {
				throw new Error("HTTP 429");
			},
			signal,
		),
	).rejects.toMatchObject({ retryAfterMs: 500 });
	pending.resolve("previous response");
	expect(await slow).toBe("previous response");
	expect(pool.backoffRemainingMs("base", 0)).toBe(500);
});

test("invalid source settings fail before requests can wait for an impossible budget", () => {
	const network = {
		id: "base",
		sources: 1,
		budget: { requestsPerSecond: 10, burst: 1 },
	};
	for (const budget of [
		{ burst: 0 },
		{ requestsPerSecond: 0 },
		{ requestsPerSecond: NaN },
		{ burst: Infinity },
	]) {
		expect(
			() =>
				new SourcePool([
					{ ...network, budget: { ...network.budget, ...budget } },
				]),
		).toThrow(RangeError);
	}
	expect(() => new SourcePool([network, network])).toThrow("Duplicate network");
	expect(() => new SourcePool([network], { retryDelayMs: NaN })).toThrow(
		"retryDelayMs",
	);
});

test("aborting before the source runs prevents the network call", async () => {
	const pool = new SourcePool([
		{ id: "base", sources: 1, budget: { requestsPerSecond: 5, burst: 1 } },
	]);
	const controller = new AbortController();
	let requests = 0;
	const result = pool.request(
		"base",
		0,
		async () => ++requests,
		controller.signal,
	);
	controller.abort();
	await expect(result).rejects.toThrow();
	expect(requests).toBe(0);
});

test("a zero base delay stays finite during an extended rate limit", async () => {
	let nowMs = 0;
	const pool = new SourcePool(
		[{ id: "base", sources: 1, budget: { requestsPerSecond: 1, burst: 1100 } }],
		{ clock: () => nowMs, baseBackoffMs: 0 },
	);
	const signal = new AbortController().signal;
	const limited = async () => {
		throw new Error("HTTP 429");
	};
	for (let attempt = 0; attempt < 1050; attempt++) {
		await expect(
			pool.request("base", 0, limited, signal),
		).rejects.toMatchObject({ source: 0, retryAfterMs: 1 });
		nowMs++;
	}
	expect(await pool.request("base", 0, async () => "available", signal)).toBe(
		"available",
	);
});

test("Tron keeps the API key on the configured host and releases rate-limited responses", async () => {
	let request: Request | undefined;
	let discarded = false;
	const family = createTronFamily({
		networks: [
			{
				id: "nile",
				chainReference: "3448148188",
				assets: [],
				sources: [{ url: "https://rpc.example", apiKey: "private" }],
				requestBudget: { requestsPerSecond: 5, burst: 5 },
			},
		],
		async fetchFn(input, init) {
			request = new Request(input, init);
			return new Response(
				new ReadableStream({
					cancel() {
						discarded = true;
					},
				}),
				{ status: 429, headers: { "Retry-After": "2" } },
			);
		},
	});
	await expect(
		family.finalHead(
			{ network: "nile", source: 0 },
			new AbortController().signal,
		),
	).rejects.toMatchObject({ retryAfterMs: 2000 });
	expect(new URL(request!.url).origin).toBe("https://rpc.example");
	expect(request?.headers.get("TRON-PRO-API-KEY")).toBe("private");
	expect(request?.redirect).toBe("error");
	expect(discarded).toBe(true);
});

test("a repeated Solana page stops observation without advancing the cursor", async () => {
	const account = solanaSimulatedAccount(merchant);
	let responses = 0;
	const family = createSolanaFamily({
		networks: [
			{
				id: "devnet",
				genesisHash: null,
				rpcUrls: ["https://rpc.example"],
				receivingAccount: account,
				assets: [{ id: "usdc", mint: "mint", decimals: 6 }],
			},
		],
		libs: {
			token: {
				TOKEN_PROGRAM_ADDRESS: "token",
				async findAssociatedTokenPda() {
					return ["account", 0];
				},
			},
		},
		signaturePageLimit: 1,
		async fetchFn() {
			responses++;
			if (responses > 2) return Response.json({ result: [] });
			return Response.json({ result: [{ slot: 2, signature: "repeated" }] });
		},
	});
	await expect(
		family.scan(
			{
				network: "devnet",
				source: 0,
				asset: "usdc",
				recipient: account,
				after: "1",
				upTo: "3",
			},
			new AbortController().signal,
		),
	).rejects.toMatchObject({ source: 0 });
	expect(responses).toBe(2);
});

test("a malformed Tron key produces a configuration error without disclosing the key", async () => {
	const readEnv = reader({
		...nile,
		SENLY_TRON_NILE_API_KEY: "private\ncredential",
	});
	const provider = tron();
	const inspection = provider.inspect(readEnv, "test");
	expect(JSON.stringify(inspection)).not.toContain("private");
	await expect(provider.connect({ readEnv, mode: "test" })).rejects.toThrow(
		"No active Tron payment networks in test mode. Set SENLY_TRON_NILE_API_KEY to a single API key without spaces or line breaks.",
	);
});
