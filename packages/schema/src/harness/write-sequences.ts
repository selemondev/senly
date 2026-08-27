/**
 * Produce writes that violate each supported schema invariant and state the
 * expected result for each database target.
 *
 * Expected outcomes can differ by target and carry a tracking identifier. The
 * live oracle reports when observed behavior no longer matches that contract.
 */
import type {
	CheckIR,
	ColumnIR,
	Dialect,
	ExpressionIR,
	SchemaIR,
	TableIR,
	UniqueIR,
} from "@/engine/ir";
import { quoteIdentifier } from "@/engine/validators/identifiers";

export type SqlValue = string | number | boolean | null | { raw: string };

export type Statement =
	| { kind: "insert"; table: string; values: Record<string, SqlValue> }
	| {
			kind: "insert_many";
			table: string;
			rows: Record<string, SqlValue>[];
	  }
	| {
			kind: "update";
			table: string;
			set: Record<string, SqlValue>;
			whereColumn: string;
			whereValue: SqlValue;
	  }
	| { kind: "delete"; table: string; whereColumn: string; whereValue: SqlValue }
	| { kind: "delete_all"; table: string }
	| { kind: "truncate"; table: string };

export type Outcome = "accept" | "reject";

export interface WriteSequence {
	/** Stable within a schema; used by the corpus and the shrinker. */
	id: string;
	/** What this attacks. */
	target: {
		table: string;
		object: string;
		kind: "check" | "unique" | "guard" | "foreign_key";
	};
	/** How the live oracle receives the violation. */
	vector:
		| "direct"
		| "multi_row"
		| "bulk_insert"
		| "fk_cascade"
		| "truncate"
		| "second_transaction";
	/** Rows that must exist first. Assumed to succeed. */
	setup: Statement[];
	/** The statement whose outcome is the test. */
	attack: Statement;
	expect: Record<Dialect, Outcome>;
	/** Tracking identifier when PostgreSQL and MySQL outcomes differ. */
	divergence?: string;
	/** Human-readable statement of what is being claimed. */
	rationale: string;
}

/** Invariants the generator could not build a witness for, and why. */
export interface Unattackable {
	table: string;
	object: string;
	reason: string;
}

export interface WriteSequencePlan {
	sequences: WriteSequence[];
	unattackable: Unattackable[];
}

const isoDate = (offsetDays: number): string => {
	const base = Date.UTC(2024, 0, 1) + offsetDays * 86_400_000;
	return new Date(base).toISOString().slice(0, 10);
};

const isoTimestamp = (offsetDays: number): string =>
	`${isoDate(offsetDays)} 00:00:00`;

/**
 * A value that satisfies the column's own declared shape, ignoring checks.
 * `variant` lets a caller ask for a *different* legal value (for uniqueness).
 */
export const legalValue = (column: ColumnIR, variant = 0): SqlValue => {
	if (column.array) return { raw: "ARRAY_PLACEHOLDER" };
	switch (column.type) {
		case "id":
		case "integer":
		case "bigint":
			return 1 + variant;
		case "decimal":
			return `${1 + variant}.0`;
		case "boolean":
			return variant % 2 === 0;
		case "uuid":
			return `00000000-0000-4000-8000-${String(variant).padStart(12, "0")}`;
		case "string": {
			const body = `v${variant}`;
			return body.slice(0, Math.max(1, column.length ?? 191));
		}
		case "text":
			return `t${variant}`;
		case "enum":
			return (
				column.enumValues?.[variant % Math.max(1, column.enumValues.length)] ??
				"A"
			);
		case "date":
			return isoDate(variant);
		case "timestamp":
		case "timestamptz":
			return isoTimestamp(variant);
		case "json":
			return `{"v":${variant}}`;
		default: {
			const unhandled: never = column.type;
			throw new Error(`no legal value for ${String(unhandled)}`);
		}
	}
};

const findColumn = (
	table: TableIR,
	physicalName: string,
): ColumnIR | undefined =>
	Object.values(table.columns).find((column) => column.name === physicalName);

/**
 * A row satisfying every NOT NULL, every CHECK, and no unique key in
 * particular. `variant` shifts every value so two calls produce two rows that
 * do not collide on anything.
 */
const baseRow = (table: TableIR, variant: number): Record<string, SqlValue> => {
	const row: Record<string, SqlValue> = {};
	for (const column of Object.values(table.columns)) {
		// Let the database supply identity/serial values and anything defaulted.
		if (column.type === "id" || column.autoIncrement) continue;
		if (column.nullable && column.default === undefined) {
			// NULL satisfies every CHECK vacuously, so nullable columns are filled
			// instead of skipped.
			row[column.name] = legalValue(column, variant);
			continue;
		}
		row[column.name] = legalValue(column, variant);
	}
	return row;
};

