import { defineRule, type ESTree } from "@oxlint/plugins";

import provider from "../../../../packages/provider/package.json" with { type: "json" };
import core from "../../../../packages/senly/package.json" with { type: "json" };
import {
	literalSpecifier,
	moduleRequestVisitor,
} from "./provider-import-boundary.ts";

const optionalPeers = [
	...Object.entries(core.peerDependenciesMeta),
	...Object.entries(provider.peerDependenciesMeta),
].flatMap(([name, meta]) => (meta.optional ? [name] : []));
const lazyModules = [
	...optionalPeers,
	"drizzle-orm/mysql2",
	"drizzle-orm/node-postgres",
];

export const optionalPeerImportRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Keep optional drivers out of application bundles." },
		messages: {
			lazy: "Load {{module}} with importPeer so it remains optional.",
		},
	},
	createOnce(context) {
		const check = (node: ESTree.Node, specifier: string) => {
			if (
				lazyModules.some(
					(name) => specifier === name || specifier.startsWith(name + "/"),
				)
			) {
				context.report({
					node,
					messageId: "lazy",
					data: { module: specifier },
				});
			}
		};
		return {
			...moduleRequestVisitor(({ node, specifier, typeOnly }) => {
				if (!typeOnly) check(node, specifier);
			}),
			CallExpression(node) {
				if (node.callee.type !== "Identifier" || node.callee.name !== "require")
					return;
				const arg = node.arguments[0];
				if (!arg || arg.type === "SpreadElement") return;
				const specifier = literalSpecifier(arg);
				if (specifier !== null) check(arg, specifier);
			},
		};
	},
});
