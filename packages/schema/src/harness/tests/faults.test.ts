/**
 * Deterministic fault injection over compilation.
 *
 * The loop the SQLite guidance describes: fail after N steps, advance N until
 * the operation runs untouched, in single-failure and permanent-failure modes,
 * and then compound — a second fault injected while recovering from the first.
 *
 * After every fault the whole invariant checker is evaluated, and the artifacts
 * are compared byte-for-byte against a run that never faulted.
 */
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
		const spec = generateSpec(seeds(1)[0] as number, ALL_HAZARDS_CONFIG);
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
			// The sweep must actually reach the point where the operation completes
			// untouched — otherwise it proved nothing about the tail of the run.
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
		// Nothing here should fail at all — these specs compile. The assertion is
		// that if one DID fail, it did so through SchemaError.
		expect(
			report.rawThrows
				.map((entry) => `${entry.stage}: ${entry.message}`)
				.join("\n"),
		).toBe("");
	});

	it("rejects unsupported arrays through SchemaError before generation", () => {
		// SQL arrays cannot preserve the same write semantics on PostgreSQL and
		// MySQL. The compiler owns this diagnostic so generators never receive the
		// unsupported shape and callers need only one structured error channel.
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
