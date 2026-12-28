// The random generator only yields compiling schemas, so these cases are what reach the rejection branches.
// Cases assert the issue code, not the message, because callers branch on the code.
import { column } from "@/builder/column";
import { immutable } from "@/builder/constraints";
import { definePlugin } from "@/builder/plugin";
import { defineTable } from "@/builder/table";
import type { BuildSchemaInput } from "@/engine/compiler";
import type {
	AnyColumnRef,
	ColumnIR,
	DefaultValue,
	EmptyRecord,
	ExpressionIR,
	SchemaIR,
	SchemaPlugin,
	TableIR,
} from "@/engine/ir";

const id = (): ColumnIR => column.id().$ir();

const ref = (name: string): AnyColumnRef =>
	// SAFETY: hand-built IR cases only pass refs to compiler/validator paths that read `kind` and `name`, never builder methods.
	({ kind: "column_ref", name }) as AnyColumnRef;

/** A minimal hand-built table, so a single field can be made invalid in place. */
const table = (name: string, patch: Partial<TableIR> = {}): TableIR => ({
	kind: "table",
	name,
	columns: { id: id() },
	indexes: [],
	uniques: [],
	foreignKeys: [],
	checks: [],
	...patch,
});

const col = (patch: Partial<ColumnIR> & { name: string }): ColumnIR => ({
	kind: "column",
	type: "integer",
	nullable: true,
	primaryKey: false,
	unique: false,
	indexed: false,
	autoIncrement: false,
	...patch,
});

type MalformedExpression =
	| { kind: "raw"; sql: string }
	| {
			kind: "binary";
			operator: "+";
			left: ExpressionIR;
			right: ExpressionIR;
	  };

const malformedExpression = (
	expression: ExpressionIR | MalformedExpression,
): ExpressionIR => {
	// SAFETY: deliberately constructs an invalid expression node to exercise compiler rejection branches.
	return expression as ExpressionIR;
};

type MalformedDefaultValue =
	| { kind: "sequence" }
	| { kind: "json"; value: { missing: undefined } };

const malformedDefault = (
	value: DefaultValue | MalformedDefaultValue,
): DefaultValue => {
	// SAFETY: deliberately constructs an invalid default value to exercise compiler rejection branches.
	return value as DefaultValue;
};

const malformedInput = (value: BuildSchemaInput | null): BuildSchemaInput => {
	// SAFETY: deliberately passes null to exercise the `invalid_schema_input` runtime guard.
	return value as BuildSchemaInput;
};

const malformedPlugin = (value: SchemaPlugin | null): SchemaPlugin => {
	// SAFETY: deliberately passes null to exercise the `invalid_plugin_definition` runtime guard.
	return value as SchemaPlugin;
};

const malformedTable = (value: TableIR | null): TableIR => {
	// SAFETY: deliberately passes null to exercise the `invalid_table_input` runtime guard.
	return value as TableIR;
};

const malformedTablesCallback = (
	callback: NonNullable<SchemaPlugin["tables"]> | (() => Promise<EmptyRecord>),
): NonNullable<SchemaPlugin["tables"]> => {
	// SAFETY: deliberately returns a Promise from `tables` to exercise the `invalid_callback_result` runtime guard.
	return callback as NonNullable<SchemaPlugin["tables"]>;
};

/** Legacy IR shape retained only to verify the clean raw-SQL refusal. */
const rawExpression = (sql: string): ExpressionIR =>
	malformedExpression({ kind: "raw", sql });

export interface MalformedCase {
	code: string;
	description: string;
	input: BuildSchemaInput;
}

/** Codes `buildSchema` can't produce; the completeness test exempts exactly these. */
export const BUILD_SCHEMA_EXEMPT_CODES: readonly {
	code: string;
	why: string;
}[] = [
	{
		code: "orphaned_plugin_artifacts",
		why: "a warning emitted only by `markPluginArtifactsOrphaned`, the post-compile maintenance function a host calls when a plugin is removed — never by `buildSchema`. Asserted directly in malformed.test.ts.",
	},
];

const plugin = (definition: Parameters<typeof definePlugin>[0]): SchemaPlugin =>
	definePlugin(definition);

