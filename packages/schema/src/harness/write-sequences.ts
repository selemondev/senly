// Expected outcomes can differ by target and carry a tracking id; the live oracle reports when behavior drifts from them.
import type {
	CheckIR,
	ColumnIR,
	Dialect,
	ExpressionIR,
	ExpressionValue,
	SchemaIR,
	TableIR,
	UniqueIR,
} from "@/engine/ir";
import { parsePortableRegexClassPattern } from "@/engine/patterns";
import { quoteIdentifier } from "@/engine/validators/identifiers";

export type SqlValue = string | number | boolean | null | { raw: string };

const isBigIntValue = (value: ExpressionValue): value is bigint =>
	Object.prototype.toString.call(value) === "[object BigInt]";

const isNumberValue = (value: ExpressionValue | SqlValue): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

const isRawSqlValue = (value: SqlValue): value is { raw: string } =>
	value !== null && Object.prototype.toString.call(value) === "[object Object]";

const expressionValueToSqlValue = (value: ExpressionValue): SqlValue =>
	isBigIntValue(value) ? { raw: value.toString() } : value;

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

/** A value satisfying the column's declared shape, ignoring checks; `variant` picks a different legal value. */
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

// Satisfies every NOT NULL and CHECK; `variant` shifts every value so two rows never collide.
const baseRow = (table: TableIR, variant: number) => {
	const row: Record<string, SqlValue> = {};
	for (const column of Object.values(table.columns)) {
		// Let the database supply identity/serial values and anything defaulted.
		if (column.type === "id" || column.autoIncrement) continue;
		if (column.nullable && column.default === undefined) {
			// NULL satisfies every CHECK vacuously, so nullable columns are filled instead of skipped.
			row[column.name] = legalValue(column, variant);
			continue;
		}
		row[column.name] = legalValue(column, variant);
	}
	return row;
};

// Only literal-first patterns are solved; a leading wildcard leaves no provable violating value.
const violatingLikeWitness = (
	column: ColumnIR,
	pattern: string,
): SqlValue | undefined => {
	const first = pattern[0];
	if (first === undefined || first === "%" || first === "_") return undefined;
	// Digits are caseless, so the mismatch survives MySQL's case-insensitive LIKE.
	const filler = first === "0" ? "1" : "0";
	const length = column.type === "string" ? (column.length ?? 191) : 8;
	return filler.repeat(Math.max(1, Math.min(8, length)));
};

