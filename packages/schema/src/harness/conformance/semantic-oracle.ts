/**
 * Model portable constraint behavior directly from `SchemaIR`, without
 * generated SQL or a database.
 *
 * Given a `SchemaIR` and a sequence of abstract insert / update / delete
 * operations, predict, purely from the IR, whether each operation is accepted
 * or rejected. It never consults generated SQL and never talks to a server; the
 * model IS the intended semantics, derived from the same constraint objects the
 * generators read. That independence is the whole point of the differential:
 * the oracle is a third, separate implementation that must agree with both the
 * declared plan and the two live targets, and it is deliberately the weakest
 * link, because it catches the silent disagreements the other two share — both
 * databases accepting the same wrong thing.
 *
 * Supported constraint subset:
 *   - NOT NULL
 *   - PRIMARY KEY (uniqueness)
 *   - UNIQUE / conditional (partial) unique — the predicate decides whether a
 *     row participates, and NULL means "does not participate", exactly as the
 *     partial index and the MySQL discriminator column both express.
 *   - checks, including `positive()`, evaluated with SQL three-valued logic
 *     (a CHECK passes when the expression is TRUE *or* UNKNOWN).
 *   - single and composite foreign keys (referenced row must exist across the
 *     whole key tuple; NULL on any local column skips the constraint).
 *
 * Out of scope, and documented in the README: mutation guards
 * (append-only / freeze, which are TRIGGERS that fire on a DB write, not a
 * declarative constraint the model can evaluate from the IR data alone) and
 * json/jsonb equality (binary vs normalized, target-dependent).
 *
 * The `Statement` shape and three-valued logic are shared with the property
 * harness (`../write-sequences.ts`) so the same abstract operation that runs
 * here can be rendered for the live servers.
 */
import type {
	ExpressionIR,
	ExpressionValue,
	SchemaIR,
	TableIR,
} from "@/engine/ir";
import type { SqlValue, Statement } from "@/harness/write-sequences";

export type Verdict = "accept" | "reject";

export interface OracleDecision {
	verdict: Verdict;
	/** Which constraint rejected it, when `verdict === "reject"`. */
	reason?: string;
}

/** SQL three-valued truth. */
export type Tri = true | false | null;

type FlatKeyValue = string | number | boolean | bigint;

const isRawSql = (value: SqlValue): value is { raw: string } =>
	value !== null && Object.prototype.toString.call(value) === "[object Object]";

const isBigInt = (value: ExpressionValue | FlatKeyValue): value is bigint =>
	Object.prototype.toString.call(value) === "[object BigInt]";

const isNumber = (value: FlatKeyValue): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

const isString = (value: FlatKeyValue): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isBoolean = (value: FlatKeyValue): value is boolean =>
	Object.prototype.toString.call(value) === "[object Boolean]";

const toSqlValue = (value: ExpressionValue): SqlValue => {
	if (value === null) return null;
	// SqlValue has no bigint; a bigint literal renders as a raw numeric string.
	if (isBigInt(value)) return { raw: value.toString() };
	return value;
};

/**
 * Equality for uniqueness and FK lookups. NULL is never equal to itself — a key
 * component that is NULL excludes a row from a unique index and skips an FK.
 * `{ raw }` values (rendered verbatim SQL) compare by their string form.
 */
export const keyValueEqual = (a: SqlValue, b: SqlValue): boolean => {
	if (a === null || b === null) return false;
	const flatA: FlatKeyValue = isRawSql(a) ? a.raw : a;
	const flatB: FlatKeyValue = isRawSql(b) ? b.raw : b;
	if (isBigInt(flatA) || isBigInt(flatB)) {
		try {
			return BigInt(flatA) === BigInt(flatB);
		} catch {
			return String(flatA) === String(flatB);
		}
	}
	if (isNumber(flatA) && isNumber(flatB)) return Object.is(flatA, flatB);
	if (isString(flatA) && isString(flatB)) return flatA === flatB;
	if (isBoolean(flatA) && isBoolean(flatB)) return flatA === flatB;
	return String(flatA) === String(flatB);
};

/** Numeric comparison, or `undefined` when either side is not a finite number. */
const numericDifference = (a: SqlValue, b: SqlValue): number | undefined => {
	if (a === null || b === null) return undefined;
	const numA = Number(isRawSql(a) ? a.raw : a);
	const numB = Number(isRawSql(b) ? b.raw : b);
	if (Number.isFinite(numA) && Number.isFinite(numB)) return numA - numB;
	return undefined;
};