/**
 * A string value that is proven NOT to satisfy `col LIKE pattern` on BOTH
 * targets, or `undefined` when no such proof is available.
 *
 * MySQL `LIKE` is case-insensitive under its default collation, while
 * PostgreSQL's is case-sensitive. A witness must
 * therefore fail the *stricter* (case-insensitive) matcher — if it does not
 * match case-insensitively it cannot match case-sensitively either. The way to
 * guarantee that regardless of collation is to differ by a character with no
 * case at all: a digit.
 *
 * Only the class the generator actually emits is solved: a pattern whose first
 * character is a literal (`LIT%`, `LIT`, `LIT_…`), which forces the value to
 * *start* with that literal. A value starting with a digit distinct from the
 * pattern's first character cannot match, on either target. A pattern that
 * leads with a wildcard (`%`, `_`) does not constrain the first character, so
 * no such proof exists and the caller falls back to unattackable — honestly.
 */
const violatingLikeWitness = (
	column: ColumnIR,
	pattern: string,
): SqlValue | undefined => {
	const first = pattern[0];
	if (first === undefined || first === "%" || first === "_") return undefined;
	// A digit unequal to `first`. Digits are caseless, so the mismatch survives
	// MySQL's case-insensitive LIKE.
	const filler = first === "0" ? "1" : "0";
	const length = column.type === "string" ? (column.length ?? 191) : 8;
	return filler.repeat(Math.max(1, Math.min(8, length)));
};

/**
 * A string value proven NOT to satisfy `col ~ pattern` (PostgreSQL) and
 * `col REGEXP pattern` (MySQL), or `undefined`.
 *
 * Only an anchored literal prefix is solved — `^<literal>`, which both dialects
 * read as "must start with <literal>". The generator emits exactly one such
 * pattern (`^\+254`). Backslash escapes are unwrapped to recover the literal;
 * if the anchored prefix contains a regex metacharacter the class is not
 * provable and the caller falls back to unattackable.
 */
const violatingMatchesWitness = (
	column: ColumnIR,
	pattern: string,
): SqlValue | undefined => {
	if (!pattern.startsWith("^")) return undefined;
	// Unwrap escaped punctuation only. Escaped letters and digits introduce
	// classes, anchors, or backreferences; treating them as literals can produce
	// a witness that still matches the pattern.
	let literal = "";
	for (let index = 1; index < pattern.length; index += 1) {
		const character = pattern[index] as string;
		if (character === "\\") {
			const next = pattern[index + 1];
			if (next === undefined) return undefined;
			if (/[A-Za-z0-9]/.test(next)) break; // class/anchor/backreference: not a provable literal
			literal += next;
			index += 1;
			continue;
		}
		if ("[](){}.*+?|^$".includes(character)) break; // literal prefix ends here
		literal += character;
	}
	if (literal.length === 0) return undefined;
	const filler = literal[0] === "0" ? "1" : "0";
	const length = column.type === "string" ? (column.length ?? 191) : 8;
	return filler.repeat(Math.max(1, Math.min(8, length)));
};

/**
 * A value PROVABLY different from `literal` for the column's own declared
 * shape, or `undefined` when no such value can be constructed portably.
 *
 * Do not use a fixed `legalValue` as the witness. It can equal the literal,
 * satisfy the constraint, and misattribute the resulting rejection.
 *
 * `undefined` is the honest answer: an enum whose whole domain is the literal
 * cannot violate `col = literal` without tripping the domain CHECK, and a
 * JSON `=` comparison has target-dependent semantics — those are unattackable,
 * not misattacked.
 */
const differentFrom = (
	column: ColumnIR,
	literal: unknown,
): SqlValue | undefined => {
	// `col = NULL` is NULL, never FALSE: no row falsifies it.
	if (literal === null || literal === undefined) return undefined;
	switch (column.type) {
		case "boolean":
			return typeof literal === "boolean" ? !literal : undefined;
		case "id":
		case "integer":
		case "bigint":
			// bigint arithmetic for bigint literals: `Number(x) ± 1` rounds back to
			// x above 2^53, and the "falsification" would equal the literal.
			if (typeof literal === "bigint")
				return { raw: (literal + 1n).toString() };
			return typeof literal === "number" ? literal + 1 : undefined;
		case "decimal": {
			const numeric = Number(literal);
			return Number.isFinite(numeric) ? `${numeric + 1}.0` : undefined;
		}
		case "string":
		case "text": {
			const limit = column.type === "string" ? (column.length ?? 191) : 64;
			const base = String(literal);
			// A suffix is enough — unless truncation at the column's length would
			// turn it back into the literal; then flip the first character instead.
			// Sliced by code point so an astral-plane literal is never severed.
			const suffixed = [...`${base}x`].slice(0, Math.max(1, limit)).join("");
			if (suffixed !== base) return suffixed;
			const flipped = (base.startsWith("a") ? "b" : "a") + base.slice(1);
			return flipped === base ? undefined : flipped;
		}
		case "uuid":
			for (let variant = 0; variant < 3; variant += 1) {
				const candidate = legalValue(column, variant);
				if (candidate !== literal) return candidate;
			}
			return undefined;
		case "enum":
			// Another in-domain member, or honestly nothing: picking outside the
			// domain trips the enum CHECK, not the constraint under test.
			return (column.enumValues ?? []).find((value) => value !== literal);
		case "date": {
			const candidate = isoDate(7);
			return candidate === literal ? undefined : candidate;
		}
		case "timestamp":
		case "timestamptz": {
			const candidate = isoTimestamp(7);
			return candidate === literal ? undefined : candidate;
		}
		default:
			// json/jsonb/array: equality semantics differ per target (binary vs
			// normalized). Refuse rather than misattack.
			return undefined;
	}
};

