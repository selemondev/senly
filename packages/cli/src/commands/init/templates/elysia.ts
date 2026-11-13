import { posix } from "node:path";

import { addImports, billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

export const elysia: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(
		ctx,
		posix.join(root, `billing.${ext}`),
		"socket",
	);
	const entry = posix.join(root, `index.${ext}`);
	const imports = [
		`import { billing } from "${importPath(entry, billing.path, { extension: !ctx.ts })}";`,
	];
	const mount = `.all("${ctx.basePath}/*", ({ request, server }) => billing.handler(request, server))`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `import { Elysia } from "elysia";
${imports[0]}

new Elysia()
  ${mount}
  .listen(3000);
`,
				role: "mount",
				dependencies: [],
				patch: (before) => {
					if (!before.includes("new Elysia()")) return null;
					const mounted = before.replace(
						"new Elysia()",
						`new Elysia()\n  ${mount}`,
					);
					return addImports(mounted, imports);
				},
				manual: `${imports.join("\n")}\n\nnew Elysia()\n  ${mount}`,
			},
		],
	};
};
