/**
 * Record which verification layers cover each supported builder declaration.
 *
 * For every supported declaration in this package, record which verification
 * layers cover it:
 *
 *   - `ir`           IR structure/field assertions (offline)
 *   - `pgSnapshot`   PostgreSQL DDL generation snapshot
 *   - `mySnapshot`   MySQL DDL generation snapshot (incl. emulations)
 *   - `pgExec`       executed on a real PostgreSQL
 *   - `myExec`       executed on a real MySQL
 *   - `differential` the conformance differential oracle (plan vs oracle /
 *                    oracle vs IR), dialect-neutral agreement
 *   - `invalid`      rejection paths (validator / malformed-input tests)
 *   - `property`     the random property suite (`arbitrary`, `write-sequences`)
 *
 * Every declaration must have `pgExec`, `myExec`, or `differential` coverage,
 * or a `reason` that explains why executable coverage is unavailable.
 * `feature-manifest.test.ts` enforces this rule. Add the manifest row and its
 * coverage in the same change.
 */

/** Where a declaration's behavior is established, at the coarsest useful grain. */
export interface FeatureCoverage {
	/** Offline IR field assertions (unit). */
	ir: boolean;
	/** PostgreSQL DDL generation snapshot. */
	pgSnapshot: boolean;
	/** MySQL DDL generation snapshot (incl. the emulation column). */
	mySnapshot: boolean;
	/** Executed on a real PostgreSQL. */
	pgExec: boolean;
	/** Executed on a real MySQL. */
	myExec: boolean;
	/** The conformance differential (oracle / dialect-neutral agreement). */
	differential: boolean;
	/** A malformed / rejected-input path. */
	invalid: boolean;
	/** Driven by the random property harness. */
	property: boolean;
}

export interface FeatureEntry {
	/** Feature id: `<group>/<feature>` (the group is the builder module). */
	id: string;
	/** Coverage per layer. */
	cov: FeatureCoverage;
	/** Mandatory when no executable-semantic layer (`pgExec`/`myExec`/`differential`) is true — why it is declared but not executed. */
	reason?: string;
}

/** Snapshot + live-execution coverage on both targets, no differential claim. */
const EXEC = {
	ir: true,
	pgSnapshot: true,
	mySnapshot: true,
	pgExec: true,
	myExec: true,
	differential: false,
	invalid: true,
	property: true,
} as const satisfies FeatureCoverage;

