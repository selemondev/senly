import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ApiError, ProviderUnavailableError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWithClock } from "@/core/context/clock";
import type {
	ProviderNetworkHealthRecord,
	RecordProviderNetworkHealthInput,
} from "@/core/db/adapters/internal/provider-network-health";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createX402Facilitator,
	X402_FACILITATOR_BREAKER,
	X402_PAYMENT_IDENTIFIER,
	X402_PAYMENT_IDENTIFIER_SCHEMA,
	X402_SETTLE_TIMEOUT_MS,
	X402_VERIFY_TIMEOUT_MS,
	type X402Facilitator,
	type X402FacilitatorRequest,
} from "@/core/payments/x402/facilitator";
import {
	type ConfiguredX402Facilitator,
	readX402FacilitatorSettings,
} from "@/core/payments/x402/facilitator-settings";
import {
	assertX402Available,
	X402_HEALTH_PROVIDER,
} from "@/core/payments/x402/network-health";
import { activate } from "@/core/providers/activation";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import { createEvmAdapter } from "@/core/providers/stablecoins/evm";
import { EVM_PROVIDER_ID } from "@/core/providers/stablecoins/evm/settings";
import type {
	HexString,
	ViemModule,
	ViemPublicClient,
} from "@/core/providers/stablecoins/evm/viem-types";
import { findEvmNetworkById } from "@/core/providers/stablecoins/registry";
import { providersStartupLine } from "@/core/providers/startup-line";
import { type NeutralJobDependencies } from "@/core/queue/workers/neutral-payment-jobs";
import { handleNetworkCheck } from "@/core/queue/workers/neutral-receipts";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";

const BASE_CAIP2 = "eip155:8453";
const RECEIVING_ADDRESS = "0x1111111111111111111111111111111111111111";
const FACILITATOR_PATH = "/x402/k_path_secret_5521";
const FACILITATOR_TOKEN = "fac_token_secret_value_9137";

const LIVE_BASE_ENV = {
	NODE_ENV: "development",
	SENLY_BASE_ADDRESS: RECEIVING_ADDRESS,
	SENLY_BASE_RPC_URLS: "https://rpc.example.com",
};

const activation = (
	env: Record<string, string>,
	storedMode: "live" | "test" | null = null,
) =>
	activate({
		catalog: PROVIDER_CATALOG,
		env: Object.freeze({ ...env }),
		baseURL: null,
		storedMode,
		peers: {},
		pins: {},
	});

const logs = () => {
	const lines: Array<{ level: string; message: string; fields?: object }> = [];
	const logger = partialFake<PublicLogger>({
		info: (message, fields) => lines.push({ level: "info", message, fields }),
		warn: (message, fields) => lines.push({ level: "warn", message, fields }),
		error: (message, fields) =>
			lines.push({ level: "error", message: String(message), fields }),
	});
	return { logger, lines };
};

const settingsFor = (url: string) => {
	const settings = readX402FacilitatorSettings(
		{
			NODE_ENV: "test",
			SENLY_X402_FACILITATOR_URL: url,
			SENLY_X402_FACILITATOR_TOKEN: FACILITATOR_TOKEN,
		},
		{ mode: "test", storedMode: null },
	);
	if (settings.state !== "configured") {
		throw new Error(`facilitator settings are ${settings.state}`);
	}
	return settings;
};

const servers: Server[] = [];
const facilitators: X402Facilitator[] = [];

afterEach(async () => {
	for (const facilitator of facilitators.splice(0)) facilitator.shutdown();
	for (const server of servers.splice(0)) {
		const { promise, resolve } = Promise.withResolvers<void>();
		server.close(() => resolve());
		await promise;
	}
	vi.restoreAllMocks();
});

