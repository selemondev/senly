import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { afterEach, describe, expect, it, vi } from "vitest";

import { activate } from "@/core/providers/activation";
import { loadProviders, readProviderEnvironment } from "@/core/providers/load";
import { providersStartupLine } from "@/core/providers/startup-line";
import type {
	Catalog,
	CatalogEntry,
	NetworkReport,
	PeerResult,
} from "@/core/providers/types";

const COLLECT = {
	NODE_ENV: "test",
	DARAJA_CONSUMER_KEY: "ck_acme_7f3a",
	DARAJA_CONSUMER_SECRET: "cs_acme_91bd",
	DARAJA_BUSINESS_SHORT_CODE: "600123",
	DARAJA_PASS_KEY: "pk_acme_c42e",
};

const NO_PEERS: Readonly<Record<string, PeerResult>> = {};
const NO_PINS: Readonly<Record<string, string>> = {};

const run = (
	env: Record<string, string>,
	options: {
		catalog?: Catalog;
		baseURL?: string | null;
		storedMode?: "live" | "test" | null;
		peers?: Readonly<Record<string, PeerResult>>;
	} = {},
) =>
	activate({
		catalog: options.catalog ?? PROVIDER_CATALOG,
		env,
		baseURL: options.baseURL ?? null,
		storedMode: options.storedMode ?? null,
		peers: options.peers ?? NO_PEERS,
		pins: NO_PINS,
	});

const mpesa = (
	env: Record<string, string>,
	baseURL: string | null = null,
): NetworkReport => {
	const network = run(env, { baseURL }).providers[0]?.networks[0];
	if (!network) throw new Error("the catalogue has no M-PESA network");
	return network;
};

const coinEntry = (peers: CatalogEntry["peers"] = []): CatalogEntry => ({
	key: "coin",
	name: "Coin",
	adapterId: "COIN",
	browserTransports: [],
	variables: [{ name: "SENLY_COIN_ADDRESS", secret: false }],
	peers,
	networks: [
		{
			id: "coin:1",
			slug: "coin",
			name: "Coin",
			assets: [
				{ symbol: "USDC", unit: "USD" },
				{ symbol: "USDT", unit: "USD" },
			],
			assetSelection: true,
			receivingAccountVariable: null,
			mode: () => "test",
			required: {
				name: "collect",
				port: "collect",
				warnWhenUnset: false,
				requirements: [{ kind: "all", variables: ["SENLY_COIN_ADDRESS"] }],
			},
			optional: [],
			validate: () => [],
		},
	],
});

