import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import { createProviderCalls } from "@/core/circuit-breaker/provider-call-policy";
import type { NetworkCheckInput } from "@/core/payments/contract";
import {
	foldNetworkChecks,
	type NetworkCheckRow,
	runNetworkChecks,
} from "@/core/providers/check";
import {
	createDarajaAdapter,
	DARAJA_NETWORK_ID,
	type DarajaProbeFetch,
} from "@/core/providers/daraja";
import type { DarajaSettings } from "@/core/providers/daraja/settings";
import type { ProvidersReport } from "@/core/providers/types";

import {
	createFakeDarajaClient,
	TEST_DARAJA_SETTINGS,
} from "../../support/daraja";

const SETTINGS: DarajaSettings = {
	...TEST_DARAJA_SETTINGS,
	collect: {
		...TEST_DARAJA_SETTINGS.collect,
		consumerKey: "check-key",
		consumerSecret: "check-secret",
	},
};

const adapterWith = (
	fetch: DarajaProbeFetch,
	settings: DarajaSettings = SETTINGS,
) => createDarajaAdapter({ client: createFakeDarajaClient(), settings, fetch });

const check = (fetch: DarajaProbeFetch, settings?: DarajaSettings) =>
	createProviderCalls(adapterWith(fetch, settings), {
		settings: { timeoutMs: { check: 200 } },
	}).check({ network: DARAJA_NETWORK_ID });

describe("Daraja network check", () => {
	it("passes when the environment's host issues a token for the collect keys", async () => {
		const requests: { url: string; authorization: string | null }[] = [];

		const result = await check(async (input, init) => {
			requests.push({
				url: String(input),
				authorization: new Headers(init?.headers).get("authorization"),
			});
			return Response.json({ access_token: "token", expires_in: "3599" });
		});

		expect(result).toEqual({
			ok: true,
			value: {
				outcome: "passed",
				code: null,
				results: [{ id: "token", status: "pass", code: null }],
				latestTime: null,
			},
		});
		expect(requests).toEqual([
			{
				url: "https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
				authorization: `Basic ${Buffer.from("check-key:check-secret").toString("base64")}`,
			},
		]);
	});

	it("asks the production host for a production instance", async () => {
		const urls: string[] = [];

		await check(
			async (input) => {
				urls.push(String(input));
				return Response.json({ access_token: "token" });
			},
			{ ...SETTINGS, environment: "production" },
		);

		expect(urls).toEqual([
			"https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
		]);
	});

	it.each([400, 401])(
		"fails when Daraja answers %i to the keys",
		async (status) => {
			const result = await check(
				async () => new Response("denied", { status }),
			);

			expect(result).toMatchObject({
				ok: true,
				value: { outcome: "failed", code: "DARAJA_CREDENTIALS_REJECTED" },
			});
		},
	);

	const silent: DarajaProbeFetch = (_url, init) => {
		const { promise, reject } = Promise.withResolvers<Response>();
		init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
		return promise;
	};

	it.each<[string, DarajaProbeFetch]>([
		[
			"the request throws",
			async () => {
				throw new TypeError("fetch failed");
			},
		],
		["Daraja answers 503", async () => new Response("busy", { status: 503 })],
		["the answer holds no token", async () => Response.json({})],
		["Daraja does not answer in time", silent],
	])("is inconclusive when %s", async (_name, fetch) => {
		const result = await check(fetch);

		expect(result).toMatchObject({
			ok: true,
			value: { outcome: "inconclusive" },
		});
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
		id: DARAJA_NETWORK_ID,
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

	it("checks each active network and skips inactive providers", async () => {
		const asked: string[] = [];
		const adapterFor = async (adapterId: string) => {
			asked.push(adapterId);
			return adapterWith(async () => Response.json({ access_token: "t" }));
		};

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
				network: DARAJA_NETWORK_ID,
				networkName: "M-PESA",
				outcome: "passed",
				code: null,
				warnings: [],
			},
		]);
		expect(inactive).toEqual([]);
		expect(asked).toEqual(["DARAJA"]);
	});

	it("runs each network's check with the doctor-only probes", async () => {
		const inputs: NetworkCheckInput[] = [];
		const base = adapterWith(async () => Response.json({ access_token: "t" }));
		await runNetworkChecks({
			report: report("active"),
			adapterFor: async () => ({
				...base,
				check: async (input, signal) => {
					inputs.push(input);
					return base.check(input, signal);
				},
			}),
			timeoutMs: 200,
		});

		expect(inputs).toEqual([{ network: DARAJA_NETWORK_ID, doctor: true }]);
	});
});
