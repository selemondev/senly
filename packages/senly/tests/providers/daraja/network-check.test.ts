import { Buffer } from "node:buffer";

import { DARAJA_CATALOG_NETWORK } from "@senly/provider/catalog";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkProviderNetworks } from "@/core/context/init";
import type { NetworkCheckInput } from "@/core/payments/contract";
import {
	foldNetworkChecks,
	type NetworkCheckRow,
	runNetworkChecks,
} from "@/core/providers/check";
import type { ProvidersReport } from "@/core/providers/types";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import { routeProbe } from "@/test-support/payment-registry";

type Respond = (url: string, init: RequestInit) => Promise<Response>;

async function check(respond: Respond, mode: "test" | "live" = "test") {
	vi.stubGlobal("fetch", respond);
	const mobile = testDarajaProvider({
		...darajaFixtureEnv(),
		DARAJA_CONSUMER_KEY: "check-key",
		DARAJA_CONSUMER_SECRET: "check-secret",
		DARAJA_BUSINESS_SHORT_CODE: "600001",
		DARAJA_INITIATOR_NAME: undefined,
		DARAJA_SECURITY_CREDENTIAL: undefined,
	});
	const result = await checkProviderNetworks({
		baseURL: "https://merchant.example",
		providers: { mobile },
		mode,
		timeoutMs: 200,
	});
	return result.networks;
}

describe("Daraja network check", () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each([
		{ mode: "test" as const, host: "sandbox.safaricom.co.ke" },
		{ mode: "live" as const, host: "api.safaricom.co.ke" },
	])(
		"uses the collect keys for one OAuth request in $mode mode",
		async ({ mode, host }) => {
			const requests: {
				url: string;
				authorization: string | null;
				method?: string;
			}[] = [];
			const result = await check(async (url, init) => {
				requests.push({
					url: String(url),
					authorization: new Headers(init.headers).get("authorization"),
					method: init.method,
				});
				return Response.json({ access_token: "token", expires_in: "3599" });
			}, mode);
			expect(result).toMatchObject([
				{ provider: "mobile", network: "mpesa", outcome: "passed" },
			]);
			expect(requests).toEqual([
				{
					url: `https://${host}/oauth/v1/generate?grant_type=client_credentials`,
					method: "GET",
					authorization: `Basic ${Buffer.from("check-key:check-secret").toString("base64")}`,
				},
			]);
		},
	);

	it.each([400, 401])(
		"fails when Daraja rejects the keys with %i",
		async (status) => {
			const result = await check(
				async () => new Response("denied", { status }),
			);
			expect(result).toMatchObject([
				{ outcome: "failed", code: "DARAJA_CREDENTIALS_REJECTED" },
			]);
		},
	);

	it.each<[string, Respond]>([
		[
			"the request throws",
			async () => {
				throw new TypeError("fetch failed");
			},
		],
		["Daraja answers 503", async () => new Response("busy", { status: 503 })],
		["the answer holds no token", async () => Response.json({})],
		[
			"the token is malformed",
			async () => Response.json({ access_token: "invalid token" }),
		],
	])("is inconclusive when %s", async (_name, respond) => {
		const fetch = vi.fn(respond);
		const result = await check(fetch);
		expect(result).toMatchObject([{ outcome: "inconclusive" }]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("cancels an unanswered token request at the doctor deadline", async () => {
		const signals: AbortSignal[] = [];
		const result = await check((_url, init) => {
			const { promise, reject } = Promise.withResolvers<Response>();
			if (init.signal) signals.push(init.signal);
			init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
			return promise;
		});
		expect(result).toMatchObject([
			{ outcome: "inconclusive", code: "timeout" },
		]);
		expect(signals.map((signal) => signal.aborted)).toEqual([true]);
	});
});

const row = (
	network: string,
	outcome: NetworkCheckRow["outcome"],
): NetworkCheckRow => ({
	provider: "daraja",
	providerName: "M-PESA",
	network,
	networkName: network,
	outcome,
	code: null,
	warnings: [],
});

describe("foldNetworkChecks", () => {
	it("keeps inconclusive checks apart from passes and failures", () => {
		const fold = foldNetworkChecks([
			row("a", "passed"),
			row("b", "inconclusive"),
		]);

		expect(fold.outcome).toBe("inconclusive");
		expect(fold.passed.map((item) => item.network)).toEqual(["a"]);
		expect(fold.failed).toEqual([]);
		expect(fold.inconclusive.map((item) => item.network)).toEqual(["b"]);
	});

	it("fails when any network fails, whatever else is inconclusive", () => {
		expect(
			foldNetworkChecks([row("a", "inconclusive"), row("b", "failed")]).outcome,
		).toBe("failed");
	});

	it("passes when every network passes or none was checked", () => {
		expect(foldNetworkChecks([row("a", "passed")]).outcome).toBe("passed");
		expect(foldNetworkChecks([]).outcome).toBe("passed");
	});
});

describe("runNetworkChecks", () => {
	const network = (state: "active" | "incomplete") => ({
		id: DARAJA_CATALOG_NETWORK.id,
		slug: "mpesa",
		name: "M-PESA",
		mode: "test" as const,
		assets: ["KES"],
		state,
		ports: [],
		reasons: [],
		warnings: [],
	});

	const report = (state: "active" | "incomplete"): ProvidersReport => ({
		mode: "test",
		storedMode: null,
		currencies: ["KES"],
		x402: { state: "unset", origin: null, reasons: [] },
		providers: [
			{
				key: "daraja",
				name: "M-PESA",
				adapterId: "DARAJA",
				status: state === "active" ? "active" : "inactive",
				packages: [],
				networks: [network(state)],
			},
		],
	});

	it("runs doctor probes on active networks and skips inactive providers", async () => {
		const inputs: NetworkCheckInput[] = [];
		const adapterFor = vi.fn(async () => ({
			...routeProbe("POST", "/test"),
			async check(input: NetworkCheckInput) {
				inputs.push(input);
				return {
					outcome: "passed" as const,
					code: null,
					results: [],
					latestTime: null,
				};
			},
		}));
		const active = await runNetworkChecks({
			report: report("active"),
			adapterFor,
			timeoutMs: 200,
		});
		const inactive = await runNetworkChecks({
			report: report("incomplete"),
			adapterFor,
			timeoutMs: 200,
		});

		expect(active).toEqual([
			{
				provider: "daraja",
				providerName: "M-PESA",
				network: DARAJA_CATALOG_NETWORK.id,
				networkName: "M-PESA",
				outcome: "passed",
				code: null,
				warnings: [],
			},
		]);
		expect(inactive).toEqual([]);
		expect(adapterFor).toHaveBeenCalledTimes(1);
		expect(inputs).toEqual([
			{ network: DARAJA_CATALOG_NETWORK.id, doctor: true },
		]);
	});
});