describe("M-PESA activation", () => {
	it("leaves M-PESA unset and names the four collect variables when none is set", () => {
		const report = run({ NODE_ENV: "test" });

		expect(report.mode).toBe("none");
		expect(report.providers[0]?.status).toBe("inactive");
		expect(report.providers[0]?.networks[0]).toMatchObject({
			state: "unset",
			reasons: [
				{ kind: "missing_variable", variable: "DARAJA_CONSUMER_KEY" },
				{ kind: "missing_variable", variable: "DARAJA_CONSUMER_SECRET" },
				{ kind: "missing_variable", variable: "DARAJA_BUSINESS_SHORT_CODE" },
				{ kind: "missing_variable", variable: "DARAJA_PASS_KEY" },
			],
		});
	});

	it("keeps collection active and warns with every refund variable when none is set", () => {
		const network = mpesa(COLLECT);

		expect(network.ports).toEqual(["collect"]);
		expect(network.warnings).toEqual([
			{ kind: "missing_variable", variable: "DARAJA_INITIATOR_NAME" },
			{
				kind: "missing_variable",
				variable: "DARAJA_SECURITY_CREDENTIAL",
				alternatives: ["DARAJA_INITIATOR_PASSWORD"],
			},
		]);
	});

	it("names DARAJA_PASS_KEY as missing_variable when only it is missing", () => {
		const { DARAJA_PASS_KEY: _, ...env } = COLLECT;

		expect(mpesa(env)).toMatchObject({
			state: "incomplete",
			reasons: [{ kind: "missing_variable", variable: "DARAJA_PASS_KEY" }],
		});
	});

	it("counts an empty or whitespace-only variable as missing", () => {
		expect(mpesa({ ...COLLECT, DARAJA_PASS_KEY: "  " }).reasons).toEqual([
			{ kind: "missing_variable", variable: "DARAJA_PASS_KEY" },
		]);
	});

	it("activates collection, refunds and payouts from the primary app", () => {
		const network = mpesa({
			...COLLECT,
			DARAJA_INITIATOR_NAME: "acme_api",
			DARAJA_INITIATOR_PASSWORD: "init_pw_55",
		});

		expect(network).toMatchObject({
			state: "active",
			mode: "test",
			ports: ["collect", "refund", "payout"],
			warnings: [],
		});
	});

	it.each([
		[
			{ DARAJA_INITIATOR_NAME: "acme_api" },
			{
				kind: "missing_variable",
				variable: "DARAJA_SECURITY_CREDENTIAL",
				alternatives: ["DARAJA_INITIATOR_PASSWORD"],
			},
		],
		[
			{ DARAJA_INITIATOR_PASSWORD: "init_pw_55" },
			{ kind: "missing_variable", variable: "DARAJA_INITIATOR_NAME" },
		],
	])(
		"keeps collection active and warns when the refund pair is half set (%o)",
		(extra, missing) => {
			const network = mpesa({ ...COLLECT, ...extra });

			expect(network.state).toBe("active");
			expect(network.ports).toEqual(["collect"]);
			expect(network.warnings).toEqual([missing]);
		},
	);

	it("turns payouts off and warns when the B2C app has a key and no secret", () => {
		const network = mpesa({
			...COLLECT,
			DARAJA_INITIATOR_NAME: "acme_api",
			DARAJA_SECURITY_CREDENTIAL: "cred_9x",
			DARAJA_B2C_CONSUMER_KEY: "b2c_ck_1",
		});

		expect(network.ports).toEqual(["collect", "refund"]);
		expect(network.warnings).toEqual([
			{ kind: "missing_variable", variable: "DARAJA_B2C_CONSUMER_SECRET" },
		]);
	});

	it.each([
		["DARAJA_BUSINESS_SHORT_CODE", "174379"],
		[
			"DARAJA_PASS_KEY",
			"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919",
		],
	])(
		"gives invalid_variable for the sandbox %s with DARAJA_ENVIRONMENT=production",
		(variable, value) => {
			const network = mpesa({
				...COLLECT,
				NODE_ENV: "staging",
				SENLY_URL: "https://billing.acme.co.ke",
				DARAJA_ENVIRONMENT: "production",
				[variable]: value,
			});

			expect(network.state).toBe("invalid");
			expect(network.reasons).toEqual([
				expect.objectContaining({
					kind: "invalid_variable",
					variable,
					fix: expect.stringContaining("NODE_ENV"),
				}),
			]);
		},
	);

	it.each(["development", "dev", "test"])(
		"refuses DARAJA_ENVIRONMENT=production under NODE_ENV=%s",
		(nodeEnv) => {
			expect(
				mpesa({
					...COLLECT,
					NODE_ENV: nodeEnv,
					DARAJA_ENVIRONMENT: "production",
				}).reasons,
			).toEqual([
				{
					kind: "invalid_variable",
					variable: "DARAJA_ENVIRONMENT",
					code: "DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION",
					fix: "Set NODE_ENV to production to use the production Daraja host, or set DARAJA_ENVIRONMENT to sandbox.",
				},
			]);
		},
	);

	it("lists sandbox and production in the fix for an unknown DARAJA_ENVIRONMENT", () => {
		expect(mpesa({ ...COLLECT, DARAJA_ENVIRONMENT: "live" }).reasons).toEqual([
			{
				kind: "invalid_variable",
				variable: "DARAJA_ENVIRONMENT",
				code: "DARAJA_ENVIRONMENT_UNKNOWN",
				fix: "Set DARAJA_ENVIRONMENT to sandbox or production, or remove it to follow NODE_ENV.",
			},
		]);
	});

	it("accepts the sandbox shortcode on the sandbox host", () => {
		expect(
			mpesa({
				...COLLECT,
				NODE_ENV: "production",
				SENLY_URL: "https://billing.acme.co.ke",
				DARAJA_ENVIRONMENT: "sandbox",
				DARAJA_BUSINESS_SHORT_CODE: "174379",
			}).state,
		).toBe("active");
	});

	it("blocks every network with instance_mode_changed when the stored mode differs", () => {
		const report = run(COLLECT, { storedMode: "live" });

		expect(report.mode).toBe("test");
		expect(report.providers[0]?.networks[0]).toMatchObject({
			state: "mode_blocked",
			reasons: [{ kind: "instance_mode_changed", stored: "live" }],
		});
	});
});

