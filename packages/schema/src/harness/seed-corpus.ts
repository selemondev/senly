// Maintenance script, not a test: run `pnpm tsx src/harness/seed-corpus.ts` after adding an invariant or hazard.
// It stores the shrunk spec, not the seed, because seeds drift with the generator.
import { ALL_HAZARDS_CONFIG, generateSpec } from "@/harness/arbitrary";
import type { CorpusEntry } from "@/harness/corpus";
import { saveEntry } from "@/harness/corpus";
import { checkSchema, KNOWN_FINDINGS } from "@/harness/invariants";
import { seeds } from "@/harness/rng";
import { shrink } from "@/harness/shrink";
import type { SchemaSpec } from "@/harness/spec";
import { tryMaterialize } from "@/harness/spec";

const violates = (spec: SchemaSpec, invariantId: string): boolean => {
	const result = tryMaterialize(spec);
	if (!result.ok) return false;
	return checkSchema(result.schema).some(
		(violation) => violation.id === invariantId,
	);
};

const today = (): string => new Date().toISOString().slice(0, 10);

const main = (): void => {
	const wanted = Object.keys(KNOWN_FINDINGS);
	const found = new Map<string, { seed: number; spec: SchemaSpec }>();

	for (const seed of seeds(600)) {
		if (found.size === wanted.length) break;
		const spec = generateSpec(seed, ALL_HAZARDS_CONFIG);
		const result = tryMaterialize(spec);
		if (!result.ok) continue;
		for (const violation of checkSchema(result.schema)) {
			if (!wanted.includes(violation.id) || found.has(violation.id)) continue;
			found.set(violation.id, { seed, spec });
		}
	}

	for (const [invariantId, { seed, spec }] of found) {
		const result = shrink(
			spec,
			(candidate) => violates(candidate, invariantId),
			{
				maxCandidates: 2500,
			},
		);
		const tables = result.spec.tables.length;
		const columns = result.spec.tables.reduce(
			(total, table) => total + table.columns.length,
			0,
		);
		const entry: CorpusEntry = {
			id: `auto-${invariantId.toLowerCase()}`,
			finding: KNOWN_FINDINGS[invariantId] ?? "regression",
			discovered: today(),
			seed,
			note: `Smallest generated schema still violating ${invariantId} (${tables} table(s), ${columns} column(s)); shrunk from seed ${seed} in ${result.evaluated} candidates.`,
			spec: result.spec,
			expectations: [
				{ kind: "compiles" },
				{ kind: "violates", invariants: [invariantId] },
			],
		};
		const path = saveEntry(entry);
		console.log(
			`${invariantId}: ${tables} table(s), ${columns} column(s), ${result.evaluated} candidates → ${path}`,
		);
	}

	const missing = wanted.filter((id) => !found.has(id));
	if (missing.length > 0) {
		console.log(`no generated witness found for: ${missing.join(", ")}`);
	}
};

main();