/**
 * `literal - 1`, for falsifying `col > L` / `col >= L` — or `undefined` for a
 * non-numeric literal. A fixed "non-positive" witness is wrong for any
 * negative bound (`col > -5` with witness -1 SATISFIES the check).
 */
const oneLess = (column: ColumnIR, literal: unknown): SqlValue | undefined => {
	if (column.type === "decimal") {
		const numeric = Number(literal);
		return Number.isFinite(numeric) ? `${numeric - 1}.0` : undefined;
	}
	if (
		column.type === "integer" ||
		column.type === "bigint" ||
		column.type === "id"
	) {
		if (typeof literal === "bigint") return { raw: (literal - 1n).toString() };
		return typeof literal === "number" ? literal - 1 : undefined;
	}
	return undefined;
};

/**
 * `literal` (falsifies `col < L`) or `literal + 1` (falsifies `col <= L`),
 * for numeric literals only. The fixed-variant witness it replaces ignored
 * the literal's magnitude entirely.
 */
const oneOrMore = (
	column: ColumnIR,
	literal: unknown,
	above: boolean,
): SqlValue | undefined => {
	if (column.type === "decimal") {
		const numeric = Number(literal);
		return Number.isFinite(numeric)
			? `${numeric + (above ? 1 : 0)}.0`
			: undefined;
	}
	if (
		column.type === "integer" ||
		column.type === "bigint" ||
		column.type === "id"
	) {
		if (typeof literal === "bigint") {
			return { raw: (literal + (above ? 1n : 0n)).toString() };
		}
		return typeof literal === "number" ? literal + (above ? 1 : 0) : undefined;
	}
	return undefined;
};

/**
 * Solve one expression over `row` — making it FALSE (`wantFalse: true`) or
 * TRUE (`wantFalse: false`) — returning `undefined` on success or the reason
 * the shape is outside the solver's provable classes.
 *
 * Only the shapes the builder helpers actually emit are solved. Anything else
 * is reported as {@link Unattackable} rather than guessed at — an untested
 * invariant that is honestly named beats one that is silently skipped.
 * Shared by CHECK violation and partial-unique predicate (dis)satisfaction.
 */
