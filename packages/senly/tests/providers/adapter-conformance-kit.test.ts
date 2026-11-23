import { describe, expect, test } from "vitest";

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
});