const and3 = (a: Tri, b: Tri): Tri =>
	a === false || b === false ? false : a === null || b === null ? null : true;
const or3 = (a: Tri, b: Tri): Tri =>
	a === true || b === true ? true : a === null || b === null ? null : false;
const not3 = (a: Tri): Tri => (a === null ? null : !a);

const expressionValue = (
	expression: ExpressionIR,
	row: Record<string, SqlValue>,
): SqlValue => {
	if (expression.kind === "column") return row[expression.name] ?? null;
	if (expression.kind !== "value") return null;
	return toSqlValue(expression.value);
};

/** A `like`/`matches` pattern lifted to an exact-match regex for `like`. */
const likePattern = (pattern: string): RegExp =>
	new RegExp(
		`^${pattern
			.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
			.replace(/%/g, ".*")
			.replace(/_/g, ".")}$`,
	);

/**
 * Evaluate an IR expression over a concrete row with SQL three-valued logic.
 * `column` reads `row[name]` (absent = NULL). Forms that cannot be evaluated
 * honestly (raw, json equality, collation-sensitive string `=` after a
 * case-folding comparison) yield `null` — UNKNOWN — which never violates a
 * CHECK and never makes a partial-unique row participate.
 */
export const evaluateExpression = (
	expression: ExpressionIR,
	row: Record<string, SqlValue>,
): Tri => {
	switch (expression.kind) {
		case "value": {
			const { value } = expression;
			return value === null ? null : Boolean(value);
		}
		case "column":
			return (row[expression.name] ?? null) === null
				? null
				: Boolean(row[expression.name]);
		case "is_null":
			return evaluateExpression(expression.expression, row) === null;
		case "is_not_null":
			return evaluateExpression(expression.expression, row) !== null;
		case "not":
			return not3(evaluateExpression(expression.expression, row));
		case "logical": {
			let accumulator: Tri = expression.operator === "and";
			for (const term of expression.expressions) {
				const value = evaluateExpression(term, row);
				accumulator =
					expression.operator === "and"
						? and3(accumulator, value)
						: or3(accumulator, value);
			}
			return accumulator;
		}
		case "binary": {
			const left = expressionValue(expression.left, row);
			const right = expressionValue(expression.right, row);
			if (left === null || right === null) return null;
			const difference = numericDifference(left, right);
			const equal = keyValueEqual(left, right);
			const operator = expression.operator;
			switch (operator) {
				case "=":
					return equal;
				case "!=":
					return !equal;
				case ">":
					return difference === undefined ? null : difference > 0;
				case ">=":
					return difference === undefined ? null : difference >= 0;
				case "<":
					return difference === undefined ? null : difference < 0;
				case "<=":
					return difference === undefined ? null : difference <= 0;
				default: {
					const unreachable: never = operator;
					throw new Error(`unhandled binary operator ${String(unreachable)}`);
				}
			}
		}
		case "in":
		case "not_in": {
			const value = expressionValue(expression.expression, row);
			if (value === null) return null;
			const member = expression.values.some((candidate) =>
				keyValueEqual(toSqlValue(candidate), value),
			);
			return expression.kind === "in" ? member : !member;
		}
		case "like":
		case "matches": {
			const value = expressionValue(expression.expression, row);
			if (value === null) return null;
			const phrase = String(value);
			const regex =
				expression.kind === "like"
					? likePattern(expression.pattern)
					: new RegExp(expression.pattern);
			return regex.test(phrase);
		}
		default: {
			const unhandled: never = expression;
			throw new Error(`unhandled expression ${JSON.stringify(unhandled)}`);
		}
	}
};

/**
 * The full row an INSERT writes, with IR defaults applied for absent columns.
 * Returns `undefined` when a NOT NULL column has neither a supplied value, a
 * default, nor a runtime/identity marker — because that is exactly the case the
 * real database rejects, and an oracle that auto-filled would be lying.
 */