const solveExpression = (
	table: TableIR,
	row: Record<string, SqlValue>,
	expression: ExpressionIR,
	wantFalse: boolean,
): string | undefined => {
	const apply = (
		inner: ExpressionIR,
		innerWantFalse: boolean,
	): string | undefined => solveExpression(table, row, inner, innerWantFalse);
	switch (expression.kind) {
		case "binary": {
			// `requiredWhen` builds `ne(<predicate>, true)`, so the left operand is
			// itself an expression. Falsifying `X != true` means making X true;
			// falsifying `X = true` means making X false. Both reduce to solving X.
			if (
				expression.left.kind !== "column" &&
				expression.right.kind === "value" &&
				typeof expression.right.value === "boolean" &&
				(expression.operator === "=" || expression.operator === "!=")
			) {
				const equals = expression.operator === "=";
				const literal = expression.right.value;
				// `X <op> literal` is false when X is the other truth value.
				const wantLeftTrue = wantFalse
					? !(equals === literal)
					: equals === literal;
				return apply(expression.left, !wantLeftTrue);
			}
			if (expression.left.kind !== "column") {
				return "binary comparison whose left side is not a bare column";
			}
			const column = findColumn(table, expression.left.name);
			if (!column) return `unknown column ${expression.left.name}`;
			if (expression.right.kind !== "value") {
				return "binary comparison against a non-literal";
			}
			const literal = expression.right.value;
			if (!wantFalse) {
				row[column.name] = literal as SqlValue;
				return undefined;
			}
			if (expression.operator === ">" || expression.operator === ">=") {
				const witness = oneLess(column, literal);
				if (witness === undefined) {
					return `cannot synthesise a value below ${String(literal)} for ${column.type} (${column.name})`;
				}
				row[column.name] = witness;
				return undefined;
			}
			if (expression.operator === "=") {
				const witness = differentFrom(column, literal);
				if (witness === undefined) {
					return `cannot synthesise a value differing from ${String(literal)} for ${column.type} (${column.name}) without tripping a different constraint`;
				}
				row[column.name] = witness;
				return undefined;
			}
			if (expression.operator === "!=") {
				// `col != NULL` is NULL, never FALSE — no row falsifies it, same as
				// `col = NULL` on the `=` branch.
				if (literal === null || literal === undefined) {
					return `cannot falsify ${expression.operator} NULL — the comparison is always NULL, never FALSE`;
				}
				row[column.name] = literal as SqlValue;
				return undefined;
			}
			if (expression.operator === "<" || expression.operator === "<=") {
				const witness = oneOrMore(
					column,
					literal,
					expression.operator === "<=",
				);
				if (witness === undefined) {
					return `cannot synthesise a value at or above ${String(literal)} for ${column.type} (${column.name})`;
				}
				row[column.name] = witness;
				return undefined;
			}
			return `unsupported operator ${expression.operator}`;
		}
		case "is_not_null": {
			if (expression.expression.kind !== "column") {
				return "IS NOT NULL over a non-column";
			}
			const column = findColumn(table, expression.expression.name);
			if (!column) return `unknown column ${expression.expression.name}`;
			if (wantFalse) {
				if (!column.nullable) {
					return `cannot NULL the NOT NULL column ${column.name}`;
				}
				row[column.name] = null;
			} else {
				row[column.name] = legalValue(column, 0);
			}
			return undefined;
		}
		case "is_null": {
			if (expression.expression.kind !== "column") {
				return "IS NULL over a non-column";
			}
			const column = findColumn(table, expression.expression.name);
			if (!column) return `unknown column ${expression.expression.name}`;
			row[column.name] = wantFalse ? legalValue(column, 0) : null;
			return undefined;
		}
		case "logical": {
			if (expression.expressions.length === 0) {
				return "empty logical node — the emitted DDL does not parse";
			}
			// ¬(a AND b) needs one false conjunct; ¬(a OR b) needs all false.
			if (expression.operator === "and") {
				if (!wantFalse) {
					for (const term of expression.expressions) {
						const failure = apply(term, false);
						if (failure) return failure;
					}
					return undefined;
				}
				const failures: string[] = [];
				for (const term of expression.expressions) {
					const failure = apply(term, true);
					if (!failure) return undefined;
					failures.push(failure);
				}
				return failures[0];
			}
			if (!wantFalse) {
				const failure = apply(expression.expressions[0] as ExpressionIR, false);
				return failure;
			}
			// Falsifying `a OR b OR …` requires every disjunct to be false at the
			// SAME time. Each disjunct is solved independently against the base row
			// (not cumulatively — a later term would otherwise overwrite an earlier
			// term's assignment to a shared column, and the solver would emit a row
			// that only falsifies the last term). If two disjuncts demand conflicting
			// values on a column both reference — a `requiredWhen`-style tautology
			// like `(c = true) != true OR c IS NOT NULL` needs `c = true` from the
			// first term and `c = NULL` from the second, and under SQL three-valued
			// logic no row can make the OR FALSE — the check is unattackable.
			const base = { ...row };
			const attempts: Record<string, SqlValue>[] = [];
			for (const term of expression.expressions) {
				const attempt = { ...base };
				const failure = solveExpression(table, attempt, term, true);
				if (failure) return failure;
				attempts.push(attempt);
			}
			const read = (terms: ExpressionIR[], into: Set<string>): void => {
				for (const term of terms) {
					if (term.kind === "column") {
						into.add(term.name);
					} else if (term.kind === "logical") {
						read(term.expressions, into);
					} else if ("expression" in term && term.expression) {
						read([term.expression as ExpressionIR], into);
					} else if ("left" in term && term.left) {
						read([term.left as ExpressionIR, term.right as ExpressionIR], into);
					}
				}
			};
			const referencedByTerm = expression.expressions.map((term) => {
				const referenced = new Set<string>();
				read([term], referenced);
				return referenced;
			});
			for (let i = 0; i < attempts.length; i += 1) {
				for (let j = i + 1; j < attempts.length; j += 1) {
					for (const name of referencedByTerm[i] ?? []) {
						if (!referencedByTerm[j]?.has(name)) continue;
						const left = attempts[i]?.[name];
						const right = attempts[j]?.[name];
						if (left !== undefined && right !== undefined && left !== right) {
							return `cannot falsify OR — disjuncts require conflicting values on ${name} (${String(left)} vs ${String(right)})`;
						}
					}
				}
			}
			for (const attempt of attempts) {
				for (const [name, value] of Object.entries(attempt)) {
					if (attempt[name] === base[name]) continue;
					row[name] = value;
				}
			}
			return undefined;
		}
		case "not":
			return apply(expression.expression, !wantFalse);
		case "in":
		case "not_in": {
			if (expression.expression.kind !== "column")
				return "IN over a non-column";
			const column = findColumn(table, expression.expression.name);
			if (!column) return "unknown column";
			const wantMember = (expression.kind === "in") !== wantFalse;
			if (wantMember) {
				// A member that ALSO respects the column's own domain — an
				// out-of-domain member would be rejected by the enum CHECK, not by
				// the constraint under test.
				const member = expression.values.find(
					(value) =>
						column.type !== "enum" ||
						(column.enumValues ?? []).includes(value as string),
				);
				if (member === undefined) return "empty IN list";
				row[column.name] = member as SqlValue;
				return undefined;
			}
			// Falsify: a legal value OUTSIDE the list. Iterating variants of the
			// column's own domain is exact for enums (the whole domain is tried)
			// and effectively so for everything else; a fixed variant could land
			// inside a low-cardinality list and satisfy the predicate instead.
			for (let variant = 0; variant < 64; variant += 1) {
				const candidate = legalValue(column, variant);
				if (!expression.values.some((value) => value === candidate)) {
					row[column.name] = candidate;
					return undefined;
				}
			}
			return `IN list covers the column's whole domain — the predicate cannot be falsified without tripping a different constraint`;
		}
		case "like":
		case "matches": {
			if (expression.expression.kind !== "column") {
				return `${expression.kind} over a non-column`;
			}
			const column = findColumn(table, expression.expression.name);
			if (!column) return `unknown column ${expression.expression.name}`;
			// To falsify `col LIKE p` the row must NOT match; to satisfy it, it
			// must. The pattern-with-witness solver only produces a *violating*
			// witness (proven on both targets), which is all `wantFalse` needs.
			if (!wantFalse) {
				row[column.name] = legalValue(column, 0);
				return undefined;
			}
			const witness =
				expression.kind === "like"
					? violatingLikeWitness(column, expression.pattern)
					: violatingMatchesWitness(column, expression.pattern);
			if (witness === undefined) {
				return `${expression.kind} pattern ${JSON.stringify(expression.pattern)} is outside the solver's provable classes (a leading-wildcard LIKE or a non-literal-prefix regex); no witness is portable across MySQL's case-insensitive matcher and PostgreSQL's case-sensitive one`;
			}
			row[column.name] = witness;
			return undefined;
		}
		case "column":
		case "value":
			return "bare column/value used as a predicate";
		default: {
			const unhandled: never = expression;
			return `unhandled ${JSON.stringify(unhandled)}`;
		}
	}
};