describe("callback base URL in production", () => {
	const PRODUCTION = {
		...COLLECT,
		NODE_ENV: "production",
		DARAJA_ENVIRONMENT: "sandbox",
	};

	it("keeps M-PESA active with an https baseURL and no SENLY_URL", () => {
		expect(mpesa(PRODUCTION, "https://billing.acme.co.ke").state).toBe(
			"active",
		);
	});

	it("names baseURL as invalid_variable when the option is http, even with an https SENLY_URL", () => {
		expect(
			mpesa(
				{ ...PRODUCTION, SENLY_URL: "https://billing.acme.co.ke" },
				"http://billing.acme.co.ke",
			).reasons,
		).toEqual([
			expect.objectContaining({
				kind: "invalid_variable",
				variable: "baseURL",
				code: "CALLBACK_URL_NOT_HTTPS",
			}),
		]);
	});

	it("names SENLY_URL as missing_variable when neither is set", () => {
		expect(mpesa(PRODUCTION)).toMatchObject({
			state: "incomplete",
			reasons: [{ kind: "missing_variable", variable: "SENLY_URL" }],
		});
	});

	it("names SENLY_URL as invalid_variable when it is http, with DARAJA_ENVIRONMENT=sandbox", () => {
		expect(
			mpesa({ ...PRODUCTION, SENLY_URL: "http://billing.acme.co.ke" }).reasons,
		).toEqual([
			expect.objectContaining({
				kind: "invalid_variable",
				variable: "SENLY_URL",
				code: "CALLBACK_URL_NOT_HTTPS",
			}),
		]);
	});

	it("needs no https base outside production", () => {
		expect(mpesa(COLLECT, "http://localhost:3000").state).toBe("active");
	});
});

describe("SENLY_<SLUG>_ASSETS", () => {
	const catalog = [coinEntry()];
	const coin = (assets?: string) => {
		const env: Record<string, string> =
			assets === undefined
				? { SENLY_COIN_ADDRESS: "acct_1" }
				: { SENLY_COIN_ADDRESS: "acct_1", SENLY_COIN_ASSETS: assets };
		return run(env, { catalog }).providers[0]?.networks[0];
	};

	it.each([
		["", "ASSETS_EMPTY"],
		["   ", "ASSETS_EMPTY"],
		["USDC,,USDT", "ASSETS_ENTRY_EMPTY"],
		["USDC,", "ASSETS_ENTRY_EMPTY"],
		["USDC, USDC", "ASSETS_DUPLICATE"],
		["USDC,DAI", "ASSETS_UNKNOWN"],
	])("gives invalid_variable for %j", (value, code) => {
		expect(coin(value)).toMatchObject({
			state: "invalid",
			reasons: [
				{ kind: "invalid_variable", variable: "SENLY_COIN_ASSETS", code },
			],
		});
	});

	it("activates only the listed assets", () => {
		expect(coin(" USDT ")).toMatchObject({ state: "active", assets: ["USDT"] });
	});

	it("activates every asset when the variable is absent", () => {
		expect(coin()).toMatchObject({ state: "active", assets: ["USDC", "USDT"] });
	});
});