const materializeInsertRow = (
	table: TableIR,
	values: Record<string, SqlValue>,
): Record<string, SqlValue> | undefined => {
	const row: Record<string, SqlValue> = {};
	for (const column of Object.values(table.columns)) {
		const supplied = values[column.name];
		if (supplied !== undefined) {
			row[column.name] = supplied;
			continue;
		}
		if (column.nullable) {
			row[column.name] = null;
			continue;
		}
		if (column.default?.kind === "literal") {
			row[column.name] = toSqlValue(column.default.value);
			continue;
		}
		if (column.generated || column.autoIncrement) continue; // runtime / identity
		return undefined; // NOT NULL, no value, no default → the DB rejects
	}
	return row;
};

/**
 * Whether `candidate` collides with `existing` on a unique key formed by
 * `members`. Any NULL component excludes both rows (SQL unique semantics).
 */
const collides = (
	candidate: Record<string, SqlValue>,
	existing: Record<string, SqlValue>,
	members: readonly { readonly name: string }[],
): boolean => {
	for (const member of members) {
		const a = candidate[member.name] ?? null;
		const b = existing[member.name] ?? null;
		if (a === null || b === null) return false;
		if (!keyValueEqual(a, b)) return false;
	}
	return true;
};

/**
 * Purely in-memory schema state. One instance models one test database; the
 * caller creates a fresh instance per case.
 */
export class SemanticOracle {
	private readonly rows: Map<string, Record<string, SqlValue>[]>;
	private readonly tableByName: Map<string, TableIR>;

	constructor(private readonly schema: SchemaIR) {
		this.tableByName = new Map(schema.tables.map((t) => [t.name, t]));
		this.rows = new Map();
		for (const table of schema.tables) this.rows.set(table.name, []);
	}

	/** Read-only row state for a table (for the model's own verification). */
	readonly inspect = (table: string): readonly Record<string, SqlValue>[] =>
		this.rows.get(table) ?? [];

	private checkUniques(
		table: TableIR,
		candidate: Record<string, SqlValue>,
	): string | undefined {
		const rows = this.rows.get(table.name) ?? [];
		for (const unique of table.uniques) {
			const members = unique.columns;
			const participates = (row: Record<string, SqlValue>): boolean =>
				unique.where === undefined
					? true
					: evaluateExpression(unique.where, row) === true;
			if (!participates(candidate)) continue;
			for (const row of rows) {
				if (participates(row) && collides(candidate, row, members)) {
					return `unique "${unique.name}" (${members.map((m) => m.name).join(", ")})`;
				}
			}
		}
		for (const column of Object.values(table.columns)) {
			if (!column.unique) continue;
			for (const row of rows) {
				if (collides(candidate, row, [column])) return `unique ${column.name}`;
			}
		}
		return undefined;
	}

	private checkForeignKeys(
		table: TableIR,
		candidate: Record<string, SqlValue>,
	): string | undefined {
		for (const foreignKey of table.foreignKeys) {
			const localNames = foreignKey.columns.map((c) => c.name);
			if (localNames.some((name) => (candidate[name] ?? null) === null))
				continue;
			const parent = this.tableByName.get(foreignKey.references.table);
			if (!parent) return `foreign key "${foreignKey.name}": unknown table`;
			const archived = (this.rows.get(parent.name) ?? []).some((parentRow) => {
				for (let i = 0; i < localNames.length; i += 1) {
					const localName = localNames[i];
					const referenced = foreignKey.references.columns[i];
					if (localName === undefined || referenced === undefined) return false;
					if (
						!keyValueEqual(
							candidate[localName] ?? null,
							parentRow[referenced] ?? null,
						)
					) {
						return false;
					}
				}
				return true;
			});
			if (!archived)
				return `foreign key "${foreignKey.name}": no matching row in "${parent.name}"`;
		}
		return undefined;
	}

	private checkConstraints(
		table: TableIR,
		candidate: Record<string, SqlValue>,
	): string | undefined {
		for (const check of table.checks) {
			if (evaluateExpression(check.expression, candidate) === false) {
				return `check "${check.name}"`;
			}
		}
		return undefined;
	}