/**
 * Turn a CHECK expression into a row that makes it FALSE.
 */
const violateCheck = (
	table: TableIR,
	check: CheckIR,
): { row: Record<string, SqlValue> } | { reason: string } => {
	const row = baseRow(table, 0);
	const failure = solveExpression(table, row, check.expression, true);
	return failure ? { reason: failure } : { row };
};

/**
 * A row satisfying (`wantFalse: false`) or falsifying (`wantFalse: true`) a
 * partial unique's predicate, or the reason it is outside the solver's
 * provable classes. Solver assignments are variant-independent, so two rows
 * built from different variants agree on every predicate-read column — which
 * is what makes the post-solve key collision below predicate-preserving.
 */
const predicateRow = (
	table: TableIR,
	where: ExpressionIR,
	variant: number,
	wantFalse: boolean,
): { row: Record<string, SqlValue> } | { reason: string } => {
	const row = baseRow(table, variant);
	const failure = solveExpression(table, row, where, wantFalse);
	return failure ? { reason: failure } : { row };
};

const uniqueIsAttackable = (
	table: TableIR,
	unique: UniqueIR,
): string | undefined => {
	for (const member of unique.columns) {
		const column = findColumn(table, member.name);
		if (!column) return `unknown key column ${member.name}`;
		if (column.type === "id" || column.autoIncrement) {
			return `key includes the identity column ${member.name}, which the database assigns`;
		}
	}
	return undefined;
};

/**
 * The name of another unique key both rows share a value on, if any.
 *
 * A duplicate-row attack is only evidence about the constraint it names. If the
 * two rows also collide on some OTHER unique key, whichever the server checks
 * first is the one that rejects — and the sequence would be recording an
 * outcome it did not cause.
 */
const collidesOnAnotherKey = (
	table: TableIR,
	underTest: UniqueIR,
	first: Record<string, SqlValue>,
	second: Record<string, SqlValue>,
): string | undefined => {
	const same = (name: string): boolean =>
		JSON.stringify(first[name] ?? null) ===
		JSON.stringify(second[name] ?? null);

	for (const column of Object.values(table.columns)) {
		if (!column.unique) continue;
		// Members of the constraint under test are NOT skipped. A composite unique
		// one of whose members carries its own inline `unique()` can never be
		// isolated: colliding on the composite means copying that member's value,
		// which trips the single-column constraint first. The attack would record
		// an outcome the constraint under test did not cause.
		if (same(column.name)) return `the inline unique on ${column.name}`;
	}
	for (const other of table.uniques) {
		if (other === underTest || other.where) continue;
		if (other.columns.every((member) => same(member.name))) return other.name;
	}
	return undefined;
};

