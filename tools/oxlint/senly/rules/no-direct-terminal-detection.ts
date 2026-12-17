import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

const isProcessEnv = (node: ESTree.Node): boolean =>
	node.type === "MemberExpression" &&
	!node.computed &&
	node.object.type === "Identifier" &&
	node.object.name === "process" &&
	node.property.type === "Identifier" &&
	node.property.name === "env";

const propertyName = (
	node: ESTree.MemberExpression,
): "isTTY" | "CI" | undefined => {
	const name = !node.computed
		? node.property.type === "Identifier"
			? node.property.name
			: undefined
		: node.property.type === "Literal"
			? node.property.value
			: undefined;
	return name === "isTTY" || name === "CI" ? name : undefined;
};

export const noDirectTerminalDetectionRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow `isTTY` and `process.env.CI` so one module decides whether the CLI may prompt.",
		},
		messages: {
			isTTY:
				"Read the terminal state from the command context's `mode` (src/core/mode.ts), never from `isTTY`.",
			ci: "Read CI from the command context's `mode` (src/core/mode.ts), never from `process.env.CI`.",
		},
	},
	createOnce(context) {
		return {
			MemberExpression(node) {
				const name = propertyName(node);
				if (name === "isTTY") {
					context.report({ node, messageId: "isTTY" });
				} else if (name === "CI" && isProcessEnv(node.object)) {
					context.report({ node, messageId: "ci" });
				}
			},
		};
	},
});
