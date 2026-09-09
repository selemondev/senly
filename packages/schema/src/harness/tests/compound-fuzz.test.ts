/**
 * Cross-check planner expectations and the independent `SemanticOracle` on
 * generated compound billing schemas.
 *
 * Every dialect-neutral write sequence must produce the same decision in both
 * models. Mutation-guard sequences are excluded because the semantic oracle
 * does not model triggers; live guard suites cover them.
 */
import { describe, expect, it } from "vitest";

import {
	COMPOUND_OPTIONS,
	generateCompoundSchema,
} from "@/harness/conformance/compound-schema";
import { SemanticOracle } from "@/harness/conformance/semantic-oracle";
import { checkSchema, regressions } from "@/harness/invariants";
import { baseSeed, seeds } from "@/harness/rng";
import type { WriteSequence } from "@/harness/write-sequences";
import { planWriteSequences } from "@/harness/write-sequences";

const RUNS = Number(process.env.SENLY_SCHEMA_RUNS ?? 300);

/** The subset of planner sequences the oracle is entitled to judge. */
const oracleRelevant = (sequence: WriteSequence): boolean =>
	sequence.target.kind !== "guard" &&
	sequence.expect.postgres === sequence.expect.mysql;

interface CompoundFuzzSummary {
	seeds: number;
	schemas: number;
	refused: number[];
	sequences: number;
	checked: number;
	oracleDisagreements: {
		seed: number;
		id: string;
		oracle: string;
		plan: string;
	}[];
	invariantRegressions: { seed: number; text: string }[];
	oracleThrew: { seed: number; id: string; message: string }[];
}

const fuzz = (runs: number): CompoundFuzzSummary => {
	const summary: CompoundFuzzSummary = {
		seeds: runs,
		schemas: 0,
		refused: [],
		sequences: 0,
		checked: 0,
		oracleDisagreements: [],
		invariantRegressions: [],
		oracleThrew: [],
	};

	for (const seed of seeds(runs)) {
		const options = COMPOUND_OPTIONS[seed % COMPOUND_OPTIONS.length];
		const schema = generateCompoundSchema(seed, options);
		if (!schema) {
			summary.refused.push(seed);
			continue;
		}
		summary.schemas += 1;

		// The library's own invariant checker must stay clean on every generated
		// compound schema (guards against the generator emitting an IR the library
		// would itself refuse to stand behind).
		const violations = regressions(checkSchema(schema));
		if (violations.length > 0) {
			summary.invariantRegressions.push({
				seed,
				text: violations.map((v) => `${v.id}: ${v.message}`).join("; "),
			});
		}

		const plan = planWriteSequences(schema);
		for (const sequence of plan.sequences) {
			summary.sequences += 1;
			if (!oracleRelevant(sequence)) continue;
			summary.checked += 1;

			const oracle = new SemanticOracle(schema);
			let decision: ReturnType<SemanticOracle["apply"]> | undefined;
			try {
				for (const step of sequence.setup) {
					const setupDecision = oracle.apply(step);
					if (setupDecision.verdict === "reject") {
						decision = { verdict: "reject" as const, reason: "setup rejected" };
						break;
					}
				}
				decision ??= oracle.apply(sequence.attack);
			} catch (error) {
				summary.oracleThrew.push({
					seed,
					id: sequence.id,
					message: String(error),
				});
				continue;
			}
			const planVerdict = sequence.expect.postgres;
			if (decision.verdict !== planVerdict) {
				summary.oracleDisagreements.push({
					seed,
					id: sequence.id,
					oracle: decision.verdict,
					plan: planVerdict,
				});
			}
		}
	}
	return summary;
};

describe("compound-schema fuzz — write-sequences plan vs IR oracle", () => {
	const summary = fuzz(RUNS);

	it("explores a meaningful number of compound schemas", () => {
		console.log(
			[
				`[compound fuzz] base seed ${baseSeed()}, ${RUNS} seeds`,
				`  schemas compiled: ${summary.schemas}, refused: ${summary.refused.length}`,
				`  sequences planned: ${summary.sequences}, oracle-checked: ${summary.checked}`,
			].join("\n"),
		);
		expect(summary.schemas).toBeGreaterThan(0);
		expect(
			summary.refused,
			`seeds whose generated schema failed to compile:\n${summary.refused.join(", ")}`,
		).toEqual([]);
	});

	it("the oracle and the planner never disagree on a dialect-neutral sequence", () => {
		const detail = summary.oracleDisagreements
			.map((d) => `  seed ${d.seed} ${d.id}: oracle=${d.oracle} plan=${d.plan}`)
			.join("\n");
		expect(
			detail,
			`planner vs IR-oracle disagreements (one encoding is wrong about the DSL):\n${detail}`,
		).toBe("");
	});

	it("generated compound schemas stay clean under the library's own invariants", () => {
		const detail = summary.invariantRegressions
			.map((r) => `  seed ${r.seed}: ${r.text}`)
			.join("\n");
		expect(
			detail,
			`invariant regressions on generated schemas:\n${detail}`,
		).toBe("");
	});

	it("the oracle never throws on a planner sequence", () => {
		const detail = summary.oracleThrew
			.map((t) => `  seed ${t.seed} ${t.id}: ${t.message}`)
			.join("\n");
		expect(detail, `oracle threw on planner sequences:\n${detail}`).toBe("");
	});
});