export const MALFORMED_CASES: readonly MalformedCase[] = [
	{
		code: "invalid_table_name",
		description: "a table name that is a reserved word",
		input: { tables: { t: table("select") } },
	},
	{
		code: "invalid_table_name",
		description: "a table name containing a quote",
		input: { tables: { t: table('bad"name') } },
	},
	{
		code: "identifier_too_long",
		description: "a table name over 63 characters",
		input: { tables: { t: table(`t_${"x".repeat(70)}`) } },
	},
	{
		code: "identifier_too_long",
		description: "an authored foreign-key name over 63 characters",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					foreignKeys: [
						{
							kind: "foreign_key",
							name: `child_parent_${"x".repeat(60)}`,
							columns: [ref("id")],
							references: { table: "parent", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_column_name",
		description: "a column whose physical name starts with a digit",
		input: {
			tables: {
				t: table("t", { columns: { id: id(), bad: col({ name: "1st" }) } }),
			},
		},
	},
	{
		code: "duplicate_column",
		description: "two properties mapping to one physical column",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						a: col({ name: "same" }),
						b: col({ name: "same" }),
					},
				}),
			},
		},
	},
	{
		code: "unsafe_table_property",
		description: "a table keyed by __proto__",
		// `Object.fromEntries` defines an own enumerable `__proto__` property instead of mutating the prototype.
		input: { tables: Object.fromEntries([["__proto__", table("t")]]) },
	},
	{
		code: "unsafe_column_property",
		description: "a column keyed by constructor",
		input: {
			tables: {
				t: table("t", {
					columns: { id: id(), constructor: col({ name: "c" }) },
				}),
			},
		},
	},

	{
		code: "invalid_string_length",
		description: "a string column with no length",
		input: {
			tables: {
				t: table("t", {
					columns: { id: id(), s: col({ name: "s", type: "string" }) },
				}),
			},
		},
	},
	{
		code: "invalid_string_length",
		description: "a string column longer than 65535",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						s: col({ name: "s", type: "string", length: 70_000 }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_decimal_precision",
		description: "decimal precision above MySQL's maximum of 65",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						d: col({ name: "d", type: "decimal", precision: 80, scale: 2 }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_decimal_scale",
		description: "decimal scale above 30",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						d: col({ name: "d", type: "decimal", precision: 60, scale: 40 }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_decimal_scale",
		description: "decimal scale greater than precision",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						d: col({ name: "d", type: "decimal", precision: 4, scale: 8 }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_enum_values",
		description: "an enum column with no values",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({ name: "e", type: "enum", enumValues: [] }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_enum_values",
		description: "an enum column with duplicate values",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({ name: "e", type: "enum", enumValues: ["A", "A"] }),
					},
				}),
			},
		},
	},
	{
		code: "enum_value_exceeds_column_length",
		description: "an enum value longer than the column's declared length",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({
							name: "e",
							type: "enum",
							enumValues: ["SHORT", "MUCH_LONGER"],
							length: 5,
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_auto_increment_type",
		description: "autoIncrement on a non-integer column",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						s: col({ name: "s", type: "uuid", autoIncrement: true }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_default_now_column",
		description: "defaultNow() on a non-timestamp column",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						n: col({ name: "n", type: "integer", default: { kind: "now" } }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_default_value",
		description: "a string default on an integer column",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						n: col({
							name: "n",
							type: "integer",
							default: { kind: "literal", value: "nope" },
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_default_value",
		description: "an enum default outside the declared value set",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({
							name: "e",
							type: "enum",
							enumValues: ["A", "B"],
							default: { kind: "literal", value: "C" },
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_json_default_column",
		description: "a JSON default on a scalar column",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						n: col({
							name: "n",
							type: "integer",
							default: { kind: "json", value: {} },
						}),
					},
				}),
			},
		},
	},

	{
		code: "invalid_index_column",
		description: "an index on a column that does not exist",
		input: {
			tables: {
				t: table("t", {
					indexes: [{ kind: "index", name: "i", columns: [ref("nope")] }],
				}),
			},
		},
	},
	{
		code: "invalid_index_column",
		description: "an index predicate reading a column that does not exist",
		input: {
			tables: {
				t: table("t", {
					indexes: [
						{
							kind: "index",
							name: "i",
							columns: [ref("id")],
							where: {
								kind: "is_not_null",
								expression: { kind: "column", name: "nope" },
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "duplicate_index",
		description: "two indexes on the same columns",
		input: {
			tables: {
				t: table("t", {
					indexes: [
						{ kind: "index", name: "i1", columns: [ref("id")] },
						{ kind: "index", name: "i2", columns: [ref("id")] },
					],
				}),
			},
		},
	},
	{
		code: "invalid_unique_column",
		description: "a unique constraint on a column that does not exist",
		input: {
			tables: {
				t: table("t", {
					uniques: [{ kind: "unique", name: "u", columns: [ref("nope")] }],
				}),
			},
		},
	},
	{
		code: "duplicate_unique_constraint",
		description: "two unique constraints on the same columns",
		input: {
			tables: {
				t: table("t", {
					uniques: [
						{ kind: "unique", name: "u1", columns: [ref("id")] },
						{ kind: "unique", name: "u2", columns: [ref("id")] },
					],
				}),
			},
		},
	},
	{
		code: "invalid_check_column",
		description: "a check reading a column that does not exist",
		input: {
			tables: {
				t: table("t", {
					checks: [
						{
							kind: "check",
							name: "c",
							expression: {
								kind: "binary",
								operator: ">",
								left: { kind: "column", name: "nope" },
								right: { kind: "value", value: 0 },
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "duplicate_check_constraint",
		description: "two checks with the same expression",
		input: {
			tables: {
				t: table("t", {
					checks: [
						{
							kind: "check",
							name: "c1",
							expression: { kind: "value", value: true },
						},
						{
							kind: "check",
							name: "c2",
							expression: { kind: "value", value: true },
						},
					],
				}),
			},
		},
	},
	{
		code: "duplicate_table_object_name",
		description: "one table defining two objects with the same name",
		input: {
			tables: {
				t: table("t", {
					indexes: [{ kind: "index", name: "same", columns: [ref("id")] }],
					uniques: [{ kind: "unique", name: "same", columns: [ref("id")] }],
				}),
			},
		},
	},
	{
		code: "duplicate_schema_object_name",
		description: "two tables using one constraint name",
		input: {
			tables: {
				a: table("a", {
					indexes: [
						{ kind: "index", name: "shared_idx", columns: [ref("id")] },
					],
				}),
				b: table("b", {
					indexes: [
						{ kind: "index", name: "shared_idx", columns: [ref("id")] },
					],
				}),
			},
		},
	},
	{
		code: "duplicate_schema_object_name",
		description:
			"two constraint names that differ only past character 63, where postgres truncates",
		input: {
			tables: {
				a: table("a", {
					indexes: [
						{
							kind: "index",
							name: `i_${"x".repeat(60)}_a`,
							columns: [ref("id")],
						},
					],
				}),
				b: table("b", {
					indexes: [
						{
							kind: "index",
							name: `i_${"x".repeat(60)}_b`,
							columns: [ref("id")],
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_constraint_name",
		description: "a constraint name that is a reserved word",
		input: {
			tables: {
				t: table("t", {
					indexes: [{ kind: "index", name: "order", columns: [ref("id")] }],
				}),
			},
		},
	},

	{
		code: "unresolved_foreign_key_reference",
		description: "a foreign key with neither a resolver nor a target",
		input: {
			tables: {
				t: table("t", {
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("id")],
							references: { table: "", columns: [] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_foreign_key_table",
		description: "a foreign key naming a table that is not in the schema",
		input: {
			tables: {
				t: table("t", {
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("id")],
							references: { table: "ghost", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_foreign_key_reference_column",
		description: "a foreign key naming a column the target does not have",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("id")],
							references: { table: "parent", columns: ["ghost"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_foreign_key_reference",
		description:
			"a foreign key mapping two local columns onto one target column",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					columns: { id: id(), other: col({ name: "other", type: "bigint" }) },
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("id"), ref("other")],
							references: { table: "parent", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_foreign_key_column",
		description: "a foreign key over a local column that does not exist",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("ghost")],
							references: { table: "parent", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_foreign_key_set_null",
		description: "onDelete set_null on a NOT NULL column",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					columns: {
						id: id(),
						parentId: col({
							name: "parent_id",
							type: "bigint",
							nullable: false,
						}),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("parent_id")],
							references: { table: "parent", columns: ["id"] },
							onDelete: "set_null",
						},
					],
				}),
			},
		},
	},
	{
		code: "incompatible_foreign_key_column",
		description: "a foreign key between a uuid and a bigint",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					columns: {
						id: id(),
						parentId: col({ name: "parent_id", type: "uuid" }),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk",
							columns: [ref("parent_id")],
							references: { table: "parent", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "duplicate_foreign_key",
		description: "two foreign keys describing the same relationship",
		input: {
			tables: {
				parent: table("parent"),
				child: table("child", {
					columns: {
						id: id(),
						parentId: col({ name: "parent_id", type: "bigint" }),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "fk1",
							columns: [ref("parent_id")],
							references: { table: "parent", columns: ["id"] },
						},
						{
							kind: "foreign_key",
							name: "fk2",
							columns: [ref("parent_id")],
							references: { table: "parent", columns: ["id"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "unresolved_foreign_key_reference",
		description: "a resolver reaching a table the schema does not contain",
		input: {
			tables: {
				child: defineTable(
					"child",
					{ id: column.id(), parentId: column.bigint("parent_id") },
					(t) => ({
						fk: {
							kind: "foreign_key" as const,
							name: "fk",
							columns: [t.parentId],
							references: { table: "", columns: [] },
							referenceResolver: (schema) => schema.absent?.id,
						},
					}),
				),
			},
		},
	},

	{
		code: "invalid_auto_increment_column",
		description: "an autoIncrement column that leads no key",
		input: {
			tables: {
				t: table("counters", {
					columns: {
						seq: col({ name: "seq", type: "bigint", autoIncrement: true }),
						label: col({ name: "label", type: "string", length: 20 }),
					},
				}),
			},
		},
	},
	{
		code: "invalid_auto_increment_column",
		description: "two autoIncrement columns on one table",
		input: {
			tables: {
				t: table("counters", {
					columns: {
						a: col({
							name: "a",
							type: "bigint",
							autoIncrement: true,
							primaryKey: true,
						}),
						b: col({
							name: "b",
							type: "bigint",
							autoIncrement: true,
							unique: true,
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_enum_value_length",
		description: "an enum label over PostgreSQL's 63-byte NAMEDATALEN limit",
		input: {
			tables: {
				t: table("jobs", {
					columns: {
						id: id(),
						state: col({
							name: "state",
							type: "enum",
							enumName: "job_state",
							enumValues: ["b", "a".repeat(70)],
							length: 70,
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_expression_graph",
		description: "a check expression deeper than the compiler recursion limit",
		input: {
			tables: {
				t: table("deep_expression", {
					checks: [
						{
							kind: "check",
							name: "deep_expression_check",
							expression: (() => {
								let expression: ExpressionIR = { kind: "value", value: true };
								for (let depth = 0; depth < 65; depth += 1) {
									expression = { kind: "not", expression };
								}
								return expression;
							})(),
						},
					],
				}),
			},
		},
	},
	{
		code: "empty_expression",
		description: "a check containing an and() with no operands",
		input: {
			tables: {
				t: table("refunds", {
					checks: [
						{
							kind: "check",
							name: "refund_shape",
							expression: { kind: "logical", operator: "and", expressions: [] },
						},
					],
				}),
			},
		},
	},
	{
		code: "empty_membership_values",
		description: "a check containing in with no values",
		input: {
			tables: {
				t: table("membership", {
					checks: [
						{
							kind: "check",
							name: "membership_check",
							expression: {
								kind: "in",
								expression: { kind: "column", name: "id" },
								values: [],
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_expression_value",
		description: "a check containing a non-finite numeric literal",
		input: {
			tables: {
				t: table("non_finite", {
					checks: [
						{
							kind: "check",
							name: "non_finite_check",
							expression: {
								kind: "binary",
								operator: ">",
								left: { kind: "column", name: "id" },
								right: { kind: "value", value: Number.POSITIVE_INFINITY },
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "invalid_expression_domain_value",
		description: "a check compares an enum column with an undeclared label",
		input: {
			tables: {
				t: table("enum_domain", {
					columns: {
						id: id(),
						status: col({
							name: "status",
							type: "enum",
							enumName: "enum_domain_status",
							enumValues: ["OPEN", "CLOSED"],
						}),
					},
					checks: [
						{
							kind: "check",
							name: "enum_domain_check",
							expression: {
								kind: "binary",
								operator: "=",
								left: { kind: "column", name: "status" },
								right: { kind: "value", value: "UNKNOWN" },
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "incompatible_expression_operands",
		description: "a check performing arithmetic on a JSON column",
		input: {
			tables: {
				t: table("json_math", {
					columns: {
						id: id(),
						payload: col({ name: "payload", type: "json" }),
					},
					checks: [
						{
							kind: "check",
							name: "json_math_check",
							expression: malformedExpression({
								kind: "binary",
								operator: "+",
								left: { kind: "column", name: "payload" },
								right: { kind: "value", value: 1 },
							}),
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_arithmetic_expression",
		description: "a CHECK relies on target-specific arithmetic semantics",
		input: {
			tables: {
				t: table("numeric_math", {
					columns: {
						id: id(),
						amount: col({ name: "amount", type: "integer" }),
					},
					checks: [
						{
							kind: "check",
							name: "numeric_math_check",
							expression: malformedExpression({
								kind: "binary",
								operator: "+",
								left: { kind: "column", name: "amount" },
								right: { kind: "value", value: 1 },
							}),
						},
					],
				}),
			},
		},
	},

	{
		code: "unportable_character_ordering",
		description: "a CHECK relies on target-specific character sort order",
		input: {
			tables: {
				t: table("character_order", {
					columns: {
						id: id(),
						value: col({ name: "value", type: "string", length: 32 }),
					},
					checks: [
						{
							kind: "check",
							name: "character_order_check",
							expression: {
								kind: "binary",
								operator: "<",
								left: { kind: "column", name: "value" },
								right: { kind: "value", value: "z" },
							},
						},
					],
				}),
			},
		},
	},

	{
		code: "unsupported_raw_expression",
		description: "a legacy expression node contains raw SQL",
		input: {
			tables: {
				t: table("raw_check", {
					checks: [
						{
							kind: "check",
							name: "raw_check_predicate",
							expression: rawExpression("id > 0"),
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_regex_pattern",
		description: "a regular expression uses a non-portable character class",
		input: {
			tables: {
				t: table("regex_check", {
					columns: {
						id: id(),
						value: col({ name: "value", type: "string", length: 32 }),
					},
					checks: [
						{
							kind: "check",
							name: "regex_check_predicate",
							expression: {
								kind: "matches",
								expression: { kind: "column", name: "value" },
								pattern: "[a-z]+",
							},
						},
					],
				}),
			},
		},
	},

	{
		code: "unportable_inline_unique",
		description:
			"an inline .unique() on a wide varchar, which bypasses the MySQL key repair",
		input: {
			tables: {
				t: table("customers", {
					columns: {
						id: id(),
						email: col({
							name: "email",
							type: "string",
							length: 1000,
							unique: true,
						}),
					},
				}),
			},
		},
	},
	{
		code: "unportable_inline_unique",
		description:
			"an inline .unique() on a text column, which has no bounded key",
		input: {
			tables: {
				t: table("notes", {
					columns: {
						id: id(),
						body: col({ name: "body", type: "text", unique: true }),
					},
				}),
			},
		},
	},
	{
		code: "identifier_case_collision",
		description:
			"two columns differing only in case (MySQL folds column names)",
		input: {
			tables: {
				t: table("events", {
					columns: {
						id: id(),
						a: col({ name: "userId", type: "bigint" }),
						b: col({ name: "userid", type: "bigint" }),
					},
				}),
			},
		},
	},
	{
		code: "identifier_case_collision",
		description:
			"two tables differing only in case (lower_case_table_names 1/2 folds them)",
		input: { tables: { a: table("Ledger"), b: table("ledger") } },
	},
	{
		code: "unportable_foreign_key_width",
		description: "an integer foreign key against a bigint-shaped id",
		input: {
			tables: {
				orders: table("orders"),
				notes: table("notes", {
					columns: {
						id: id(),
						orderId: col({
							name: "order_id",
							type: "integer",
							nullable: false,
						}),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "notes_order_fk",
							columns: [ref("order_id")],
							references: { table: "orders", columns: ["id"] },
						},
					],
				}),
			},
		},
	},

	{
		code: "derived_identifier_too_long",
		description:
			"a guarded table whose derived senly_guard_* trigger name exceeds 63",
		input: {
			tables: {
				t: table(`billing_ledger_entries_for_reconciliation_batch_alpha_one`, {
					mutationGuard: {
						kind: "mutation_guard",
						name: "immutable",
						operations: ["update", "delete"],
						predicate: { kind: "all_rows" },
					},
				}),
			},
		},
	},
	{
		code: "duplicate_derived_identifier",
		description:
			"two guarded tables whose names agree on their first 51 characters",
		input: {
			tables: {
				// Both names are valid; only the derived guard-function names collide, after PostgreSQL truncates.
				a: table("billing_ledger_entries_for_reconciliation_batch_alp_a", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "undeletable",
						operations: ["delete"],
						predicate: { kind: "all_rows" },
					},
				}),
				b: table("billing_ledger_entries_for_reconciliation_batch_alp_b", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "undeletable",
						operations: ["delete"],
						predicate: { kind: "all_rows" },
					},
				}),
			},
		},
	},
	{
		code: "invalid_guard_column",
		description: "a freezeWhen naming a column the table does not have",
		input: {
			tables: {
				t: table("t", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "freeze_when",
						operations: ["update", "delete"],
						predicate: {
							kind: "old_column_in",
							column: "no_such_column",
							values: ["X"],
						},
					},
				}),
			},
		},
	},
	{
		code: "empty_freeze_values",
		description: "a freezeWhen with no terminal values",
		input: {
			tables: {
				t: table("empty_freeze", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "freeze_when",
						operations: ["update", "delete"],
						predicate: {
							kind: "old_column_in",
							column: "id",
							values: [],
						},
					},
				}),
			},
		},
	},
	{
		code: "writable_freeze_column",
		description: "a freezeWhen that lists its own column as writable",
		input: {
			tables: {
				t: table("writable_freeze", {
					columns: {
						id: id(),
						status: col({ name: "status", type: "string", length: 20 }),
					},
					mutationGuard: {
						kind: "mutation_guard",
						name: "freeze_when",
						operations: ["update", "delete"],
						predicate: {
							kind: "old_column_in",
							column: "status",
							values: ["DONE"],
							writable: ["status"],
						},
					},
				}),
			},
		},
	},
	{
		code: "invalid_guard_operation",
		description: "a guard that reads a previous row during insert",
		input: {
			tables: {
				t: table("insert_guard", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "insert_guard",
						operations: ["insert"],
						predicate: {
							kind: "old_column_in",
							column: "id",
							values: ["1"],
						},
					},
				}),
			},
		},
	},
	{
		code: "empty_guard_operations",
		description: "a mutation guard with no guarded operations",
		input: {
			tables: {
				t: table("empty_guard", {
					mutationGuard: {
						kind: "mutation_guard",
						name: "empty_guard",
						operations: [],
						predicate: { kind: "all_rows" },
					},
				}),
			},
		},
	},

	{
		code: "uninsertable_foreign_key_cycle",
		description: "a NOT NULL foreign-key cycle (no row can be inserted)",
		input: {
			tables: {
				a: table("a", {
					columns: {
						id: id(),
						bId: col({ name: "b_id", type: "bigint", nullable: false }),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "a_b_fk",
							columns: [ref("b_id")],
							references: { table: "b", columns: ["id"] },
						},
					],
				}),
				b: table("b", {
					columns: {
						id: id(),
						aId: col({ name: "a_id", type: "bigint", nullable: false }),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "b_a_fk",
							columns: [ref("a_id")],
							references: { table: "a", columns: ["id"] },
						},
					],
				}),
			},
		},
	},

	{
		code: "conflicting_table_definition",
		description: "two owners defining one table name with different shapes",
		input: {
			tables: { a: table("shared") },
			plugins: [
				plugin({
					name: "conflicting",
					tables: () => ({
						shared: defineTable("shared", {
							id: column.id(),
							extra: column.integer("extra"),
						}),
					}),
				}),
			],
		},
	},
	{
		code: "invalid_plugin_name",
		description: "a plugin name that is not an identifier",
		input: {
			tables: { t: table("t") },
			plugins: [plugin({ name: "not a name" })],
		},
	},
	{
		code: "duplicate_plugin_name",
		description: "two plugins with one name",
		input: {
			tables: { t: table("t") },
			plugins: [plugin({ name: "dup" }), plugin({ name: "dup" })],
		},
	},
	{
		code: "missing_plugin_dependency",
		description: "a plugin depending on one that is not installed",
		input: {
			tables: { t: table("t") },
			plugins: [plugin({ name: "needs", dependsOn: ["absent"] })],
		},
	},
	{
		code: "cyclic_plugin_dependency",
		description: "two plugins depending on each other",
		input: {
			tables: { t: table("t") },
			plugins: [
				plugin({ name: "left", dependsOn: ["right"] }),
				plugin({ name: "right", dependsOn: ["left"] }),
			],
		},
	},
	{
		code: "plugin_extends_unknown_table",
		description: "a plugin extending a table nothing defines",
		input: {
			tables: { t: table("t") },
			plugins: [
				plugin({
					name: "extender",
					extend: (schema) => ({
						ghost: schema.extendTable("users", {
							columns: { added: column.integer("added") },
						}),
					}),
				}),
			],
		},
	},
	{
		code: "unsafe_column_override",
		description: "a plugin re-declaring an existing column identically",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "overrider",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							columns: { id: column.id() },
						}),
					}),
				}),
			],
		},
	},
	{
		code: "conflicting_column_definition",
		description:
			"a plugin re-declaring an existing column with a different shape",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "redefiner",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							columns: { id: column.uuid("id") },
						}),
					}),
				}),
			],
		},
	},
	{
		code: "plugin_mutation_guard_unsupported",
		description: "a plugin attaching a mutation guard through extend",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "guarder",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							extras: () => [immutable()],
						}),
					}),
				}),
			],
		},
	},
	{
		code: "ownership_conflict",
		description: "two plugins adding a constraint with the same name",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "first",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							extras: (t) => {
								if (!t.id) throw new Error("expected users.id column ref");
								return [
									{
										kind: "index" as const,
										name: "contested_idx",
										columns: [t.id],
									},
								];
							},
						}),
					}),
				}),
				plugin({
					name: "second",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							extras: (t) => {
								if (!t.id) throw new Error("expected users.id column ref");
								return [
									{
										kind: "index" as const,
										name: "contested_idx",
										columns: [t.id],
									},
								];
							},
						}),
					}),
				}),
			],
		},
	},
	{
		// `appendTable` maps app and plugin records with the same key to one `schemaKey`.
		code: "duplicate_generated_identifier",
		description: "an app table and a plugin table sharing one record key",
		input: {
			tables: { users: table("app_thing") },
			plugins: [
				plugin({
					name: "p1",
					tables: () => ({
						users: defineTable("plugin_thing", { id: column.id() }),
					}),
				}),
			],
		},
	},

	{
		code: "invalid_schema_version",
		description: "a schemaVersion pin that is not an ISO date",
		input: { tables: { t: table("t") }, schemaVersion: "1.0" },
	},
	{
		code: "empty_key_columns",
		description: "an index declaring no columns and no expressions",
		input: {
			tables: {
				t: table("t", {
					indexes: [{ kind: "index", name: "empty_idx", columns: [] }],
				}),
			},
		},
	},
	{
		code: "empty_key_columns",
		description: "a unique declaring no columns and no expressions",
		input: {
			tables: {
				t: table("t", {
					uniques: [{ kind: "unique", name: "empty_uq", columns: [] }],
				}),
			},
		},
	},
	{
		code: "unportable_primary_key_width",
		description: "a primary key on a TEXT column (MySQL cannot index it)",
		input: {
			tables: {
				t: table("t", {
					columns: {
						body: col({ name: "body", type: "text", primaryKey: true }),
					},
				}),
			},
		},
	},
	{
		code: "unportable_primary_key_width",
		description: "a composite primary key over MySQL's 3072-byte key budget",
		input: {
			tables: {
				t: table("t", {
					columns: {
						a: col({
							name: "a",
							type: "string",
							length: 500,
							primaryKey: true,
							nullable: false,
						}),
						b: col({
							name: "b",
							type: "string",
							length: 500,
							primaryKey: true,
							nullable: false,
						}),
					},
				}),
			},
		},
	},
	{
		code: "reserved_identifier_prefix",
		description: "an authored column name with the reserved senly_ prefix",
		input: {
			tables: {
				t: table("t", {
					columns: { id: id(), bad: col({ name: "senly_custom" }) },
				}),
			},
		},
	},
	{
		code: "nullable_primary_key",
		description: "a column declared both primaryKey and nullable",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: { ...id(), primaryKey: true, nullable: true },
					},
				}),
			},
		},
	},
	{
		code: "invalid_default_column",
		description: "a default value of a kind the IR does not admit",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						n: {
							...col({ name: "n", type: "integer" }),
							default: malformedDefault({ kind: "sequence" }),
						},
					},
				}),
			},
		},
	},
	{
		code: "invalid_enum_name",
		description: "an explicit empty enumName (the EXP-013 escape hatch)",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({
							name: "e",
							type: "enum",
							enumValues: ["A", "B"],
							enumName: "",
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_enum_name",
		description: "an enumName that is not a valid identifier",
		input: {
			tables: {
				t: table("t", {
					columns: {
						id: id(),
						e: col({
							name: "e",
							type: "enum",
							enumValues: ["A", "B"],
							enumName: "bad name",
						}),
					},
				}),
			},
		},
	},
	{
		code: "conflicting_enum_type",
		description: "two same-named enum columns with different value lists",
		input: {
			tables: {
				a: table("ta", {
					columns: {
						id: id(),
						status: col({
							name: "status",
							type: "enum",
							enumValues: ["x", "y"],
							enumName: "status_enum",
						}),
					},
				}),
				b: table("tb", {
					columns: {
						id: id(),
						status: col({
							name: "status",
							type: "enum",
							enumValues: ["p", "q"],
							enumName: "status_enum",
						}),
					},
				}),
			},
		},
	},
	{
		code: "enum_name_collides_with_table",
		description:
			"an enum type name that is also a table name (PostgreSQL pg_type collision, audit S-001)",
		input: {
			tables: {
				users: table("users", {
					columns: {
						id: id(),
						status: col({
							name: "status",
							type: "enum",
							enumValues: ["a", "b"],
							enumName: "users",
						}),
					},
				}),
			},
		},
	},
	{
		code: "unsupported_array_column",
		description:
			"an SQL array cannot have equivalent write validation on PostgreSQL and MySQL",
		input: {
			tables: {
				t: table("array_table", {
					columns: {
						id: id(),
						values: col({
							name: "values",
							type: "text",
							array: { elementType: "text" },
						}),
					},
				}),
			},
		},
	},
	{
		code: "invalid_json_default_value",
		description: "a JSON default contains a value JSON would silently discard",
		input: {
			tables: {
				t: table("json_default", {
					columns: {
						id: id(),
						payload: col({
							name: "payload",
							type: "json",
							default: malformedDefault({
								kind: "json",
								value: { missing: undefined },
							}),
						}),
					},
				}),
			},
		},
	},
	{
		code: "foreign_key_target_not_unique",
		description: "a foreign key references a non-candidate target key",
		input: {
			tables: {
				parent: table("parent", {
					columns: {
						id: id(),
						code: col({ name: "code", type: "string", length: 32 }),
					},
				}),
				child: table("child", {
					columns: {
						id: id(),
						parentCode: col({
							name: "parent_code",
							type: "string",
							length: 32,
						}),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "child_parent_code_fk",
							columns: [ref("parent_code")],
							references: { table: "parent", columns: ["code"] },
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_btree_index_width",
		description: "a B-tree index can exceed the shared entry-size ceiling",
		input: {
			tables: {
				t: table("wide_index", {
					columns: {
						id: id(),
						value: col({ name: "value", type: "string", length: 700 }),
					},
					indexes: [
						{
							kind: "index",
							name: "wide_index_value",
							columns: [ref("value")],
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_partial_index",
		description: "a non-unique index has a PostgreSQL-only WHERE predicate",
		input: {
			tables: {
				t: table("partial_index", {
					indexes: [
						{
							kind: "index",
							name: "partial_index_id",
							columns: [ref("id")],
							where: {
								kind: "is_not_null",
								expression: { kind: "column", name: "id" },
							},
						},
					],
				}),
			},
		},
	},
	{
		code: "unsupported_key_expression",
		description: "an index includes an expression key",
		input: {
			tables: {
				t: table("expression_key", {
					columns: {
						id: id(),
						name: col({ name: "name", type: "string", length: 32 }),
					},
					indexes: [
						{
							kind: "index",
							name: "expression_key_idx",
							columns: [ref("name")],
							expressions: [{ kind: "value", value: 1 }],
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_unique_key",
		description: "a unique key exceeds MySQL's exact key-width limit",
		input: {
			tables: {
				t: table("wide_unique", {
					columns: {
						id: id(),
						value: col({ name: "value", type: "string", length: 1000 }),
					},
					uniques: [
						{
							kind: "unique",
							name: "wide_unique_value",
							columns: [ref("value")],
						},
					],
				}),
			},
		},
	},
	{
		code: "unportable_mysql_table_limit",
		description: "a bounded string exceeds the portable MySQL row-size budget",
		input: {
			tables: {
				t: table("oversized_row", {
					columns: {
						id: id(),
						value: col({ name: "value", type: "string", length: 20_000 }),
					},
				}),
			},
		},
	},
	{
		code: "unportable_self_referential_guard_action",
		description:
			"a guarded table uses a writing self-referential foreign-key action",
		input: {
			tables: {
				t: table("guarded_tree", {
					columns: {
						id: id(),
						parentId: col({ name: "parent_id", type: "bigint" }),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "guarded_tree_parent_fk",
							columns: [ref("parent_id")],
							references: { table: "guarded_tree", columns: ["id"] },
							onDelete: "cascade",
						},
					],
					mutationGuard: {
						kind: "mutation_guard",
						name: "undeletable",
						operations: ["delete"],
						predicate: { kind: "all_rows" },
					},
				}),
			},
		},
	},
	{
		code: "unportable_self_referential_check_action",
		description:
			"a writing self-reference uses a column with a generated domain CHECK",
		input: {
			tables: {
				t: table("checked_tree", {
					columns: {
						code: col({
							name: "code",
							type: "string",
							length: 32,
							nullable: false,
							primaryKey: true,
						}),
						parentCode: col({
							name: "parent_code",
							type: "string",
							length: 32,
						}),
					},
					foreignKeys: [
						{
							kind: "foreign_key",
							name: "checked_tree_parent_fk",
							columns: [ref("parent_code")],
							references: { table: "checked_tree", columns: ["code"] },
							onDelete: "cascade",
						},
					],
				}),
			},
		},
	},
	{
		code: "mutation_guard_requires_key",
		description: "an all-rows delete guard has no candidate key for MySQL",
		input: {
			tables: {
				t: table("guard_without_key", {
					columns: {
						value: col({ name: "value", type: "integer" }),
					},
					mutationGuard: {
						kind: "mutation_guard",
						name: "undeletable",
						operations: ["delete"],
						predicate: { kind: "all_rows" },
					},
				}),
			},
		},
	},
	{
		code: "invalid_schema_input",
		description: "the structured compiler input is null",
		input: malformedInput(null),
	},
	{
		code: "invalid_plugin_definition",
		description: "the plugin array contains a non-object value",
		input: {
			plugins: [malformedPlugin(null)],
		},
	},
	{
		code: "invalid_table_input",
		description: "a table map value is not a table",
		input: {
			tables: { invalid: malformedTable(null) },
		},
	},
	{
		code: "invalid_callback_result",
		description: "a plugin tables callback returns a Promise",
		input: {
			tables: {},
			plugins: [
				plugin({
					name: "async_tables",
					tables: malformedTablesCallback(() => Promise.resolve({})),
				}),
			],
		},
	},
];

/** Plugin compositions that must SUCCEED — the other half of the plugin path. */
export const VALID_PLUGIN_CASES: readonly {
	description: string;
	input: BuildSchemaInput;
	expect(schema: SchemaIR): void;
}[] = [
	{
		description: "a plugin contributing a table",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "audit",
					tables: () => ({
						audit_log: defineTable("audit_log", {
							id: column.id(),
							at: column.timestamptz("at").defaultNow(),
						}),
					}),
				}),
			],
		},
		expect: (schema) => {
			const audit = schema.tables.find((t) => t.name === "audit_log");
			if (!audit) throw new Error("plugin table was not contributed");
			if (audit.owner?.kind !== "plugin" || audit.owner.name !== "audit") {
				throw new Error(`plugin table owner is ${JSON.stringify(audit.owner)}`);
			}
		},
	},
	{
		description:
			"a plugin adding a column and an index to someone else's table",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "tiering",
					extend: (schema) => ({
						users: schema.extendTable("users", {
							columns: { tier: column.integer("tier") },
							extras: (t) => [
								{
									kind: "index" as const,
									name: "users_tier_idx",
									columns: [t.tier],
								},
							],
						}),
					}),
				}),
			],
		},
		expect: (schema) => {
			const users = schema.tables.find((t) => t.name === "users");
			if (!users?.columns.tier) throw new Error("extension column is missing");
			if (users.ownership?.columns.tier?.kind !== "plugin") {
				throw new Error("extension column ownership was not recorded");
			}
			if (!users.indexes.some((index) => index.name === "users_tier_idx")) {
				throw new Error("extension index is missing");
			}
		},
	},
	{
		description: "dependsOn orders the plugins so a dependent can extend",
		input: {
			tables: { users: table("users") },
			plugins: [
				plugin({
					name: "late",
					dependsOn: ["early"],
					extend: (schema) => ({
						billing: schema.extendTable("users", {
							columns: { balance: column.bigint("balance") },
						}),
					}),
				}),
				plugin({
					name: "early",
					tables: () => ({
						billing: defineTable("billing", { id: column.id() }),
					}),
				}),
			],
		},
		expect: (schema) => {
			const billing = schema.tables.find((t) => t.name === "billing");
			if (!billing?.columns.balance) {
				throw new Error("the dependent plugin's extension did not apply");
			}
		},
	},
	{
		description: "two identical definitions of one table are accepted",
		input: {
			tables: { a: table("shared"), b: { ...table("shared"), schemaKey: "b" } },
		},
		expect: (schema) => {
			if (schema.tables.filter((t) => t.name === "shared").length !== 1) {
				throw new Error("the identical definitions were not merged");
			}
		},
	},
];

/** Branches no `buildSchema` input can reach, recorded so coverage isn't misread as tested. */
export const UNREACHABLE_VALIDATIONS: readonly {
	code: string;
	site: string;
	why: string;
	/** The closest input that gets nearest to it, and what it produces instead. */
	nearest: { input: BuildSchemaInput; producesInstead: string | null };
}[] = [
	{
		code: "duplicate_table",
		site: "validators/schema.ts:284-292",
		why: "`buildSchema` registers tables in a Map keyed by physical name (compiler.ts:710,189-199), so two tables with one name are either merged by `sameTable` or rejected earlier as `conflicting_table_definition`. `validateTables` can never see the duplicate it checks for.",
		nearest: {
			input: {
				tables: { a: table("dup"), b: { ...table("dup"), schemaKey: "b" } },
			},
			producesInstead: null,
		},
	},
];