	/**
	 * Apply one abstract statement. Rejection leaves in-memory state untouched.
	 */
	apply(statement: Statement): OracleDecision {
		const table = this.tableByName.get(statement.table);
		if (!table) return { verdict: "reject", reason: "unknown table" };

		switch (statement.kind) {
			case "insert": {
				const row = materializeInsertRow(table, statement.values);
				if (row === undefined)
					return { verdict: "reject", reason: "NOT NULL violated" };
				const reason =
					this.checkUniques(table, row) ??
					this.checkForeignKeys(table, row) ??
					this.checkConstraints(table, row);
				if (reason) return { verdict: "reject", reason };
				this.rows.get(table.name)?.push(row);
				return { verdict: "accept" };
			}

			case "insert_many": {
				for (const values of statement.rows) {
					const row = materializeInsertRow(table, values);
					if (row === undefined)
						return { verdict: "reject", reason: "NOT NULL violated" };
					const reason =
						this.checkUniques(table, row) ??
						this.checkForeignKeys(table, row) ??
						this.checkConstraints(table, row);
					if (reason) return { verdict: "reject", reason };
					this.rows.get(table.name)?.push(row);
				}
				return { verdict: "accept" };
			}

			case "update": {
				const rows = this.rows.get(table.name) ?? [];
				const target = rows.find((row) =>
					keyValueEqual(
						row[statement.whereColumn] ?? null,
						statement.whereValue,
					),
				);
				if (!target) return { verdict: "accept" }; // updates nothing — legal
				const merged = { ...target, ...statement.set };
				// The target row is excluded from collision checks: a no-op update must
				// not collide with itself. Every OTHER row is compared normally.
				const reason =
					this.checkUniquesExcluding(table, merged, [target]) ??
					this.checkForeignKeys(table, merged) ??
					this.checkConstraints(table, merged);
				if (reason) return { verdict: "reject", reason };
				Object.assign(target, statement.set);
				return { verdict: "accept" };
			}

			case "delete": {
				const rows = this.rows.get(table.name) ?? [];
				const target = rows.find((row) =>
					keyValueEqual(
						row[statement.whereColumn] ?? null,
						statement.whereValue,
					),
				);
				if (!target) return { verdict: "accept" };
				const reason = this.rejectRowChildren(table, target);
				if (reason) return { verdict: "reject", reason };
				this.rows.set(
					table.name,
					rows.filter((row) => row !== target),
				);
				return { verdict: "accept" };
			}

			case "delete_all":
			case "truncate": {
				this.rows.set(table.name, []);
				return { verdict: "accept" };
			}

			default: {
				const unhandled: never = statement;
				throw new Error(`unhandled statement ${JSON.stringify(unhandled)}`);
			}
		}
	}

	private checkUniquesExcluding(
		table: TableIR,
		candidate: Record<string, SqlValue>,
		excluded: readonly Record<string, SqlValue>[],
	): string | undefined {
		const isExcluded = (row: Record<string, SqlValue>): boolean =>
			excluded.includes(row);
		for (const unique of table.uniques) {
			const members = unique.columns;
			const participates = (row: Record<string, SqlValue>): boolean =>
				unique.where === undefined
					? true
					: evaluateExpression(unique.where, row) === true;
			if (!participates(candidate)) continue;
			const rows = this.rows.get(table.name) ?? [];
			for (const row of rows) {
				if (isExcluded(row)) continue;
				if (participates(row) && collides(candidate, row, members)) {
					return `unique "${unique.name}" (${members.map((m) => m.name).join(", ")})`;
				}
			}
		}
		for (const column of Object.values(table.columns)) {
			if (!column.unique) continue;
			const rows = this.rows.get(table.name) ?? [];
			for (const row of rows) {
				if (isExcluded(row)) continue;
				if (collides(candidate, row, [column])) return `unique ${column.name}`;
			}
		}
		return undefined;
	}

	private rejectRowChildren(
		table: TableIR,
		candidate: Record<string, SqlValue>,
	): string | undefined {
		for (const other of this.schema.tables) {
			if (other === table) continue;
			for (const foreignKey of other.foreignKeys) {
				if (foreignKey.references.table !== table.name) continue;
				if (foreignKey.onDelete !== "restrict") continue;
				const localNames = foreignKey.columns.map((c) => c.name);
				if (localNames.some((name) => (candidate[name] ?? null) === null))
					continue;
				const hasChild = (this.rows.get(other.name) ?? []).some((childRow) =>
					localNames.every((name, i) => {
						const referenced = foreignKey.references.columns[i];
						return (
							referenced !== undefined &&
							keyValueEqual(
								childRow[name] ?? null,
								candidate[referenced] ?? null,
							)
						);
					}),
				);
				if (hasChild)
					return `foreign key "${foreignKey.name}" on "${other.name}" (restrict)`;
			}
		}
		return undefined;
	}
}
