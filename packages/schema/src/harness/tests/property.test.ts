/**
 * Randomized search over the invariant checker and the metamorphic relations.
 *
 * This is the part that catches unknown-unknowns: the invariants are stated
 * once and then attacked with generated input, rather than being demonstrated
 * on inputs chosen to demonstrate them.
 *
 * Failure policy, stated plainly because it is the thing that keeps the suite
 * honest:
 *
 *  - an `enforced` violation FAILS. The library claims to reject it and did not.
 *  - an `open` violation must map to a `KNOWN_FINDINGS` entry. One that does not
 *    FAILS because it is an untracked known defect.
 *  - a `divergence` violation is counted and printed. It is a property of the
 *    generated schema, not of the library.
 *  - a relation failure FAILS. Unconditionally.
 *
 * `SENLY_SCHEMA_SEED=<decimal>` replays a chosen unsigned base seed.
 * `SENLY_SCHEMA_RUNS=<n>` sets the search width.
 */
import { describe, expect, it } from "vitest";

import { SchemaError } from "@/engine/errors/schema-error";
import type { GenConfig } from "@/harness/arbitrary";
import {
	ALL_HAZARDS_CONFIG,
	generateSpec,
	WELL_FORMED,
} from "@/harness/arbitrary";
import type { Violation } from "@/harness/invariants";
import {
	checkSchema,
	divergences,
	formatViolations,
	KNOWN_FINDINGS,
	knownFindings,
	regressions,
} from "@/harness/invariants";
import { checkRelations, formatRelationFailures } from "@/harness/relations";
import { baseSeed, seeds } from "@/harness/rng";
import { tryMaterialize } from "@/harness/spec";
import { planWriteSequences, renderStatement } from "@/harness/write-sequences";

describe("requiredWhen generation", () => {
	it("never requires the condition column itself", () => {
		for (let seed = 0; seed < 500; seed += 1) {
			const spec = generateSpec(seed);
			for (const table of spec.tables) {
				for (const check of table.checks) {
					if (check.kind !== "requiredWhen") continue;
					expect(check.require, `seed ${seed}`).not.toContain(check.when);
				}
			}
		}
	});
});

const RUNS = Number(process.env.SENLY_SCHEMA_RUNS ?? 200);

interface RunSummary {
	compiled: number;
	rejected: number;
	regressions: { seed: number; violations: Violation[] }[];
	unaccounted: { seed: number; violations: Violation[] }[];
	divergenceCounts: Map<string, number>;
	relationFailures: { seed: number; text: string }[];
	rawThrows: { seed: number; message: string }[];
	sequences: number;
	unattackable: Map<string, number>;
}

const search = (config: GenConfig, runs: number): RunSummary => {
	const summary: RunSummary = {
		compiled: 0,
		rejected: 0,
		regressions: [],
		unaccounted: [],
		divergenceCounts: new Map(),
		relationFailures: [],
		rawThrows: [],
		sequences: 0,
		unattackable: new Map(),
	};

	for (const seed of seeds(runs)) {
		const spec = generateSpec(seed, config);
		const result = tryMaterialize(spec);
		if (!result.ok) {
			summary.rejected += 1;
			// Record raw errors instead of swallowing them; callers rely on every
			// rejection arriving through `SchemaError`.
			if (!(result.error instanceof SchemaError)) {
				summary.rawThrows.push({
					seed,
					message: `${(result.error as Error)?.name}: ${String((result.error as Error)?.message).split("\n")[0]}`,
				});
			}
			continue;
		}
		summary.compiled += 1;

		const violations = checkSchema(result.schema);
		const broken = regressions(violations);
		if (broken.length > 0)
			summary.regressions.push({ seed, violations: broken });

		const open = knownFindings(violations).filter(
			(violation) => !(violation.id in KNOWN_FINDINGS),
		);
		if (open.length > 0) summary.unaccounted.push({ seed, violations: open });

		for (const violation of divergences(violations)) {
			summary.divergenceCounts.set(
				violation.id,
				(summary.divergenceCounts.get(violation.id) ?? 0) + 1,
			);
		}

		const failures = checkRelations(spec);
		if (failures.length > 0) {
			summary.relationFailures.push({
				seed,
				text: formatRelationFailures(failures),
			});
		}

		const plan = planWriteSequences(result.schema);
		summary.sequences += plan.sequences.length;
		for (const entry of plan.unattackable) {
			summary.unattackable.set(
				entry.reason,
				(summary.unattackable.get(entry.reason) ?? 0) + 1,
			);
		}
		// Rendering must never throw: an unrenderable sequence is an untestable
		// invariant, which is the failure this whole harness exists to prevent.
		for (const sequence of plan.sequences) {
			for (const dialect of ["postgres", "mysql"] as const) {
				for (const statement of [...sequence.setup, sequence.attack]) {
					renderStatement(dialect, statement);
				}
			}
		}
	}
	return summary;
};

const report = (label: string, summary: RunSummary): void => {
	const divergence = [...summary.divergenceCounts.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([id, count]) => `${id}×${count}`)
		.join(", ");
	console.log(
		[
			`[${label}] base seed ${baseSeed()}, ${RUNS} runs`,
			`  compiled ${summary.compiled}, rejected ${summary.rejected}`,
			`  write sequences planned: ${summary.sequences}`,
			`  target divergences reported: ${divergence || "none"}`,
			`  invariants the harness could not attack: ${[
				...summary.unattackable.entries(),
			]
				.sort((a, b) => b[1] - a[1])
				.slice(0, 5)
				.map(([reason, count]) => `\n      ${count}× ${reason}`)
				.join("")}`,
		].join("\n"),
	);
};

describe.each([
	["well-formed", WELL_FORMED],
	["all hazards", ALL_HAZARDS_CONFIG],
])("randomized search — %s", (label, config) => {
	const summary = search(config, RUNS);

	it("reports what it explored", () => {
		report(label, summary);
		expect(summary.compiled).toBeGreaterThan(0);
		// Random generation excludes refused shapes, which belong in malformed
		// cases. Any rejection here silently reduces the search space; teach the
		// generator to avoid the shape instead of weakening this assertion.
		expect(
			summary.rejected,
			"generator produced refused schemas — teach arbitrary.ts to avoid the shape and add it to malformed.ts",
		).toBe(0);
	});

	it("finds no violation of an invariant the library enforces", () => {
		const detail = summary.regressions
			.map(
				(entry) => `seed ${entry.seed}:\n${formatViolations(entry.violations)}`,
			)
			.join("\n");
		expect(detail, `compiler regressions:\n${detail}`).toBe("");
	});

	it("finds no open violation missing from KNOWN_FINDINGS", () => {
		const detail = summary.unaccounted
			.map(
				(entry) => `seed ${entry.seed}:\n${formatViolations(entry.violations)}`,
			)
			.join("\n");
		expect(
			detail,
			`violations with no KNOWN_FINDINGS entry — add a tracking entry:\n${detail}`,
		).toBe("");
	});

	it("satisfies every metamorphic relation", () => {
		const detail = summary.relationFailures
			.map((entry) => `seed ${entry.seed}:\n${entry.text}`)
			.join("\n");
		expect(detail, `relation failures:\n${detail}`).toBe("");
	});

	it("delivers every rejection as a SchemaError", () => {
		// Callers rely on `SchemaError`; a raw throw bypasses that contract.
		const detail = summary.rawThrows
			.map((entry) => `seed ${entry.seed}: ${entry.message}`)
			.join("\n");
		expect(detail, `rejections that bypassed SchemaError:\n${detail}`).toBe("");
	});
});