describe("provider loader", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("reports missing_package with the four install lines and keeps other providers active", async () => {
		const catalog = [
			...PROVIDER_CATALOG,
			coinEntry([
				{
					name: "senly-test-missing-peer",
					range: "^1.0.0",
					purpose: "Coin payments",
					load: () => {
						// SAFETY: widens the specifier so TypeScript does not statically resolve this intentionally absent peer.
						return import("senly-test-missing-peer" as string);
					},
				},
			]),
		];

		const report = await loadProviders({
			catalog,
			env: { ...COLLECT, SENLY_COIN_ADDRESS: "acct_1" },
			baseURL: null,
			storedMode: null,
		});

		const daraja = report.providers.find(
			(provider) => provider.key === "daraja",
		);
		const coin = report.providers.find((provider) => provider.key === "coin");
		expect(daraja?.status).toBe("active");
		expect(coin?.status).toBe("inactive");
		expect(coin?.networks[0]).toMatchObject({
			state: "peer_missing",
			reasons: [
				{
					kind: "missing_package",
					package: "senly-test-missing-peer",
					install: {
						npm: "npm install senly-test-missing-peer",
						pnpm: "pnpm add senly-test-missing-peer",
						yarn: "yarn add senly-test-missing-peer",
						bun: "bun add senly-test-missing-peer",
					},
				},
			],
		});
	});

	it("reports a package load failure by package name and error class, never the message", async () => {
		const report = await loadProviders({
			catalog: [
				coinEntry([
					{
						name: "coin-lib",
						range: "^1.0.0",
						purpose: "Coin payments",
						load: async () => {
							throw new TypeError("coin-lib read key sk_live_51Hx");
						},
					},
				]),
			],
			env: { SENLY_COIN_ADDRESS: "acct_1" },
			baseURL: null,
			storedMode: null,
		});
		const line = providersStartupLine(report, {
			production: true,
			studio: false,
		}).message;

		expect(report.providers[0]?.networks[0]?.reasons).toEqual([
			{
				kind: "package_load_failed",
				package: "coin-lib",
				errorClass: "TypeError",
			},
		]);
		expect(line).toBe(
			"Payment providers: Coin inactive: package_load_failed coin-lib (TypeError).",
		);
		expect(JSON.stringify(report)).not.toContain("sk_live_51Hx");
	});

	it("never loads the package of a provider without complete variables", async () => {
		const load = vi.fn(async () => ({}));

		await loadProviders({
			catalog: [
				coinEntry([
					{ name: "coin-lib", range: "^1.0.0", purpose: "Coin payments", load },
				]),
			],
			env: { SENLY_COIN_ASSETS: "USDC" },
			baseURL: null,
			storedMode: null,
		});

		expect(load).not.toHaveBeenCalled();
	});

	it("keeps only catalogue-named variables in a frozen object with no prototype", () => {
		vi.stubEnv("DARAJA_PASS_KEY", "pk_acme_c42e");
		vi.stubEnv("DATABASE_URL", "postgres://acme");

		const snapshot = readProviderEnvironment(PROVIDER_CATALOG);

		expect(Object.getPrototypeOf(snapshot)).toBeNull();
		expect(Object.isFrozen(snapshot)).toBe(true);
		expect(snapshot.DARAJA_PASS_KEY).toBe("pk_acme_c42e");
		expect(Object.keys(snapshot)).not.toContain("DATABASE_URL");
	});

	it("serialises a report that holds no environment value", async () => {
		const env = {
			...COLLECT,
			NODE_ENV: "production",
			DARAJA_BUSINESS_SHORT_CODE: "174379",
			SENLY_URL: "http://billing.acme.internal",
			DARAJA_INITIATOR_NAME: "acme_api",
			DARAJA_B2C_CONSUMER_KEY: "b2c_ck_1",
			SENLY_COIN_ADDRESS: "acct_1",
			SENLY_COIN_ASSETS: "USDC,DAI",
		};

		const report = await loadProviders({
			catalog: [...PROVIDER_CATALOG, coinEntry()],
			env,
			baseURL: null,
			storedMode: null,
		});
		const serialised = JSON.stringify(report);
		const line = providersStartupLine(report, {
			production: true,
			studio: false,
		}).message;

		for (const [name, value] of Object.entries(env)) {
			if (name === "NODE_ENV") continue;
			expect(serialised).not.toContain(value);
			expect(line).not.toContain(value);
		}
	});

	it("gives the same report for plain peers with a polluted Object.prototype", () => {
		const clean = run(COLLECT, { peers: {} });
		interface PollutedPeerPrototype {
			mpesa?: {
				kind: string;
				package: string;
				errorClass: string;
			};
		}
		// SAFETY: temporarily mutates Object.prototype to verify prototype-pollution immunity, restored in finally.
		const prototype = Object.prototype as PollutedPeerPrototype;
		prototype.mpesa = {
			kind: "package_load_failed",
			package: "polluted",
			errorClass: "Error",
		};
		try {
			const polluted = run(COLLECT, { peers: {} });

			expect(polluted.providers[0]?.networks[0]?.state).toBe("active");
			expect(polluted).toEqual(clean);
		} finally {
			delete prototype.mpesa;
		}
	});

	it("gives the same result with a polluted Object.prototype", async () => {
		const pollution = {
			DARAJA_PASS_KEY: "pk_polluted",
			DARAJA_INITIATOR_NAME: "polluted_api",
			DARAJA_SECURITY_CREDENTIAL: "polluted_cred",
			DARAJA_ENVIRONMENT: "production",
		};
		const { DARAJA_PASS_KEY: _, ...env } = COLLECT;
		for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
		for (const name of Object.keys(pollution)) vi.stubEnv(name, undefined);
		const clean = await loadProviders({
			catalog: PROVIDER_CATALOG,
			env: readProviderEnvironment(PROVIDER_CATALOG),
			baseURL: null,
			storedMode: null,
		});

		interface PollutedEnvPrototype {
			DARAJA_PASS_KEY?: string;
			DARAJA_INITIATOR_NAME?: string;
			DARAJA_SECURITY_CREDENTIAL?: string;
			DARAJA_ENVIRONMENT?: string;
		}
		// SAFETY: temporarily mutates Object.prototype to verify prototype-pollution immunity, restored in finally.
		const prototype = Object.prototype as PollutedEnvPrototype;
		Object.assign(prototype, pollution);
		try {
			const snapshot = readProviderEnvironment(PROVIDER_CATALOG);
			const polluted = await loadProviders({
				catalog: PROVIDER_CATALOG,
				env: snapshot,
				baseURL: null,
				storedMode: null,
			});

			expect(Object.keys(snapshot)).not.toContain("DARAJA_PASS_KEY");
			expect(polluted).toEqual(clean);
			expect(polluted.providers[0]?.networks[0]?.reasons).toEqual([
				{ kind: "missing_variable", variable: "DARAJA_PASS_KEY" },
			]);
		} finally {
			delete prototype.DARAJA_PASS_KEY;
			delete prototype.DARAJA_INITIATOR_NAME;
			delete prototype.DARAJA_SECURITY_CREDENTIAL;
			delete prototype.DARAJA_ENVIRONMENT;
		}
	});
});