export const planWriteSequences = (schema: SchemaIR): WriteSequencePlan => {
	const sequences: WriteSequence[] = [];
	const unattackable: Unattackable[] = [];
	const byName = new Map(schema.tables.map((table) => [table.name, table]));

	for (const table of schema.tables) {
		for (const check of table.checks) {
			const solved = violateCheck(table, check);
			if ("reason" in solved) {
				unattackable.push({
					table: table.name,
					object: check.name,
					reason: solved.reason,
				});
				continue;
			}
			sequences.push({
				id: `${table.name}/${check.name}/direct`,
				target: { table: table.name, object: check.name, kind: "check" },
				vector: "direct",
				setup: [],
				attack: { kind: "insert", table: table.name, values: solved.row },
				expect: { postgres: "reject", mysql: "reject" },
				rationale: `a row falsifying CHECK "${check.name}" must be rejected on both targets (MySQL enforces CHECK from 8.0.16)`,
			});
			// The multi-row form: a statement whose FIRST row is legal and whose
			// second is not. A per-row mechanism must still reject the statement.
			sequences.push({
				id: `${table.name}/${check.name}/multi_row`,
				target: { table: table.name, object: check.name, kind: "check" },
				vector: "bulk_insert",
				setup: [],
				attack: {
					kind: "insert_many",
					table: table.name,
					rows: [baseRow(table, 5), solved.row],
				},
				expect: { postgres: "reject", mysql: "reject" },
				rationale: `a multi-row INSERT whose second row falsifies "${check.name}" must reject the whole statement`,
			});
		}

		for (const unique of table.uniques) {
			const blocked = uniqueIsAttackable(table, unique);
			if (blocked) {
				unattackable.push({
					table: table.name,
					object: unique.name,
					reason: blocked,
				});
				continue;
			}
			const partial = unique.where !== undefined;
			// A partial unique constrains only rows that satisfy its predicate. Solve
			// the predicate for both rows; variant-based rows can fall outside the
			// index and make a valid duplicate look unenforced.
			let first: Record<string, SqlValue>;
			let second: Record<string, SqlValue>;
			if (partial) {
				const solvedFirst = predicateRow(
					table,
					unique.where as ExpressionIR,
					1,
					false,
				);
				if ("reason" in solvedFirst) {
					unattackable.push({
						table: table.name,
						object: unique.name,
						reason: `partial unique predicate is outside the solver's provable classes: ${solvedFirst.reason}`,
					});
					continue;
				}
				const solvedSecond = predicateRow(
					table,
					unique.where as ExpressionIR,
					2,
					false,
				);
				if ("reason" in solvedSecond) {
					unattackable.push({
						table: table.name,
						object: unique.name,
						reason: `partial unique predicate is outside the solver's provable classes: ${solvedSecond.reason}`,
					});
					continue;
				}
				first = solvedFirst.row;
				second = solvedSecond.row;
			} else {
				first = baseRow(table, 1);
				second = baseRow(table, 2);
			}
			// Collide on the key, differ elsewhere. Solver assignments are
			// variant-independent, so copying key members cannot re-falsify the
			// predicate in `second`.
			for (const member of unique.columns) {
				second[member.name] = first[member.name] as SqlValue;
			}
			// …and differ on every OTHER unique key, or the attack proves nothing:
			// the row would be rejected by a constraint that is not the one under
			// test. Adjacent variants are used precisely so low-cardinality columns
			// (booleans, two-member enums) still take different values.
			const collision = collidesOnAnotherKey(table, unique, first, second);
			if (collision) {
				unattackable.push({
					table: table.name,
					object: unique.name,
					reason: `a second row colliding on "${unique.name}" also collides on "${collision}", so the attack would not isolate this constraint`,
				});
				continue;
			}
			sequences.push({
				id: `${table.name}/${unique.name}/duplicate`,
				target: { table: table.name, object: unique.name, kind: "unique" },
				vector: "direct",
				setup: [{ kind: "insert", table: table.name, values: first }],
				attack: { kind: "insert", table: table.name, values: second },
				expect: { postgres: "reject", mysql: "reject" },
				rationale: partial
					? `two rows colliding on partial unique "${unique.name}" with the predicate satisfied; postgres uses a partial index, MySQL an emulated tinyint generated column, and both must reject when the predicate holds`
					: `two rows colliding on unique "${unique.name}" must be rejected on both targets`,
			});
			// The same collision with a false predicate must be accepted on both
			// targets; otherwise conditional uniqueness is over-broad.
			if (partial) {
				const outsideFirst = predicateRow(
					table,
					unique.where as ExpressionIR,
					1,
					true,
				);
				const outsideSecond =
					"reason" in outsideFirst
						? outsideFirst
						: predicateRow(table, unique.where as ExpressionIR, 2, true);
				if (!("reason" in outsideFirst) && !("reason" in outsideSecond)) {
					for (const member of unique.columns) {
						outsideSecond.row[member.name] = outsideFirst.row[
							member.name
						] as SqlValue;
					}
					const outsideCollision = collidesOnAnotherKey(
						table,
						unique,
						outsideFirst.row,
						outsideSecond.row,
					);
					if (!outsideCollision) {
						sequences.push({
							id: `${table.name}/${unique.name}/outside_predicate`,
							target: {
								table: table.name,
								object: unique.name,
								kind: "unique",
							},
							vector: "direct",
							setup: [
								{ kind: "insert", table: table.name, values: outsideFirst.row },
							],
							attack: {
								kind: "insert",
								table: table.name,
								values: outsideSecond.row,
							},
							expect: { postgres: "accept", mysql: "accept" },
							rationale: `two rows colliding on "${unique.name}" with the predicate FALSE must be accepted on both targets — a partial index (postgres) and the NULL-keyed emulation column (MySQL) both exclude non-matching rows`,
						});
					}
				}
			}
		}

		const guard = table.mutationGuard;
		if (!guard) continue;

		const frozen = guard.predicate.kind === "old_column_in";
		const seedRow = baseRow(table, 1);
		if (frozen && guard.predicate.kind === "old_column_in") {
			const column = findColumn(table, guard.predicate.column);
			const value = guard.predicate.values[0];
			if (!column) {
				unattackable.push({
					table: table.name,
					object: guard.name,
					reason: `freeze column "${guard.predicate.column}" does not exist on the table`,
				});
				continue;
			}
			if (value === undefined) {
				unattackable.push({
					table: table.name,
					object: guard.name,
					reason: "freeze predicate has an empty value list",
				});
				continue;
			}
			seedRow[column.name] = value as SqlValue;
		}

		const keyColumn = Object.values(table.columns).find(
			(column) => column.primaryKey,
		);
		if (!keyColumn) {
			unattackable.push({
				table: table.name,
				object: guard.name,
				reason: "no primary key to address a single row with",
			});
			continue;
		}
		const seedKey: SqlValue = { raw: "LAST_SEEDED_KEY" };
		const setup: Statement[] = [
			{ kind: "insert", table: table.name, values: seedRow },
		];
		const mutable = Object.values(table.columns).find(
			(column) =>
				!column.primaryKey &&
				column.type !== "id" &&
				!column.array &&
				!column.autoIncrement,
		);

		for (const operation of guard.operations) {
			if (operation === "update") {
				if (!mutable) {
					unattackable.push({
						table: table.name,
						object: guard.name,
						reason: "no non-key column to UPDATE",
					});
					continue;
				}
				sequences.push({
					id: `${table.name}/${guard.name}/update_direct`,
					target: { table: table.name, object: guard.name, kind: "guard" },
					vector: "direct",
					setup,
					attack: {
						kind: "update",
						table: table.name,
						set: { [mutable.name]: legalValue(mutable, 9) },
						whereColumn: keyColumn.name,
						whereValue: seedKey,
					},
					expect: { postgres: "reject", mysql: "reject" },
					rationale: `a direct UPDATE on a ${guard.name} table must raise ST001 on both targets`,
				});
			} else {
				sequences.push({
					id: `${table.name}/${guard.name}/delete_direct`,
					target: { table: table.name, object: guard.name, kind: "guard" },
					vector: "direct",
					setup,
					attack: {
						kind: "delete",
						table: table.name,
						whereColumn: keyColumn.name,
						whereValue: seedKey,
					},
					expect: { postgres: "reject", mysql: "reject" },
					rationale: `a direct DELETE on a ${guard.name} table must raise ST001 on both targets`,
				});
				sequences.push({
					id: `${table.name}/${guard.name}/delete_all`,
					target: { table: table.name, object: guard.name, kind: "guard" },
					vector: "multi_row",
					setup: [
						...setup,
						{ kind: "insert", table: table.name, values: baseRow(table, 4) },
					],
					attack: { kind: "delete_all", table: table.name },
					expect: { postgres: "reject", mysql: "reject" },
					rationale: `an unqualified DELETE touching several rows must be rejected as a whole; the guard is FOR EACH ROW and aborts on the first`,
				});
			}
		}

		if (guard.operations.includes("delete")) {
			sequences.push({
				id: `${table.name}/${guard.name}/truncate`,
				target: { table: table.name, object: guard.name, kind: "guard" },
				vector: "truncate",
				setup,
				attack: { kind: "truncate", table: table.name },
				expect: { postgres: "reject", mysql: "reject" },
				rationale:
					"TRUNCATE bypasses row triggers, so PostgreSQL uses a statement trigger and MySQL uses an inbound sentinel foreign key; both reject rather than silently delete guarded rows",
			});
		}

		// Cascades into guarded children must activate the child guard on both targets.
		for (const foreignKey of table.foreignKeys) {
			if (foreignKey.onDelete !== "cascade") continue;
			if (!guard.operations.includes("delete")) continue;
			const parent = byName.get(foreignKey.references.table);
			if (!parent || parent.name === table.name) continue;
			const parentKey = Object.values(parent.columns).find(
				(column) => column.primaryKey,
			);
			if (!parentKey) continue;
			const localRef = foreignKey.columns[0];
			const parentRef = foreignKey.references.columns[0];
			if (!localRef || !parentRef) continue;

			const childRow = { ...seedRow, [localRef.name]: { raw: "PARENT_KEY" } };
			sequences.push({
				id: `${table.name}/${guard.name}/fk_cascade/${foreignKey.name}`,
				target: { table: table.name, object: guard.name, kind: "guard" },
				vector: "fk_cascade",
				setup: [
					{ kind: "insert", table: parent.name, values: baseRow(parent, 1) },
					{ kind: "insert", table: table.name, values: childRow },
				],
				attack: {
					kind: "delete",
					table: parent.name,
					whereColumn: parentKey.name,
					whereValue: { raw: "PARENT_KEY" },
				},
				expect: { postgres: "reject", mysql: "reject" },
				rationale: `deleting the parent reaches guarded "${table.name}": PostgreSQL fires the child guard during its native cascade; MySQL lowers the cascade through parent-trigger DML so the same child guard fires`,
			});
		}
	}

	// Every insert into a table with an inbound foreign key needs a matching
	// parent row to exist first — otherwise the setup itself is rejected by the
	// FK and the invariant is never actually tested (a live run only SKIPS such
	// sequences via MET-006). Seed the referenced parents, deduplicated by their
	// key, so a sequence that attacks a child table always attacks it against a
	// populated parent.
	for (const sequence of sequences) {
		const parents = referencedParents(byName, sequence);
		if (parents.length > 0) {
			sequence.setup = [...parents, ...sequence.setup];
		}
	}

	return { sequences, unattackable };
};