/** The feature manifest. Source of truth for "is this declaration exercised?". */
export const FEATURE_MANIFEST: readonly FeatureEntry[] = [
	{ id: "column/integer", cov: EXEC },
	{ id: "column/bigint", cov: EXEC },
	{ id: "column/decimal", cov: EXEC },
	{ id: "column/boolean", cov: EXEC },
	{ id: "column/string", cov: EXEC },
	{ id: "column/text", cov: EXEC },
	{ id: "column/date", cov: EXEC },
	{ id: "column/timestamp", cov: EXEC },
	{ id: "column/timestamptz", cov: EXEC },
	{ id: "column/json", cov: EXEC },
	{ id: "column/uuid", cov: EXEC },
	{ id: "column/enum", cov: EXEC },
	{ id: "column/id", cov: EXEC },

	{ id: "column/nullable", cov: EXEC },
	{ id: "column/notNull", cov: EXEC },
	{ id: "column/uniqueInline", cov: EXEC },
	{ id: "column/primaryKey", cov: EXEC },
	{ id: "column/default", cov: EXEC },
	{ id: "column/autoIncrement", cov: EXEC },
	{ id: "column/updateBehavior", cov: EXEC },
	{
		id: "column/runtimeUuidDefault",
		cov: { ...EXEC, differential: true },
		reason:
			"the property generator assigns explicit ids rather than exercising the runtime-default path; covered live and differentially by tenant-payments (`runtimeDefaultUuidV7`).",
	},

	{ id: "constraint/index", cov: EXEC },
	{ id: "constraint/indexWhen", cov: EXEC },
	{ id: "constraint/unique", cov: EXEC },
	{ id: "constraint/uniqueWhen", cov: EXEC },

	{ id: "constraint/positive", cov: EXEC },
	{ id: "constraint/nonNegative", cov: EXEC },
	{ id: "constraint/positiveWhenPresent", cov: EXEC },
	{ id: "constraint/nonNegativeWhenPresent", cov: EXEC },
	{ id: "constraint/dateRange", cov: EXEC },
	{ id: "constraint/requiredWhen", cov: EXEC },
	{ id: "constraint/exclusiveFields", cov: EXEC },
	{ id: "constraint/atLeastOne", cov: EXEC },

	{ id: "constraint/foreignKey", cov: EXEC },
	{ id: "constraint/foreignKeyOnDelete", cov: EXEC },
	{ id: "constraint/mutationGuardImmutable", cov: EXEC },
	{ id: "constraint/mutationGuardUndeletable", cov: EXEC },
	{ id: "constraint/mutationGuardFreezeWhen", cov: EXEC },

	{ id: "expression/and", cov: EXEC },
	{ id: "expression/or", cov: EXEC },
	{ id: "expression/not", cov: EXEC },
	{ id: "expression/binary", cov: EXEC },
	{ id: "expression/isNull", cov: EXEC },
	{ id: "expression/isNotNull", cov: EXEC },
	{ id: "expression/in", cov: EXEC },
	{ id: "expression/notIn", cov: EXEC },
	{ id: "expression/column", cov: EXEC },
	{ id: "expression/value", cov: EXEC },
	{ id: "expression/between", cov: EXEC },
	{ id: "expression/like", cov: EXEC },
	{ id: "expression/matches", cov: EXEC },

	{ id: "compiler/buildSchema", cov: EXEC },
	{ id: "compiler/plugin", cov: EXEC },
	{ id: "compiler/declarationOrderIndependence", cov: EXEC },
	{ id: "compiler/referenceResolution", cov: EXEC },
	{ id: "compiler/determinism", cov: EXEC },
	{ id: "compiler/nameDerivation", cov: EXEC },
	{ id: "compiler/longIdentifiers", cov: EXEC },

	{
		id: "conformance/partialUniqueCompositeFkWithTenant",
		cov: { ...EXEC, differential: true },
		reason:
			"the compound interaction (partial-unique + composite FK + checks on one child table) is exercised deliberately by tenant-payments and the compound fuzzer; the generic property generator only co-locates such features by luck.",
	},
	{
		id: "conformance/differentialOracle",
		cov: {
			ir: true,
			pgSnapshot: false,
			mySnapshot: false,
			pgExec: true,
			myExec: true,
			differential: true,
			invalid: false,
			property: true,
		},
		reason:
			"the differential oracle is an executable-semantic layer in its own right (plan vs IR oracle, and the four-way live check); it needs no snapshot layer.",
	},
	{
		id: "conformance/compoundFuzzer",
		cov: {
			ir: true,
			pgSnapshot: false,
			mySnapshot: false,
			pgExec: true,
			myExec: true,
			differential: true,
			invalid: false,
			property: true,
		},
		reason:
			"the compound fuzzer cross-checks the write-sequences planner against the IR oracle across generated schemas, and its plan sequences run live via the oracle integration suite.",
	},
];

/** Assert the manifest rule; surfaced for the test and for tooling. */
export const manifestViolations = (
	manifest: readonly FeatureEntry[],
): string[] => {
	const byId = new Map<string, number>();
	const violations: string[] = [];
	for (const entry of manifest) {
		if (byId.has(entry.id)) {
			violations.push(`duplicate feature id ${entry.id}`);
		}
		byId.set(entry.id, 1);
		const hasExecSemantic =
			entry.cov.pgExec || entry.cov.myExec || entry.cov.differential;
		if (!hasExecSemantic && !entry.reason) {
			violations.push(
				`${entry.id} has no executable semantic coverage and no documented reason`,
			);
		}
	}
	return violations;
};
