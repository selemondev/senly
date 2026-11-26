import { describe, expect, test } from "vitest";

import { createProviderCalls } from "@/core/circuit-breaker/provider-call-policy";
import type {
	CollectPort,
	PaymentProviderAdapter,
} from "@/core/payments/contract";
import {
	type AdapterConformanceHarness,
	adapterConformanceCases,
	type ProviderFault,
} from "@/test-support/conformance/adapter";
import { darajaConformanceHarness } from "@/test-support/mpesa/conformance";

const withCollect = (
	patch: (collect: CollectPort) => Partial<CollectPort>,
): AdapterConformanceHarness => ({
	...darajaConformanceHarness,
	create: () => {
		const { adapter, provider } = darajaConformanceHarness.create();
		const collect = adapter.collect;
		if (collect === undefined)
			throw new Error("The harness has no collect port.");
		const patched: PaymentProviderAdapter = {
			...adapter,
			collect: { ...collect, ...patch(collect) },
		};
		return { adapter: patched, provider };
	},
});

const resendingUnder = (
	resendFault: ProviderFault,
): AdapterConformanceHarness => ({
	...darajaConformanceHarness,
	create: () => {
		const { adapter, provider } = darajaConformanceHarness.create();
		const collect = adapter.collect;
		const send = collect?.send;
		if (collect === undefined || send === undefined)
			throw new Error("The harness has no send.");
		let current: ProviderFault = "none";
		const patched: PaymentProviderAdapter = {
			...adapter,
			collect: {
				...collect,
				send: async (input, signal) => {
					if (current !== resendFault) return send(input, signal);
					await send(input, signal).catch(() => undefined);
					return send(input, signal);
				},
			},
		};
		return {
			adapter: patched,
			provider: {
				...provider,
				fault: (fault) => {
					current = fault;
					provider.fault(fault);
				},
			},
		};
	},
});

const runCase = (harness: AdapterConformanceHarness, prefix: string) => {
	const found = adapterConformanceCases(harness).find((entry) =>
		entry.name.startsWith(prefix),
	);
	if (found === undefined) throw new Error(`No conformance case "${prefix}".`);
	return found.run();
};

describe("adapter conformance kit", () => {
	test("fails an adapter that throws an error other than ProviderUnavailableError", async () => {
		const throwing = withCollect(() => ({
			query: async () => {
				throw new TypeError("socket hang up");
			},
		}));

		await expect(runCase(throwing, "error model")).rejects.toThrow(
			"collect.query: TypeError",
		);
	});

	test("fails an adapter that puts an option value in a raw field", async () => {
		const leaking = withCollect(() => ({
			query: async () => ({
				status: "pending",
				raw: { consumerSecret: "cs-conformance-91bd44" },
			}),
		}));

		await expect(runCase(leaking, "no option value")).rejects.toThrow(
			"cs-conformance-91bd44",
		);
	});

	test("fails an adapter that sends a payment prompt a second time after a lost response", async () => {
		await expect(
			runCase(resendingUnder("lost_response"), "call policy: send"),
		).rejects.toThrow("collect.send under lost_response");
	});

	test("fails an adapter that resends a payment prompt after a 5xx answer", async () => {
		await expect(
			runCase(resendingUnder("server_error"), "call policy: send"),
		).rejects.toThrow("collect.send under server_error");
	});

	test("counts a non-ProviderUnavailableError throw as a breaker failure", async () => {
		const throwing = withCollect(() => ({
			query: async () => {
				throw new TypeError("unexpected transport bug");
			},
		}));
		const { adapter } = throwing.create();
		const network = adapter.describe().networks[0];
		if (network === undefined) throw new Error("No network declared.");
		const calls = createProviderCalls(adapter, {
			settings: {
				retries: 0,
				breaker: { volumeThreshold: 1_000 },
			},
		});
		try {
			const outcome = await calls.query({
				reference: "ref-defect",
				network: network.id,
				providerReference: "ws_CO_defect",
				events: [],
				now: new Date("2026-11-20T09:00:00.000Z"),
			});
			expect(outcome).toEqual({
				ok: false,
				attempts: 1,
				failure: { kind: "defect", errorClass: "TypeError" },
			});
			expect(calls.breaker(network.id).stats.failures).toBe(1);
		} finally {
			calls.shutdown();
		}
	});

	test("fails a conformance case when core invariants are violated at the end of a case", async () => {
		const unbalanced: AdapterConformanceHarness = {
			...darajaConformanceHarness,
			create: () => {
				const { adapter, provider } = darajaConformanceHarness.create();
				return {
					adapter,
					provider: {
						...provider,
						snapshot: () => ({
							ledgerLegs: [
								{
									entryGroupId: "grp_unbalanced",
									account: "MPESA_CLEARING",
									direction: "DEBIT",
									amount: 1_000,
									currency: "KES",
									sourceType: "PAYMENT_INTENT",
									sourceId: "pi_unbalanced",
								},
							],
						}),
					},
				};
			},
		};

		await expect(runCase(unbalanced, "describe:")).rejects.toThrow(
			"I1_CONSERVATION",
		);
	});

	test("fails an adapter that reports an unrecognised refund acknowledgement code as refused", async () => {
		const refusingUnknown: AdapterConformanceHarness = {
			...darajaConformanceHarness,
			create: () => {
				const { adapter, provider } = darajaConformanceHarness.create();
				const refund = adapter.refund;
				if (refund === undefined) {
					throw new Error("The harness has no refund port.");
				}
				return {
					adapter: {
						...adapter,
						refund: {
							...refund,
							start: async () => ({
								kind: "refused",
								providerCode: "99999",
							}),
						},
					},
					provider,
				};
			},
		};

		await expect(
			runCase(
				refusingUnknown,
				"refund.start reports outcome_unknown for an unrecognised",
			),
		).rejects.toThrow();
	});
});