/**
 * The parent rows a write sequence needs to exist before any of its statements
 * run. For every insert in the sequence whose table has foreign keys, build one
 * insert per referenced parent row key, with the FK columns of the child mapped
 * onto the referenced columns of the parent.
 *
 * A parent row that is itself a child (a chain) is seeded transitively. A
 * placeholder key (`{ raw }`) cannot seed a parent, and the sequence that uses
 * it already establishes the relationship itself.
 */
const referencedParents = (
	byName: Map<string, TableIR>,
	sequence: WriteSequence,
): Statement[] => {
	const parents: Statement[] = [];
	const seeded = new Set<string>();
	let variant = 0;

	const consider = (statement: Statement, chain: Set<string>): void => {
		if (statement.kind !== "insert" && statement.kind !== "insert_many") return;
		const rows =
			statement.kind === "insert" ? [statement.values] : statement.rows;
		for (const row of rows) {
			const child = byName.get(statement.table);
			if (!child || chain.has(child.name)) continue;
			const nextChain = new Set(chain);
			nextChain.add(child.name);
			for (const foreignKey of child.foreignKeys) {
				if (foreignKey.references.table === child.name) continue;
				const parent = byName.get(foreignKey.references.table);
				if (!parent) continue;
				const parentKey: Record<string, SqlValue> = {};
				let complete = true;
				for (let i = 0; i < foreignKey.columns.length; i += 1) {
					const local = foreignKey.columns[i]?.name;
					const remote = foreignKey.references.columns[i];
					if (!local || !remote) continue;
					const value = row[local];
					if (value === undefined || typeof value === "object") {
						complete = false;
						break;
					}
					parentKey[remote] = value;
				}
				if (!complete) continue;
				const signature = `${parent.name}:${JSON.stringify(parentKey)}`;
				if (seeded.has(signature)) continue;
				seeded.add(signature);
				const parentRow = baseRow(parent, variant);
				variant += 1;
				for (const [name, value] of Object.entries(parentKey)) {
					parentRow[name] = value;
				}
				const parentInsert: Statement = {
					kind: "insert",
					table: parent.name,
					values: parentRow,
				};
				parents.push(parentInsert);
				consider(parentInsert, nextChain);
			}
		}
	};

	for (const statement of sequence.setup) {
		consider(statement, new Set());
	}
	consider(sequence.attack, new Set());
	return parents;
};

