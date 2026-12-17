import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ProviderUnavailableError } from "@senly/errors";
import { afterAll, describe, expect, test } from "vitest";

import type { PaymentProviderAdapter } from "@/core/payments/contract";
import {
	createTronAdapter,
	createTronFamily,
	TRON_NETWORK_EVIDENCE,
} from "@/core/providers/stablecoins";
import {
	adapterConformanceCases,
	type ConformanceProvider,
} from "@/test-support/conformance/adapter";
import {
	type FamilyConformanceProvider,
	familyConformanceCases,
} from "@/test-support/conformance/family";
import {
	NILE_AFTER,
	NILE_CHECKED_AT,
	NILE_FINAL_AMOUNT,
	NILE_FINAL_TX,
	NILE_ID,
	NILE_USDT,
	nileAsset,
	nileNetwork,
	tronAdapterHarness,
	tronFamilyHarness,
} from "@/test-support/tron/conformance";
import { NILE_RECORDED } from "@/test-support/tron/recorded-http";
import { startTronSimulator } from "@/test-support/tron/simulator";

const simulator = await startTronSimulator();
afterAll(() => simulator.stop());

const reset = () => {
	simulator.setFault("none");
	simulator.lag(1, null);
	simulator.prune(null);
	return simulator.requests();
};

const createAdapter = (backoffMs = 1): PaymentProviderAdapter =>
	createTronAdapter({
		networks: [
			{
				network: nileNetwork,
				receivingAccount: NILE_RECORDED.merchant,
				sources: simulator.sources,
				assets: [nileAsset],
			},
		],
		fetchFn: simulator.fetchFn,
		now: () => NILE_CHECKED_AT,
		sourcePoolOptions: { baseBackoffMs: backoffMs, maxBackoffMs: backoffMs },
	});

const createFamily = () =>
	createTronFamily({
		networks: [
			{
				id: NILE_ID,
				chainReference: "3448148188",
				sources: simulator.sources,
				receivingAccount: NILE_RECORDED.merchant,
				assets: [{ id: nileAsset.id, contract: NILE_USDT, decimals: 6 }],
				requestBudget: nileNetwork.request_budget,
			},
		],
		fetchFn: simulator.fetchFn,
		now: () => NILE_CHECKED_AT,
	});

const adapterHarness = {
	...tronAdapterHarness(),
	name: "Tron (HTTP simulator)",
	optionValues: simulator.optionValues,
	create: () => {
		const start = reset();
		const provider: ConformanceProvider = {
			fault: (next) => simulator.setFault(next),
			requests: () => simulator.requests() - start,
			effects: () => 0,
		};
		return { adapter: createAdapter(), provider };
	},
};

const familyHarness = (lagging: boolean) => ({
	...tronFamilyHarness(),
	name: lagging
		? "Tron (HTTP simulator, second source lagging)"
		: "Tron (HTTP simulator)",
	optionValues: simulator.optionValues,
	create: () => {
		const start = reset();
		if (lagging) simulator.lag(1, NILE_AFTER);
		const provider: FamilyConformanceProvider = {
			fault: (next) => simulator.setFault(next),
			requests: () => simulator.requests() - start,
		};
		return { family: createFamily(), provider };
	},
});

const signal = () => new AbortController().signal;
const head = BigInt(NILE_RECORDED.head);
const scanInput = {
	stream: NILE_ID,
	after: { order: NILE_AFTER, token: NILE_AFTER.toString() },
	upTo: { order: head, token: head.toString() },
	pending: [],
	now: NILE_CHECKED_AT,
};

describe("Tron conformance on the HTTP simulator", () => {
	for (const entry of adapterConformanceCases(adapterHarness)) {
		test(`adapter: ${entry.name}`, entry.run, 60_000);
	}
	for (const lagging of [false, true]) {
		for (const entry of familyConformanceCases(familyHarness(lagging))) {
			test(
				`family${lagging ? " (lagging second source)" : ""}: ${entry.name}`,
				entry.run,
				60_000,
			);
		}
	}
});

