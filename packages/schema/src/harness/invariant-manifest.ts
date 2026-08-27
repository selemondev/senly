/**
 * Independent expected set for the invariant registry. Tests compare IDs,
 * statuses, and phases exactly, so an invariant cannot disappear silently.
 *
 * Keep this list separate from `INVARIANTS`. Generating it from the registry
 * would make missing entries invisible by construction.
 */
import type { InvariantStatus } from "@/harness/invariants";

export interface ManifestEntry {
	id: string;
	status: InvariantStatus;
	phase: 1 | 2 | 3 | 4 | 5 | 7;
}

/**
 * Retired invariants remain recorded so a re-added ID is recognized rather
 * than treated as new. Each names the compiler check that replaced it.
 */
export const RETIRED: readonly {
	id: string;
	on: string;
	replacedBy: string;
}[] = [
	{
		id: "TRG-001",
		on: "2026-08-03",
		replacedBy:
			"engine/generators/literals.ts — one dialect-aware escaper, so a guard literal cannot be emitted wrong (finding EXP-001)",
	},
	{
		id: "TRG-004",
		on: "2026-08-03",
		replacedBy:
			"MySQL parent-trigger DML lowering plus child mutation guards (finding GAP-003)",
	},
	{
		id: "REF-009",
		on: "2026-08-03",
		replacedBy: "invalid_guard_column in validators/schema.ts",
	},
	{
		id: "UNQ-007",
		on: "2026-08-03",
		replacedBy:
			"derived_identifier_too_long / duplicate_derived_identifier in validators/derived-names.ts (finding EXP-006)",
	},
	{
		id: "DET-004",
		on: "2026-08-03",
		replacedBy:
			"engine/validators/stable.ts — one total canonical-string function (finding EXP-005)",
	},
	{
		id: "NAM-002",
		on: "2026-08-05",
		replacedBy:
			"identifierPattern (NAM-001) itself — ASCII-only names make bytes == characters, so the byte-length predicate was vacuous. Re-add WITH the distinction if the pattern is ever widened past ASCII.",
	},
	{
		id: "NAM-005-COL",
		on: "2026-08-03",
		replacedBy:
			"identifier_case_collision in validators/schema.ts (finding EXP-007)",
	},
	{
		id: "NAM-005-TBL",
		on: "2026-08-03",
		replacedBy:
			"identifier_case_collision in validators/schema.ts (finding EXP-007)",
	},
	{
		id: "TYP-009",
		on: "2026-08-03",
		replacedBy:
			"unportable_inline_unique in validators/schema.ts (finding EXP-002)",
	},
	{
		id: "TYP-010",
		on: "2026-08-03",
		replacedBy:
			"unportable_foreign_key_width in validators/schema.ts (finding EXP-008)",
	},
	{
		id: "UNQ-005",
		on: "2026-08-03",
		replacedBy:
			"renderCreateTable emits a composite PRIMARY KEY (a,b) for >1 primaryKey column — valid DDL (finding EXP-009)",
	},
	{
		id: "DIV-017-UPD",
		on: "2026-08-03",
		replacedBy:
			"MySQL trigger emulation for every cascading/nulling update action (finding EXP-012)",
	},
	{
		id: "CYC-003",
		on: "2026-08-03",
		replacedBy: "uninsertable_foreign_key_cycle in validators/schema.ts",
	},
	{
		id: "LOWER-001",
		on: "2026-08-03",
		replacedBy:
			"by design: runtimeDefaultUuidV7 is supplied at runtime, not emitted as a database default",
	},
	{
		id: "LOWER-002",
		on: "2026-08-03",
		replacedBy:
			"by design: runtimeOnUpdateNow is supplied by the caller; database-side enforcement could conflict",
	},
	{
		id: "TYP-003-PG",
		on: "2026-08-03",
		replacedBy:
			"invalid_enum_value_length (byte limit) in validators/schema.ts (finding EXP-010)",
	},
	{
		id: "TYP-004-KEY",
		on: "2026-08-03",
		replacedBy:
			"invalid_auto_increment_column in validators/schema.ts (finding EXP-004)",
	},
	{
		id: "EXPR-001",
		on: "2026-08-03",
		replacedBy: "empty_expression in validators/schema.ts (finding EXP-011)",
	},
	{
		id: "DIV-009-ENUM",
		on: "2026-08-03",
		replacedBy:
			"builder/column.ts derives enumName, making the bad state unrepresentable (finding EXP-013)",
	},
	{
		id: "UNQ-008",
		on: "2026-08-03",
		replacedBy:
			"derived_identifier_too_long / duplicate_derived_identifier in validators/derived-names.ts (finding EXP-006)",
	},
];

/** Every invariant the registry must contain. */
export const MANIFEST: readonly ManifestEntry[] = [
	{ id: "REF-001", status: "enforced", phase: 1 },
	{ id: "REF-002", status: "enforced", phase: 1 },
	{ id: "REF-003", status: "enforced", phase: 1 },
	{ id: "REF-005", status: "enforced", phase: 1 },
	{ id: "REF-006", status: "enforced", phase: 1 },
	{ id: "REF-008", status: "enforced", phase: 1 },
	{ id: "UNQ-004", status: "enforced", phase: 1 },
	{ id: "TYP-011", status: "enforced", phase: 1 },
	{ id: "DRV-001", status: "enforced", phase: 1 },
	{ id: "EXPR-002", status: "divergence", phase: 1 },
	{ id: "LOWER-003", status: "divergence", phase: 3 },
	{ id: "TRG-002", status: "enforced", phase: 2 },
	{ id: "TRG-003", status: "enforced", phase: 2 },
	{ id: "TRG-005", status: "enforced", phase: 2 },
	{ id: "TRG-006", status: "enforced", phase: 2 },
];
