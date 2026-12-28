import { expect, test } from "vitest";

import {
	evm,
	evmSimulatedAccount,
	isPublicRpcHost,
	parseRpcUrls,
	toEip55Address,
} from "../../src/evm";
import { solana, solanaSimulatedAccount } from "../../src/solana";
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
		expect.objectContaining({ kind: "invalid_variable", code: "ASSETS_EMPTY" }),
	);
});

test.each([
	{
		provider: evm(),
		prefix: "EVM_LOCAL",
		account: evmSimulatedAccount(merchant),
		env: { SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545" },
	},
	{
		provider: solana(),
		prefix: "SOLANA_LOCAL",
		account: solanaSimulatedAccount(merchant),
		env: { SENLY_SOLANA_LOCAL_RPC_URLS: "http://127.0.0.1:8899" },
	},
	{
		provider: tron(),
		prefix: "TRON_NILE",
		account: nile.SENLY_TRON_NILE_ADDRESS,
		env: nile,
	},
])(
	"$prefix registers a USD transfer and observation adapter",
	async ({ provider, prefix, account, env }) => {
		const readEnv = reader({
			...env,
			[`SENLY_${prefix}_ADDRESS`]:
				prefix === "EVM_LOCAL" ? toEip55Address(account) : account,
		});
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

test("a changed destination permits observation only for the pinned account", async () => {
	const provider = tron();
	const readEnv = reader(nile);
	const previous = tronSimulatedAccount(new TextEncoder().encode("previous"));
	const network = provider
		.catalog()
		.networks.find((item) => item.slug === "tron_nile");
	if (!network) throw new Error("Missing test network");
	const pins = { [network.id]: previous };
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
	expect(watcher.describe().networks).toMatchObject([{ accounts: [previous] }]);
});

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