// Only an anchored literal prefix (`^lit`) is solved; a metacharacter in it makes the class unprovable.
const violatingMatchesWitness = (
	column: ColumnIR,
	pattern: string,
): SqlValue | undefined => {
	if (parsePortableRegexClassPattern(pattern)) return "!";
	if (!pattern.startsWith("^")) return undefined;
	// Escaped letters and digits introduce classes or backreferences, so only escaped punctuation is literal.
	let literal = "";
	for (let index = 1; index < pattern.length; index += 1) {
		const character = pattern[index];
		if (character === undefined) break;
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

// A fixed legal value could equal the literal and misattribute the rejection; `undefined` means no portable witness.
const differentFrom = (
	column: ColumnIR,
	literal: ExpressionValue,
): SqlValue | undefined => {
	// `col = NULL` is NULL, never FALSE: no row falsifies it.
	if (literal === null) return undefined;
	switch (column.type) {
		case "boolean":
			return literal === true || literal === false ? !literal : undefined;
		case "id":
		case "integer":
		case "bigint":
			// Use bigint arithmetic: `Number(x) ± 1` rounds back to x above 2^53.
			if (isBigIntValue(literal)) return { raw: (literal + 1n).toString() };
			return isNumberValue(literal) ? literal + 1 : undefined;
		case "decimal": {
			const numeric = Number(literal);
			return Number.isFinite(numeric) ? `${numeric + 1}.0` : undefined;
		}
		case "string":
		case "text": {
			const limit = column.type === "string" ? (column.length ?? 191) : 64;
			const base = String(literal);
			// Flip the first character if truncation would undo the suffix; slice by code point to keep astral characters whole.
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
			// Picking outside the domain would trip the enum CHECK, not the constraint under test.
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
			// JSON equality differs per target, so refuse rather than misattack.
			return undefined;
	}
};

// A fixed non-positive witness fails for negative bounds: `col > -5` accepts -1.
const oneLess = (
	column: ColumnIR,
	literal: ExpressionValue,
): SqlValue | undefined => {
	if (column.type === "decimal") {
		const numeric = Number(literal);
		return Number.isFinite(numeric) ? `${numeric - 1}.0` : undefined;
	}
	if (
		column.type === "integer" ||
		column.type === "bigint" ||
		column.type === "id"
	) {
		if (isBigIntValue(literal)) return { raw: (literal - 1n).toString() };
		return isNumberValue(literal) ? literal - 1 : undefined;
	}
	return undefined;
};

// `literal` falsifies `col < L`; `literal + 1` falsifies `col <= L`.
const oneOrMore = (
	column: ColumnIR,
	literal: ExpressionValue,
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
		if (isBigIntValue(literal)) {
			return { raw: (literal + (above ? 1n : 0n)).toString() };
		}
		return isNumberValue(literal) ? literal + (above ? 1 : 0) : undefined;
	}
	return undefined;
};

// Unsolvable shapes are reported as unattackable rather than guessed, since a named gap beats a silent skip.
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
			// `requiredWhen` builds `ne(<predicate>, true)`, so falsifying it reduces to solving the inner predicate.
			if (
				expression.left.kind !== "column" &&
				expression.right.kind === "value" &&
				(expression.right.value === true || expression.right.value === false) &&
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
				row[column.name] = expressionValueToSqlValue(literal);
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
				// `col != NULL` is NULL, never FALSE, so no row falsifies it.
				if (literal === null) {
					return `cannot falsify ${expression.operator} NULL — the comparison is always NULL, never FALSE`;
				}
				row[column.name] = expressionValueToSqlValue(literal);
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
			const firstTerm = expression.expressions[0];
			if (firstTerm === undefined) {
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
				const failure = apply(firstTerm, false);
				return failure;
			}
			// Each disjunct is solved against the base row, not cumulatively, so later terms can't overwrite earlier ones.
			// Conflicting demands on a shared column mean no row makes the OR false, so the check is unattackable.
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
					switch (term.kind) {
						case "column":
							into.add(term.name);
							break;
						case "logical":
							read(term.expressions, into);
							break;
						case "not":
						case "is_null":
						case "is_not_null":
						case "in":
						case "not_in":
						case "like":
						case "matches":
							read([term.expression], into);
							break;
						case "binary":
							read([term.left, term.right], into);
							break;
						case "value":
							break;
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
				// An out-of-domain member would trip the enum CHECK, not the constraint under test.
				const member = expression.values.find(
					(value) =>
						column.type !== "enum" ||
						(column.enumValues ?? []).some((enumValue) => enumValue === value),
				);
				if (member === undefined) return "empty IN list";
				row[column.name] = expressionValueToSqlValue(member);
				return undefined;
			}
			// Try many variants: a fixed one could land inside a small list and satisfy the predicate.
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
			// The LIKE solver only produces violating witnesses, which is all `wantFalse` needs.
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

const violateCheck = (
	table: TableIR,
	check: CheckIR,
): { row: Record<string, SqlValue> } | { reason: string } => {
	const row = baseRow(table, 0);
	const failure = solveExpression(table, row, check.expression, true);
	return failure ? { reason: failure } : { row };
};

// Solver assignments are variant-independent, so rows from different variants agree on predicate columns.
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

// If the rows also collide on another unique key, that key may reject first and the attack records the wrong cause.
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
		// A composite member with its own inline `unique()` trips that constraint first, so the composite can't be isolated.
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
			// A legal first row and an illegal second: a per-row mechanism must still reject the whole statement.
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
			const where = unique.where;
			// Solve the predicate for both rows, or they may fall outside the partial index and look unenforced.
			let first: Record<string, SqlValue>;
			let second: Record<string, SqlValue>;
			if (where !== undefined) {
				const solvedFirst = predicateRow(table, where, 1, false);
				if ("reason" in solvedFirst) {
					unattackable.push({
						table: table.name,
						object: unique.name,
						reason: `partial unique predicate is outside the solver's provable classes: ${solvedFirst.reason}`,
					});
					continue;
				}
				const solvedSecond = predicateRow(table, where, 2, false);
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
			// Copying key members can't re-falsify the predicate, since solver assignments are variant-independent.
			for (const member of unique.columns) {
				const value = first[member.name];
				if (value !== undefined) second[member.name] = value;
			}
			// Rows must differ on every other unique key; adjacent variants keep low-cardinality columns distinct.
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
				rationale:
					where !== undefined
						? `two rows colliding on partial unique "${unique.name}" with the predicate satisfied; postgres uses a partial index, MySQL an emulated tinyint generated column, and both must reject when the predicate holds`
						: `two rows colliding on unique "${unique.name}" must be rejected on both targets`,
			});
			// The same collision with a false predicate must be accepted, or conditional uniqueness is over-broad.
			if (where !== undefined) {
				const outsideFirst = predicateRow(table, where, 1, true);
				const outsideSecond =
					"reason" in outsideFirst
						? outsideFirst
						: predicateRow(table, where, 2, true);
				if (!("reason" in outsideFirst) && !("reason" in outsideSecond)) {
					for (const member of unique.columns) {
						const value = outsideFirst.row[member.name];
						if (value !== undefined) outsideSecond.row[member.name] = value;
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
			seedRow[column.name] = expressionValueToSqlValue(value);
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

	// Seed referenced parents first, or the FK rejects the setup and the invariant is never tested.
	for (const sequence of sequences) {
		const parents = referencedParents(byName, sequence);
		if (parents.length > 0) {
			sequence.setup = [...parents, ...sequence.setup];
		}
	}

	return { sequences, unattackable };
};

// Chains are seeded transitively; a `{ raw }` placeholder can't seed a parent, and its sequence sets up the link itself.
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
					if (value === undefined || value === null || isRawSqlValue(value)) {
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
	if (isRawSqlValue(value)) return value.raw;
	if (value === true) return "true";
	if (value === false) return "false";
	if (isNumberValue(value)) return String(value);
	const escaped =
		dialect === "mysql"
			? value.replaceAll("\\", "\\\\").replaceAll("'", "''")
			: value.replaceAll("'", "''");
	return `'${escaped}'`;
};

/** `{ raw }` values are placeholders the oracle fills with keys from earlier statements, so sequences don't depend on ids. */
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

export const divergentSequences = (plan: WriteSequencePlan): WriteSequence[] =>
	plan.sequences.filter(
		(sequence) => sequence.expect.postgres !== sequence.expect.mysql,
	);
