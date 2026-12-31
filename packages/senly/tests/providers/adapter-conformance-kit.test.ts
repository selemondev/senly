import type { ConnectedProvider } from "@senly/provider";
import { describe, expect, test } from "vitest";

import { createProviderCalls } from "@/core/circuit-breaker/provider-call-policy";
import { ConfiguredPrompt } from "@/core/payments/configured-prompt";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import {
	createDarajaRegistry,
	darajaFixtureEnv,
	testDarajaProvider,
} from "@/test-support/daraja";
import {
	darajaConformanceCases,
	type DarajaMutation,
} from "@/test-support/mpesa/conformance";
import { partialFake } from "@/test-support/partial-fake";

type Collection = NonNullable<ConnectedProvider["collect"]>;
const withCollect = (patch: Partial<Collection>): DarajaMutation => ({
	patch: (provider) => ({
		...provider,
		collect: { ...provider.collect!, ...patch },
	}),
});

const runCase = (mutation: DarajaMutation, prefix: string) => {
	const found = darajaConformanceCases(mutation).find((entry) =>
		entry.name.startsWith(prefix),
	);
	if (!found) throw Error("Unknown conformance case " + prefix);
	return found.run();
};

describe("configured provider conformance kit", () => {
	test("rejects an adapter that throws an unexpected error", async () => {
		const throwing = withCollect({
			query: async () => {
				throw new TypeError("socket hang up");
			},
		});
		await expect(runCase(throwing, "error model")).rejects.toThrow(
			"collect.query: TypeError",
		);
	});

	test("detects provider credentials inside a raw field", async () => {
		const leaking = withCollect({
			query: async () => ({
				status: "pending",
				raw: { consumerSecret: "cs-conformance-91bd44" },
			}),
		});
		await expect(runCase(leaking, "no option value")).rejects.toThrow(
			"cs-conformance-91bd44",
		);
	});

	for (const fault of ["lost_response", "server_error"] as const) {
		test("rejects a duplicate prompt after " + fault, async () => {
			await expect(
				runCase(
					{
						patch(provider, current) {
							const collect = provider.collect!;
							return {
								...provider,
								collect: {
									...collect,
									async send(input, signal) {
										if (current() === fault) await collect.send(input, signal);
										return collect.send(input, signal);
									},
								},
							};
						},
					},
					"call policy: collect",
				),
			).rejects.toThrow("collect.send under " + fault);
		});
	}

	test("counts a defective query as a breaker failure", async () => {
		const registry = await createDarajaRegistry();
		const [prompt] = ConfiguredPrompt.from(registry.configured!, {
			daraja: testDarajaProvider(darajaFixtureEnv()),
		});
		if (!prompt) throw Error("Missing configured prompt");
		const adapter = partialFake<PaymentProviderAdapter>({
			id: prompt.id,
			describe: () => prompt.describe(),
			collect: {
				query: async () => {
					throw new TypeError("unexpected transport bug");
				},
			},
		});
		const calls = createProviderCalls(adapter, {
			settings: { retries: 0, breaker: { volumeThreshold: 1000 } },
		});
		try {
			const outcome = await calls.query({
				reference: "ref-defect",
				network: "mpesa",
				providerReference: "ws_CO_defect",
				events: [],
				now: new Date(),
			});
			expect(outcome).toEqual({
				ok: false,
				attempts: 1,
				failure: { kind: "defect", errorClass: "TypeError" },
			});
			expect(calls.breaker("mpesa").stats.failures).toBe(1);
		} finally {
			calls.shutdown();
			await registry.configured?.shutdown();
		}
	});

	test("fails the case if the resulting ledger does not balance", async () => {
		await expect(
			runCase(
				{
					snapshot: () => ({
						ledgerLegs: [
							{
								entryGroupId: "grp_unbalanced",
								account: "MPESA_CLEARING",
								direction: "DEBIT",
								amount: 1000,
								currency: "KES",
								sourceType: "PAYMENT_INTENT",
								sourceId: "pi_unbalanced",
							},
						],
					}),
				},
				"describe:",
			),
		).rejects.toThrow("I1_CONSERVATION");
	});

	test("rejects treating an unknown refund acknowledgement as a refusal", async () => {
		await expect(
			runCase(
				{
					patch: (provider) => ({
						...provider,
						refund: {
							...provider.refund!,
							send: async () => ({ type: "refused", providerCode: "99999" }),
						},
					}),
				},
				"refund.send reports outcome_unknown",
			),
		).rejects.toThrow("outcome_unknown");
	});
});
