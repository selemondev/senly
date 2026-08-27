import type { ExpressionIR, SchemaIssue, TableIR } from "../ir.js";

export interface TableExpressionRoot {
	expression: ExpressionIR;
	object: string;
	predicate: boolean;
}

/** All expressions owned by one table, in authored statement order. */
export const tableExpressionRoots = (table: TableIR): TableExpressionRoot[] => [
	...table.checks.map((check) => ({
		expression: check.expression,
		object: check.name,
		predicate: true,
	})),
	...table.indexes.flatMap((index) => [
		...(index.expressions ?? []).map((expression) => ({
			expression,
			object: index.name,
			predicate: false,
		})),
		...(index.where
			? [{ expression: index.where, object: index.name, predicate: true }]
			: []),
	]),
	...table.uniques.flatMap((unique) => [
		...(unique.expressions ?? []).map((expression) => ({
			expression,
			object: unique.name,
			predicate: false,
		})),
		...(unique.where
			? [{ expression: unique.where, object: unique.name, predicate: true }]
			: []),
	]),
];

const expressionChildren = (expression: ExpressionIR): ExpressionIR[] => {
	if (expression.kind === "logical") return expression.expressions;
	if (expression.kind === "binary") return [expression.left, expression.right];
	if (
		expression.kind === "not" ||
		expression.kind === "is_null" ||
		expression.kind === "is_not_null" ||
		expression.kind === "in" ||
		expression.kind === "not_in" ||
		expression.kind === "like" ||
		expression.kind === "matches"
	) {
		return [expression.expression];
	}
	return [];
};

/** Reject cyclic or excessively deep expression graphs before recursive validation. */
export const validateExpressionGraphs = (
	tables: TableIR[],
	issues: SchemaIssue[],
): boolean => {
	const maxDepth = 64;
	let valid = true;
	for (const table of tables) {
		for (const root of tableExpressionRoots(table)) {
			const ancestors = new WeakSet<object>();
			const stack: {
				expression: ExpressionIR;
				depth: number;
				exit: boolean;
			}[] = [{ expression: root.expression, depth: 1, exit: false }];
			while (stack.length > 0) {
				const frame = stack.pop();
				if (!frame) break;
				if (frame.exit) {
					ancestors.delete(frame.expression);
					continue;
				}
				if (ancestors.has(frame.expression)) {
					issues.push({
						level: "error",
						code: "invalid_expression_graph",
						message: `Table "${table.name}" declares "${root.object}" with a cyclic expression graph.`,
						table: table.name,
						constraint: root.object,
					});
					valid = false;
					break;
				}
				if (frame.depth > maxDepth) {
					issues.push({
						level: "error",
						code: "invalid_expression_graph",
						message: `Table "${table.name}" declares "${root.object}" with an expression deeper than ${maxDepth} nodes.`,
						table: table.name,
						constraint: root.object,
					});
					valid = false;
					break;
				}
				ancestors.add(frame.expression);
				stack.push({ ...frame, exit: true });
				const children = expressionChildren(frame.expression);
				for (let index = children.length - 1; index >= 0; index -= 1) {
					const expression = children[index];
					if (expression) {
						stack.push({
							expression,
							depth: frame.depth + 1,
							exit: false,
						});
					}
				}
			}
		}
	}
	return valid;
};

/** Reject empty logical predicates before they render as invalid SQL. */
export const validateExpressionArity = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	const walk = (
		expression: ExpressionIR,
		report: (operator: string) => void,
	): void => {
		if (expression.kind === "logical") {
			if (expression.expressions.length === 0) report(expression.operator);
		}
		for (const child of expressionChildren(expression)) walk(child, report);
	};

	for (const table of tables) {
		for (const root of tableExpressionRoots(table)) {
			if (!root.predicate) continue;
			walk(root.expression, (operator) => {
				issues.push({
					level: "error",
					code: "empty_expression",
					message:
						`"${table.name}.${root.object}" contains an empty ${operator}() with no operands. ` +
						`It renders as nothing, so the emitted DDL is "check ()" — a syntax error that ` +
						`fails the whole CREATE TABLE on both targets. This usually means a helper was ` +
						`called with an empty list: exclusiveFields() with neither require nor forbid, or ` +
						`atLeastOne([]). Give it at least one column, or drop the constraint.`,
					table: table.name,
					constraint: root.object,
				});
			});
		}
	}
};