const renderValue = (dialect: Dialect, value: SqlValue): string => {
	if (value === null) return "NULL";
	if (typeof value === "object") return value.raw;
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "number") return String(value);
	const escaped =
		dialect === "mysql"
			? value.replaceAll("\\", "\\\\").replaceAll("'", "''")
			: value.replaceAll("'", "''");
	return `'${escaped}'`;
};

/**
 * Render one statement for a target.
 *
 * `{ raw }` values are placeholders the oracle substitutes with keys it learned
 * from earlier statements, so a sequence stays independent of generated ids.
 */
export const renderStatement = (
	dialect: Dialect,
	statement: Statement,
): string => {
	const table = quoteIdentifier(dialect, statement.table);
	switch (statement.kind) {
		case "insert": {
			const entries = Object.entries(statement.values);
			if (entries.length === 0) {
				return dialect === "postgres"
					? `insert into ${table} default values;`
					: `insert into ${table} () values ();`;
			}
			return `insert into ${table} (${entries
				.map(([name]) => quoteIdentifier(dialect, name))
				.join(", ")}) values (${entries
				.map(([, value]) => renderValue(dialect, value))
				.join(", ")});`;
		}
		case "insert_many": {
			const names = Object.keys(statement.rows[0] ?? {});
			if (names.length === 0) return `insert into ${table} () values ();`;
			return `insert into ${table} (${names
				.map((name) => quoteIdentifier(dialect, name))
				.join(", ")}) values ${statement.rows
				.map(
					(row) =>
						`(${names
							.map((name) => renderValue(dialect, row[name] ?? null))
							.join(", ")})`,
				)
				.join(", ")};`;
		}
		case "update":
			return `update ${table} set ${Object.entries(statement.set)
				.map(
					([name, value]) =>
						`${quoteIdentifier(dialect, name)} = ${renderValue(dialect, value)}`,
				)
				.join(
					", ",
				)} where ${quoteIdentifier(dialect, statement.whereColumn)} = ${renderValue(dialect, statement.whereValue)};`;
		case "delete":
			return `delete from ${table} where ${quoteIdentifier(dialect, statement.whereColumn)} = ${renderValue(dialect, statement.whereValue)};`;
		case "delete_all":
			return `delete from ${table};`;
		case "truncate":
			return `truncate table ${table};`;
		default: {
			const unhandled: never = statement;
			throw new Error(`unhandled statement ${JSON.stringify(unhandled)}`);
		}
	}
};

/** Every sequence whose two targets are expected to disagree. */
export const divergentSequences = (plan: WriteSequencePlan): WriteSequence[] =>
	plan.sequences.filter(
		(sequence) => sequence.expect.postgres !== sequence.expect.mysql,
	);
