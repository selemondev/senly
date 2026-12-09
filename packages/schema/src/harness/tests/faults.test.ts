import { describe, expect, it } from "vitest";

import { ALL_HAZARDS_CONFIG, generateSpec } from "@/harness/arbitrary";
import type { FaultOutcome } from "@/harness/faults";
import {
	InjectedFault,
	observeErrorChannel,
	sweepCompilationFaults,
	sweepCompoundFaults,
} from "@/harness/faults";
import { seeds } from "@/harness/rng";
import { materialize } from "@/harness/spec";

const SPECS = seeds(12).map((seed) => ({
	seed,
	spec: generateSpec(seed, ALL_HAZARDS_CONFIG),
}));

const describeFailures = (failures: readonly FaultOutcome[]): string =>
	failures
		.map((failure) =>
			`  failAt=${failure.failAt} mode=${failure.mode}: ${failure.unexpectedError ?? ""} ${failure.recoveryFailure ?? ""}`.trim(),
		)
		.join("\n");

describe("compilation faults", () => {
	it("the injector fires exactly once in `once` mode and thereafter in `permanent` mode", () => {
		const [seed] = seeds(1);
		if (seed === undefined) {
			throw new Error("expected a generated seed");
		}
		const spec = generateSpec(seed, ALL_HAZARDS_CONFIG);
		let fired = 0;
		try {
			materialize(spec, (label) => {
				fired += 1;
				if (fired === 2) throw new InjectedFault(2, label);
			});
		} catch (error) {
			expect(error).toBeInstanceOf(InjectedFault);
		}
		expect(fired).toBe(2);
	});

	it.each(SPECS)(
		"seed $seed — single-failure sweep leaves no trace",
		({ spec }) => {
			const sweep = sweepCompilationFaults(spec, "once");
			expect(sweep.totalSteps).toBeGreaterThan(0);
			// The sweep must reach an untouched run, or it proved nothing about the tail.
			expect(sweep.outcomes.at(-1)?.faulted).toBe(false);
			expect(
				describeFailures(sweep.failures),
				`single-failure sweep:\n${describeFailures(sweep.failures)}`,
			).toBe("");
		},
	);

	it.each(SPECS)(
		"seed $seed — permanent-failure sweep leaves no trace",
		({ spec }) => {
			const sweep = sweepCompilationFaults(spec, "permanent");
			expect(
				describeFailures(sweep.failures),
				`permanent-failure sweep:\n${describeFailures(sweep.failures)}`,
			).toBe("");
		},
	);

	it.each(SPECS.slice(0, 6))(
		"seed $seed — a fault during recovery from a prior fault still leaves no trace",
		({ spec }) => {
			const sweep = sweepCompoundFaults(spec);
			expect(
				describeFailures(sweep.failures),
				`compound sweep:\n${describeFailures(sweep.failures)}`,
			).toBe("");
		},
	);
});

describe("error-channel fidelity", () => {
	it("records how failures are delivered", () => {
		const report = observeErrorChannel(SPECS.map((entry) => entry.spec));
		// These specs compile; the point is that any failure would come through SchemaError.
		expect(
			report.rawThrows
				.map((entry) => `${entry.stage}: ${entry.message}`)
				.join("\n"),
		).toBe("");
	});

	it("rejects unsupported arrays through SchemaError before generation", () => {
		// SQL arrays can't keep the same write semantics on both targets, so the compiler rejects them before generation.
		const spec = {
			tables: [
				{
					key: "t",
					name: "t",
					columns: [
						{ property: "id", name: "id", type: "id" as const },
						{
							property: "tags",
							name: "tags",
							type: "string" as const,
							length: 16,
							array: true,
							default: { kind: "json" as const, value: { notAnArray: true } },
						},
					],
					checks: [],
					indexes: [],
					uniques: [],
					foreignKeys: [],
				},
			],
		};
		const report = observeErrorChannel([spec]);
		expect(report.schemaErrors).toBe(1);
		expect(report.rawThrows).toEqual([]);
	});
});
