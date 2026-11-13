import { posix } from "node:path";

import { billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

export const bun: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(
		ctx,
		posix.join(root, `billing.${ext}`),
		"socket",
	);
	const entry = posix.join(root, `index.${ext}`);
	const importBilling = `import { billing } from "${importPath(entry, billing.path)}";`;
	const route = `"${ctx.basePath}/*": billing.handler,`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `${importBilling}

Bun.serve({
  routes: {
    ${route}
  },
});
`,
				role: "mount",
				dependencies: [],
				manual: `${importBilling}\n\n// In Bun.serve({ routes: { ... } }):\n${route}`,
			},
		],
	};
};