const listen = async (handle: RequestListener): Promise<string> => {
	const server = createServer(handle);
	servers.push(server);
	const { promise, resolve } = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", resolve);
	await promise;
	// SAFETY: a server listening on a TCP port reports an AddressInfo.
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const facilitatorFor = (
	settings: ConfiguredX402Facilitator,
	extra: {
		fetch?: (url: string, init: RequestInit) => Promise<Response>;
		timeout?: (ms: number) => AbortSignal;
	} = {},
) => {
	const output = logs();
	const facilitator = createX402Facilitator({
		settings,
		logger: output.logger,
		...extra,
	});
	facilitators.push(facilitator);
	return { facilitator, lines: output.lines };
};

const exchange: X402FacilitatorRequest = {
	paymentRequirements: {
		scheme: "exact",
		network: BASE_CAIP2,
		amount: "50000",
		asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
		payTo: RECEIVING_ADDRESS,
		maxTimeoutSeconds: 60,
		extra: { name: "USD Coin", version: "2" },
	},
	paymentPayload: {
		x402Version: 2,
		accepted: {
			scheme: "exact",
			network: BASE_CAIP2,
			amount: "50000",
			asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
			payTo: RECEIVING_ADDRESS,
			maxTimeoutSeconds: 60,
			extra: { name: "USD Coin", version: "2" },
		},
		payload: {
			signature: `0x${"cd".repeat(65)}`,
			authorization: {
				from: "0x2222222222222222222222222222222222222222",
				to: RECEIVING_ADDRESS,
				value: "50000",
				validAfter: "1795000000",
				validBefore: "1795000060",
				nonce: `0x${"ab".repeat(32)}`,
			},
		},
	},
};

describe("x402 facilitator settings (#1608)", () => {
	it("leaves x402 unavailable for an http:// facilitator on a live instance and names the variable without its value", () => {
		const url = `http://facilitator.internal:8402${FACILITATOR_PATH}`;
		const report = activation({
			...LIVE_BASE_ENV,
			SENLY_X402_FACILITATOR_URL: url,
			SENLY_X402_FACILITATOR_TOKEN: FACILITATOR_TOKEN,
		});

		expect(report.mode).toBe("live");
		expect(report.x402).toEqual({
			state: "invalid",
			origin: null,
			reasons: [
				{
					kind: "invalid_variable",
					variable: "SENLY_X402_FACILITATOR_URL",
					code: "X402_FACILITATOR_URL_NOT_HTTPS",
					fix: expect.stringContaining("https://"),
				},
			],
		});
		const line = providersStartupLine(report, {
			production: false,
			studio: false,
		});
		expect(line.message).toContain(
			"x402 unavailable: invalid_variable SENLY_X402_FACILITATOR_URL (X402_FACILITATOR_URL_NOT_HTTPS)",
		);
		for (const text of [JSON.stringify(report), line.message]) {
			expect(text).not.toContain("facilitator.internal");
			expect(text).not.toContain(FACILITATOR_PATH);
			expect(text).not.toContain(FACILITATOR_TOKEN);
		}
	});

	it("refuses http:// when the stored mode is live or NODE_ENV is production, and accepts it on a development test instance", () => {
		const url = "http://localhost:8402";
		const testInstance = {
			NODE_ENV: "development",
			SENLY_BASE_SEPOLIA_ADDRESS: RECEIVING_ADDRESS,
			SENLY_BASE_SEPOLIA_RPC_URLS: "https://rpc.example.com",
			SENLY_X402_FACILITATOR_URL: url,
		};
		expect(activation(testInstance).x402).toEqual({
			state: "configured",
			origin: "http://localhost:8402",
			reasons: [],
		});
		expect(activation(testInstance, "live").x402.state).toBe("invalid");
		expect(
			activation({ ...testInstance, NODE_ENV: "production" }).x402.state,
		).toBe("invalid");
	});

	it("reports the origin only for an https facilitator, and refuses a URL carrying credentials or a query", () => {
		const report = activation({
			...LIVE_BASE_ENV,
			SENLY_X402_FACILITATOR_URL: `https://facilitator.example.com${FACILITATOR_PATH}/`,
		});
		expect(report.x402).toEqual({
			state: "configured",
			origin: "https://facilitator.example.com",
			reasons: [],
		});
		expect(
			providersStartupLine(report, { production: true, studio: false }).message,
		).toContain("x402 facilitator https://facilitator.example.com");

		for (const url of [
			"https://user:pass@facilitator.example.com",
			"https://facilitator.example.com/?key=1",
			"ftp://facilitator.example.com",
			"not a url",
		]) {
			expect(
				activation({ ...LIVE_BASE_ENV, SENLY_X402_FACILITATOR_URL: url }).x402,
			).toMatchObject({
				state: "invalid",
				reasons: [{ code: "X402_FACILITATOR_URL_INVALID" }],
			});
		}
	});

	it("is unset when only the token is set", () => {
		expect(
			activation({
				...LIVE_BASE_ENV,
				SENLY_X402_FACILITATOR_TOKEN: FACILITATOR_TOKEN,
			}).x402,
		).toEqual({ state: "unset", origin: null, reasons: [] });
	});

	it.each([
		["a newline", "tok_k_77\nsecond_line"],
		["a control character", "tok_k_77\u0007bell"],
		["a zero-width space", "tok_k_77\u200bwide"],
	])(
		"leaves x402 unavailable for a token with %s, never prints it, and keeps the networks active",
		(_label, token) => {
			const report = activation({
				...LIVE_BASE_ENV,
				SENLY_X402_FACILITATOR_URL: "https://facilitator.example.com",
				SENLY_X402_FACILITATOR_TOKEN: token,
			});

			expect(report.x402).toEqual({
				state: "invalid",
				origin: null,
				reasons: [
					{
						kind: "invalid_variable",
						variable: "SENLY_X402_FACILITATOR_TOKEN",
						code: "X402_FACILITATOR_TOKEN_INVALID",
						fix: expect.any(String),
					},
				],
			});
			const line = providersStartupLine(report, {
				production: false,
				studio: false,
			});
			expect(line.message).toContain(
				"x402 unavailable: invalid_variable SENLY_X402_FACILITATOR_TOKEN (X402_FACILITATOR_TOKEN_INVALID)",
			);
			expect(line.level).toBe("warn");
			expect(
				report.providers
					.flatMap((provider) => provider.networks)
					.find((network) => network.id === "base")?.state,
			).toBe("active");
			for (const text of [JSON.stringify(report), line.message]) {
				expect(text).not.toContain("tok_k_77");
			}
		},
	);
});

describe("x402 facilitator client (#1608)", () => {
	it("posts v2 verify and settle bodies with the bearer token and redirect: error, and lists supported kinds", async () => {
		const seen: Array<{ url: string; init: RequestInit }> = [];
		const { facilitator } = facilitatorFor(
			settingsFor(`https://facilitator.example.com${FACILITATOR_PATH}/`),
			{
				fetch: async (url, init) => {
					seen.push({ url, init });
					if (url.endsWith("/supported")) {
						return Response.json({
							kinds: [{ x402Version: 2, scheme: "exact", network: BASE_CAIP2 }],
							extensions: [],
							signers: {},
						});
					}
					if (url.endsWith("/verify")) {
						return Response.json(
							{ isValid: false, invalidReason: "insufficient_funds" },
							{ status: 400 },
						);
					}
					return Response.json({
						success: true,
						transaction: "0xabc",
						network: BASE_CAIP2,
						payer: "0x2222222222222222222222222222222222222222",
					});
				},
			},
		);

		await expect(facilitator.supported()).resolves.toEqual({
			ok: true,
			value: [{ x402Version: 2, scheme: "exact", network: BASE_CAIP2 }],
		});
		await expect(facilitator.verify(exchange)).resolves.toEqual({
			ok: true,
			value: {
				isValid: false,
				invalidReason: "insufficient_funds",
				payer: null,
			},
		});
		await expect(facilitator.settle(exchange)).resolves.toEqual({
			ok: true,
			value: {
				success: true,
				errorReason: null,
				payer: "0x2222222222222222222222222222222222222222",
				transaction: "0xabc",
				network: BASE_CAIP2,
				amount: null,
			},
		});

		expect(seen.map(({ url, init }) => [init.method, url])).toEqual([
			["GET", `https://facilitator.example.com${FACILITATOR_PATH}/supported`],
			["POST", `https://facilitator.example.com${FACILITATOR_PATH}/verify`],
			["POST", `https://facilitator.example.com${FACILITATOR_PATH}/settle`],
		]);
		for (const { init } of seen) {
			expect(init.redirect).toBe("error");
			expect(new Headers(init.headers).get("authorization")).toBe(
				`Bearer ${FACILITATOR_TOKEN}`,
			);
		}
		expect(JSON.parse(String(seen[1]?.init.body))).toEqual({
			x402Version: 2,
			...exchange,
		});
		expect(facilitator.breaker.name).toBe(X402_FACILITATOR_BREAKER);
		expect(X402_FACILITATOR_BREAKER).toBe("x402:facilitator");
	});

	it("fails a call whose response redirects, and sends no request to the redirect target", async () => {
		let targetHits = 0;
		const target = await listen((_request, response) => {
			targetHits += 1;
			response.end(JSON.stringify({ isValid: true }));
		});
		const source = await listen((_request, response) => {
			response.writeHead(307, { location: `${target}/verify` });
			response.end();
		});
		const { facilitator, lines } = facilitatorFor(settingsFor(source));

		await expect(facilitator.verify(exchange)).resolves.toEqual({
			ok: false,
			failure: { kind: "redirected", status: null },
		});
		await expect(facilitator.settle(exchange)).resolves.toEqual({
			ok: false,
			failure: { kind: "redirected", status: null },
		});
		expect(targetHits).toBe(0);
		expect(lines.at(-1)).toMatchObject({
			level: "warn",
			fields: {
				action: "x402.facilitator_call_failed",
				details: { origin: source, endpoint: "/settle", failure: "redirected" },
			},
		});
	});

	it("uses 5 s for /verify and 15 s for /settle and maps an elapsed timeout", async () => {
		const asked: number[] = [];
		const { facilitator } = facilitatorFor(
			settingsFor("https://facilitator.example.com"),
			{
				timeout: (ms) => {
					asked.push(ms);
					return AbortSignal.abort(
						new DOMException("timed out", "TimeoutError"),
					);
				},
				fetch: async (_url, init) => {
					init.signal?.throwIfAborted();
					return Response.json({});
				},
			},
		);

		await expect(facilitator.verify(exchange)).resolves.toEqual({
			ok: false,
			failure: { kind: "timeout", status: null },
		});
		await expect(facilitator.settle(exchange)).resolves.toEqual({
			ok: false,
			failure: { kind: "timeout", status: null },
		});
		expect(asked).toEqual([X402_VERIFY_TIMEOUT_MS, X402_SETTLE_TIMEOUT_MS]);
		expect(asked).toEqual([5_000, 15_000]);
	});

	it("maps a 5xx without a verify body to server_error, logs the origin only, and opens the x402:facilitator breaker", async () => {
		let calls = 0;
		const { facilitator, lines } = facilitatorFor(
			settingsFor(`https://facilitator.example.com${FACILITATOR_PATH}`),
			{
				fetch: async () => {
					calls += 1;
					return new Response(`upstream ${FACILITATOR_TOKEN}`, {
						status: 502,
					});
				},
			},
		);

		for (let attempt = 0; attempt < 5; attempt += 1) {
			await expect(facilitator.verify(exchange)).resolves.toEqual({
				ok: false,
				failure: { kind: "server_error", status: 502 },
			});
		}
		expect(facilitator.breaker.opened).toBe(true);
		await expect(facilitator.verify(exchange)).resolves.toEqual({
			ok: false,
			failure: { kind: "circuit_open", status: null },
		});
		expect(calls).toBe(5);

		const logged = JSON.stringify(lines);
		expect(logged).toContain("https://facilitator.example.com");
		expect(logged).not.toContain(FACILITATOR_PATH);
		expect(logged).not.toContain(FACILITATOR_TOKEN);
		expect(lines).toContainEqual(
			expect.objectContaining({
				level: "error",
				message: "x402 facilitator circuit breaker opened",
			}),
		);
	});

	it("maps an unreachable facilitator and an unreadable body without echoing the URL", async () => {
		const { facilitator } = facilitatorFor(
			settingsFor(`https://facilitator.example.com${FACILITATOR_PATH}`),
			{
				fetch: async (url) => {
					if (url.endsWith("/supported")) {
						return new Response("<html>", { status: 200 });
					}
					throw new TypeError(`Unable to connect to ${url}`);
				},
			},
		);

		await expect(facilitator.supported()).resolves.toEqual({
			ok: false,
			failure: { kind: "bad_response", status: 200 },
		});
		const settled = await facilitator.settle(exchange);
		expect(settled).toEqual({
			ok: false,
			failure: { kind: "unreachable", status: null },
		});
		expect(JSON.stringify(settled)).not.toContain(FACILITATOR_PATH);
	});

	it.each([
		[
			"a payload whose authorization pays another address",
			{
				...exchange,
				paymentPayload: {
					...exchange.paymentPayload,
					payload: {
						...exchange.paymentPayload.payload,
						authorization: {
							...exchange.paymentPayload.payload.authorization,
							to: "0x3333333333333333333333333333333333333333",
						},
					},
				},
			},
		],
		[
			"a payload whose value differs from the price",
			{
				...exchange,
				paymentPayload: {
					...exchange.paymentPayload,
					payload: {
						...exchange.paymentPayload.payload,
						authorization: {
							...exchange.paymentPayload.payload.authorization,
							value: "1",
						},
					},
				},
			},
		],
		[
			"a payload with a malformed nonce",
			{
				...exchange,
				paymentPayload: {
					...exchange.paymentPayload,
					payload: {
						...exchange.paymentPayload.payload,
						authorization: {
							...exchange.paymentPayload.payload.authorization,
							nonce: "0x01",
						},
					},
				},
			},
		],
		[
			"a payload with a malformed signature",
			{
				...exchange,
				paymentPayload: {
					...exchange.paymentPayload,
					payload: {
						...exchange.paymentPayload.payload,
						signature: "0xsig",
					},
				},
			},
		],
	] as const)(
		"refuses %s before any request, so the breaker never counts it",
		async (_label, request) => {
			let calls = 0;
			const { facilitator, lines } = facilitatorFor(
				settingsFor(`https://facilitator.example.com${FACILITATOR_PATH}`),
				{
					fetch: async () => {
						calls += 1;
						return Response.json({ isValid: true });
					},
				},
			);

			for (let attempt = 0; attempt < 6; attempt += 1) {
				await expect(facilitator.verify(request)).resolves.toEqual({
					ok: false,
					failure: { kind: "invalid_request", status: null },
				});
				await expect(facilitator.settle(request)).resolves.toEqual({
					ok: false,
					failure: { kind: "invalid_request", status: null },
				});
			}
			expect(calls).toBe(0);
			expect(facilitator.breaker.opened).toBe(false);
			await expect(facilitator.verify(exchange)).resolves.toEqual({
				ok: true,
				value: { isValid: true, invalidReason: null, payer: null },
			});
			expect(JSON.stringify(lines)).not.toContain(
				request.paymentPayload.payload.signature,
			);
		},
	);

	it("forwards the payment-identifier extension and refuses any other extension before a request", async () => {
		const bodies: string[] = [];
		const { facilitator } = facilitatorFor(
			settingsFor(`https://facilitator.example.com${FACILITATOR_PATH}`),
			{
				fetch: async (_url, init) => {
					bodies.push(String(init.body));
					return Response.json({ isValid: true });
				},
			},
		);
		const identified = {
			...exchange,
			paymentPayload: {
				...exchange.paymentPayload,
				extensions: {
					[X402_PAYMENT_IDENTIFIER]: {
						info: { required: false, id: "pay_7d5d747be160e280504c099d" },
						schema: X402_PAYMENT_IDENTIFIER_SCHEMA,
					},
				},
			},
		};
		await expect(facilitator.verify(identified)).resolves.toMatchObject({
			ok: true,
		});
		expect(JSON.parse(bodies[0]!).paymentPayload.extensions).toEqual(
			identified.paymentPayload.extensions,
		);
		const sponsored = {
			...exchange,
			paymentPayload: {
				...exchange.paymentPayload,
				extensions: {
					...identified.paymentPayload.extensions,
					eip2612GasSponsoring: { info: {}, schema: {} },
				},
			},
		};
		// SAFETY: the test sends an extension the payload type does not allow, as an untrusted caller would.
		const untyped = sponsored as typeof identified;
		await expect(facilitator.verify(untyped)).resolves.toEqual({
			ok: false,
			failure: { kind: "invalid_request", status: null },
		});
		expect(bodies).toHaveLength(1);
	});
});

const abiString = (value: string): HexString => {
	const bytes = Buffer.from(value, "utf8").toString("hex");
	const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
	return `0x${(32).toString(16).padStart(64, "0")}${(bytes.length / 2)
		.toString(16)
		.padStart(64, "0")}${padded}`;
};

const networkCheck = (facilitator: X402Facilitator | null) => {
	const net = findEvmNetworkById("base");
	if (!net) throw new Error("Missing base registry network");
	let tokenReads = 0;
	const client = partialFake<ViemPublicClient>({
		getChainId: async () => {
			throw new ProviderUnavailableError({ source: 0 });
		},
		call: async ({ data }) => {
			tokenReads += 1;
			const selector = data.slice(0, 10).toLowerCase();
			if (selector === "0x06fdde03") return { data: abiString("USD Coin") };
			if (selector === "0x54fd4d50") return { data: abiString("2") };
			return { data: undefined };
		},
	});
	const viem: ViemModule = {
		createPublicClient: () => client,
		http: () => ({}),
		parseAbiItem: () => ({ type: "event", name: "Transfer" }),
		decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
	};
	const adapter = createEvmAdapter({
		viem,
		networks: [
			{
				network: net,
				receivingAccount: RECEIVING_ADDRESS,
				rpcUrls: ["https://rpc-0.internal"],
				assets: net.assets,
			},
		],
	});
	const rows = new Map<string, ProviderNetworkHealthRecord>();
	const health = {
		findProviderNetworkHealth: async (provider: string, network: string) =>
			rows.get(`${provider}:${network}`) ?? null,
		recordProviderNetworkHealth: async (
			input: RecordProviderNetworkHealthInput,
		) => {
			const key = `${input.provider}:${input.network}`;
			const existing = rows.get(key) ?? null;
			if (input.outcome !== "inconclusive") {
				const healthy = input.outcome === "passed";
				rows.set(key, {
					provider: input.provider,
					network: input.network,
					status: healthy ? "healthy" : "unhealthy",
					code: healthy ? null : input.code,
					checked_at: input.checkedAt,
					healthy_since: healthy ? input.checkedAt : null,
					outage_started_at: healthy ? null : input.checkedAt,
					updated_at: input.checkedAt,
				});
			}
			return {
				record: rows.get(key) ?? null,
				previousStatus: existing?.status ?? null,
				previousOutageStartedAt: existing?.outage_started_at ?? null,
				transition: "unchanged" as const,
				outageDurationMs: 0,
			};
		},
	};
	const deps: NeutralJobDependencies = {
		context: partialFake<PaymentContext>({
			paymentRegistry: new ProviderRegistry(null, {
				settings: { retries: 0 },
			}).register(adapter),
			logger: logs().logger,
			x402Facilitator: facilitator,
		}),
		adapter: partialFake<DBAdapter>({
			transaction: async (callback) =>
				callback(partialFake<DBTransactionAdapter>({})),
		}),
		internalAdapter: partialFake<InternalAdapter>({
			...health,
			createEvent: async (event) =>
				partialFake({ id: "evt_1", type: event.type, data: event.data }),
		}),
		apiVersion: DEFAULT_VERSION,
	};
	const run = (job: { x402_origin?: string | null } = {}) =>
		runWithClock(
			{ now: () => new Date("2026-11-28T10:00:00.000Z"), testClockId: null },
			() =>
				handleNetworkCheck(
					{ provider: EVM_PROVIDER_ID, network: "base", slug: "base", ...job },
					deps,
				),
		);
	return { run, health, rows, tokenReads: () => tokenReads };
};

const supportedFacilitator = (kinds: readonly object[]) => {
	const supportedCalls: string[] = [];
	const { facilitator } = facilitatorFor(
		settingsFor("https://facilitator.example.com"),
		{
			fetch: async (url) => {
				supportedCalls.push(url);
				return Response.json({ kinds, extensions: [], signers: {} });
			},
		},
	);
	return { facilitator, supportedCalls };
};

describe("x402 activation in network-check (#1608)", () => {
	it("makes no facilitator request and reads nothing for x402 while SENLY_X402_FACILITATOR_URL is unset", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const unset = readX402FacilitatorSettings(
			{ ...LIVE_BASE_ENV, SENLY_X402_FACILITATOR_TOKEN: FACILITATOR_TOKEN },
			{ mode: "live", storedMode: null },
		);
		expect(unset).toEqual({ state: "unset" });

		const check = networkCheck(null);
		const result = await check.run();

		expect(result.x402).toBeNull();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(check.rows.has(`${X402_HEALTH_PROVIDER}:${BASE_CAIP2}`)).toBe(false);
		const handler = vi.fn(async () => new Response("quote"));
		const refusal = await assertX402Available(
			{ facilitator: null, health: check.health },
			BASE_CAIP2,
		)
			.then(handler)
			.catch((error: Error) => error);
		expect(refusal).toBeInstanceOf(ApiError);
		expect(refusal).toMatchObject({
			errorCode: "PAYMENT_NETWORK_UNAVAILABLE",
			statusCode: 503,
		});
		expect(handler).not.toHaveBeenCalled();
	});

	it("answers 503 without running the handler when /supported lacks exact v2 for Base", async () => {
		const { facilitator, supportedCalls } = supportedFacilitator([
			{ x402Version: 1, scheme: "exact", network: BASE_CAIP2 },
			{ x402Version: 2, scheme: "exact", network: "eip155:84532" },
			{ x402Version: 2, scheme: "upto", network: BASE_CAIP2 },
		]);
		const check = networkCheck(facilitator);

		const result = await check.run();

		expect(supportedCalls).toEqual([
			"https://facilitator.example.com/supported",
		]);
		expect(result.x402).toMatchObject({
			network: BASE_CAIP2,
			outcome: "failed",
			code: "X402_FACILITATOR_KIND_MISSING",
			status: "unhealthy",
		});
		const handler = vi.fn(async () => new Response("quote"));
		const refusal = await assertX402Available(
			{ facilitator, health: check.health },
			BASE_CAIP2,
		)
			.then(handler)
			.catch((error: Error) => error);
		expect(refusal).toBeInstanceOf(ApiError);
		expect(refusal).toMatchObject({
			errorCode: "PAYMENT_NETWORK_UNAVAILABLE",
			statusCode: 503,
			context: { network: BASE_CAIP2, code: "X402_FACILITATOR_KIND_MISSING" },
		});
		expect(handler).not.toHaveBeenCalled();
	});

	it("marks Base healthy and lets the handler run when /supported lists exact v2 for Base", async () => {
		const { facilitator } = supportedFacilitator([
			{ x402Version: 2, scheme: "exact", network: BASE_CAIP2 },
		]);
		const check = networkCheck(facilitator);

		const result = await check.run();

		expect(check.tokenReads()).toBeGreaterThan(0);
		expect(result.x402).toMatchObject({ outcome: "passed", status: "healthy" });
		const handler = vi.fn(async () => new Response("quote"));
		await assertX402Available(
			{ facilitator, health: check.health },
			BASE_CAIP2,
		);
		await handler();
		expect(handler).toHaveBeenCalledOnce();
	});

	it("marks a stale healthy row unhealthy when a facilitator whose /supported never answered replaces the one that passed", async () => {
		const { facilitator } = facilitatorFor(
			settingsFor("https://new-facilitator.example.com"),
			{
				fetch: async () => {
					throw new TypeError("connection refused");
				},
			},
		);
		const check = networkCheck(facilitator);
		await check.health.recordProviderNetworkHealth({
			provider: X402_HEALTH_PROVIDER,
			network: BASE_CAIP2,
			outcome: "passed",
			code: null,
			checkedAt: new Date("2026-11-28T09:00:00.000Z"),
		});

		const result = await check.run({
			x402_origin: "https://old-facilitator.example.com",
		});

		expect(result.x402).toMatchObject({
			outcome: "failed",
			code: "X402_FACILITATOR_UNAVAILABLE",
			status: "unhealthy",
			origin: "https://old-facilitator.example.com",
		});
		await expect(
			assertX402Available({ facilitator, health: check.health }, BASE_CAIP2),
		).rejects.toMatchObject({ statusCode: 503 });
	});

	it("keeps the row healthy while the facilitator that last passed does not answer, and records the origin that passed", async () => {
		let up = true;
		const { facilitator } = facilitatorFor(
			settingsFor("https://facilitator.example.com"),
			{
				fetch: async () => {
					if (!up) throw new TypeError("connection refused");
					return Response.json({
						kinds: [{ x402Version: 2, scheme: "exact", network: BASE_CAIP2 }],
					});
				},
			},
		);
		const check = networkCheck(facilitator);

		const passed = await check.run();
		expect(passed.x402).toMatchObject({
			outcome: "passed",
			origin: "https://facilitator.example.com",
		});

		up = false;
		const later = await check.run({ x402_origin: passed.x402?.origin ?? null });
		expect(later.x402).toMatchObject({
			outcome: "inconclusive",
			code: "X402_FACILITATOR_UNAVAILABLE",
			status: "healthy",
			origin: "https://facilitator.example.com",
		});
	});
});
