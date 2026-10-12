import type { ESTree, Scope, SourceCode } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

// oxlint has no `no-restricted-syntax`, so the selectors live in a rule.
const isGlobalDate = (
	sourceCode: SourceCode,
	expression: ESTree.Node,
): boolean => {
	if (expression.type !== "Identifier" || expression.name !== "Date") {
		return false;
	}
	if (sourceCode.isGlobalReference(expression)) return true;
	let scope: Scope | null = sourceCode.getScope(expression);
	while (scope !== null) {
		const variable = scope.set.get("Date");
		if (variable !== undefined) return variable.defs.length === 0;
		scope = scope.upper;
	}
	return true;
};

export const noDirectTimeReadRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow `new Date()` and `Date.now()` so billing time follows the active test clock.",
		},
		messages: {
			directTimeRead:
				"Billing code reads time through now() / nowUnix() from context/clock so test clocks can move it. Audit stamps, logging, metrics and timing use realClock.now().",
		},
	},
	createOnce(context) {
		return {
			NewExpression(node) {
				if (
					node.arguments.length === 0 &&
					isGlobalDate(context.sourceCode, node.callee)
				) {
					context.report({ node, messageId: "directTimeRead" });
				}
			},
			CallExpression(node) {
				const callee = node.callee;
				if (callee.type !== "MemberExpression") return;
				const isNow = callee.computed
					? callee.property.type === "Literal" &&
						callee.property.value === "now"
					: callee.property.type === "Identifier" &&
						callee.property.name === "now";
				if (isNow && isGlobalDate(context.sourceCode, callee.object)) {
					context.report({ node, messageId: "directTimeRead" });
				}
			},
		};
	},
});