describe("Tron HTTP simulator", () => {
	test("every recorded response file carries a capture date", () => {
		const dir = join(import.meta.dir, "../../support/tron/fixtures");
		const files = readdirSync(dir).filter((file) => file.endsWith(".json"));
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			const parsed = JSON.parse(readFileSync(join(dir, file), "utf8"));
			expect(parsed.captured).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		}
	});

	test("with the second source lagging the cursor stays and a transfer one source reports is stored as seen", async () => {
		reset();
		const adapter = createAdapter();
		const scanned = await adapter.observe!.scan(scanInput, signal());
		expect(scanned.next.order).toBe(head);

		reset();
		simulator.lag(1, NILE_AFTER);
		const lagging = createAdapter();
		await expect(
			lagging.observe!.scan(scanInput, signal()),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
		const looked = await lagging.collect!.lookup!(
			{
				network: NILE_ID,
				transaction: NILE_FINAL_TX,
				purpose: "settle",
				prior: null,
				events: [],
				now: NILE_CHECKED_AT,
			},
			signal(),
		);
		expect(looked.status).toBe("pending");
		if (looked.status !== "pending") return;
		expect(looked.transfers).toEqual([
			expect.objectContaining({
				transaction: NILE_FINAL_TX,
				amount: NILE_FINAL_AMOUNT,
				trust: "seen",
			}),
		]);
	});

	for (const fault of [
		"rate_limited",
		"forbidden",
		"computing_resources",
	] as const) {
		test(`${fault} surfaces only as ProviderUnavailableError from request()`, async () => {
			reset();
			simulator.setFault(fault);
			const family = createFamily();
			const reads = [
				() => family.finalHead({ network: NILE_ID, source: 0 }, signal()),
				() =>
					family.scan(
						{
							network: NILE_ID,
							asset: nileAsset.id,
							recipient: NILE_RECORDED.merchant,
							after: NILE_AFTER.toString(),
							upTo: NILE_RECORDED.head,
							source: 0,
						},
						signal(),
					),
				() =>
					family.lookup(
						{ network: NILE_ID, txId: NILE_FINAL_TX, source: 1 },
						signal(),
					),
				() => family.check({ network: NILE_ID, source: 1 }, signal()),
			];
			for (const read of reads) {
				const error = await read().then(
					() => null,
					(caught: Error) => caught,
				);
				expect(error).toBeInstanceOf(ProviderUnavailableError);
				for (const secret of simulator.optionValues) {
					expect(JSON.stringify(error)).not.toContain(secret);
					expect(String(error?.message)).not.toContain(secret);
				}
			}
		});
	}

	test("a reverted transfer is reported as failed with no receipt", async () => {
		reset();
		const txId = "cd".repeat(32);
		simulator.revert(txId, 73_105_795);
		const result = await createAdapter().collect!.lookup!(
			{
				network: NILE_ID,
				transaction: txId,
				purpose: "settle",
				prior: null,
				events: [],
				now: NILE_CHECKED_AT,
			},
			signal(),
		);
		expect(result).toEqual({ status: "failed", providerCode: "reverted" });
	});

	test("pruned history moves no cursor", async () => {
		reset();
		simulator.prune(NILE_AFTER + 1n);
		await expect(
			createAdapter().observe!.scan(scanInput, signal()),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
	});

	test("every request stays on the local simulator and never reaches TronGrid", () => {
		expect(simulator.hosts.length).toBeGreaterThan(0);
		expect(
			simulator.hosts.filter((host) => !host.startsWith("127.0.0.1:")),
		).toEqual([]);
		expect(simulator.unmatched).toEqual([]);
	});
});

// Trade-off: fetch calls trail the limiter's 1 s grants by OS scheduling delay, so the check allows 250 ms of it, half the gap a 2 requests/s limiter would leave.
const SCHEDULING_JITTER_MS = 250;

describe("Tron request pacing", () => {
	test("one observe tick at the pinned budget sends at most one request per second per source", async () => {
		reset();
		const budget = TRON_NETWORK_EVIDENCE[NILE_ID].request_budget;
		expect(budget).toEqual({ requestsPerSecond: 1, burst: 1 });
		const sent: { source: string; at: number }[] = [];
		const adapter = createTronAdapter({
			networks: [
				{
					network: { ...nileNetwork, request_budget: budget },
					receivingAccount: NILE_RECORDED.merchant,
					sources: simulator.sources,
					assets: [nileAsset],
				},
			],
			fetchFn: (input, init) => {
				sent.push({
					source: /\/s(\d+)\//.exec(new URL(String(input)).pathname)?.[1] ?? "",
					at: performance.now(),
				});
				return simulator.fetchFn(input, init);
			},
			now: () => NILE_CHECKED_AT,
		});
		await adapter.observe!.head(NILE_ID, NILE_CHECKED_AT, signal());
		await adapter.observe!.scan(scanInput, signal());
		expect(sent.length).toBeGreaterThan(2);
		for (const source of new Set(sent.map((entry) => entry.source))) {
			const times = sent.flatMap((entry) =>
				entry.source === source ? [entry.at] : [],
			);
			for (let index = 1; index < times.length; index += 1) {
				expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(
					1000 - SCHEDULING_JITTER_MS,
				);
			}
		}
	}, 120_000);
});