describe("receiving account pins", () => {
	const PINNED = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
	const CHANGED = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

	const baseSepolia = (
		address: string,
		pins: Readonly<Record<string, string>>,
	): NetworkReport | undefined =>
		activate({
			catalog: PROVIDER_CATALOG,
			env: Object.freeze({
				NODE_ENV: "test",
				SENLY_BASE_SEPOLIA_ADDRESS: address,
				SENLY_BASE_SEPOLIA_RPC_URLS: "https://rpc.example.com",
			}),
			baseURL: null,
			storedMode: null,
			peers: NO_PEERS,
			pins,
		})
			.providers.flatMap((provider) => provider.networks)
			.find((network) => network.id === "base-sepolia");

	it("activates the network when the environment address is the pinned one", () => {
		expect(baseSepolia(PINNED, { "EVM:base-sepolia": PINNED })).toMatchObject({
			state: "active",
			reasons: [],
		});
	});

	it("reports only receiving_account_changed, with no ports or warnings, when the environment address differs from the pin", () => {
		expect(baseSepolia(CHANGED, { "EVM:base-sepolia": PINNED })).toEqual(
			expect.objectContaining({
				state: "account_pending",
				ports: [],
				reasons: [{ kind: "receiving_account_changed" }],
				warnings: [],
			}),
		);
	});

	it("treats an address that differs from the pin only in letter case as the same account", () => {
		expect(
			baseSepolia(PINNED, { "EVM:base-sepolia": PINNED.toLowerCase() }),
		).toMatchObject({ state: "active" });
		expect(
			baseSepolia(PINNED, {
				"EVM:base-sepolia": PINNED.toUpperCase().replace("0X", "0x"),
			}),
		).toMatchObject({ state: "active" });
	});

	it("activates the changed address once accept-account has pinned it", () => {
		expect(baseSepolia(CHANGED, { "EVM:base-sepolia": CHANGED })).toMatchObject(
			{
				state: "active",
			},
		);
	});
});
