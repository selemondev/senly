import { posix } from "node:path";

import { billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

export const deno: FrameworkTemplate = (ctx) => {
	const root = ctx.srcDir ? "src" : "";
	// Deno runs TypeScript as is; `deno init` names the entry main.ts.
	const billing = billingFile(
		{ ...ctx, ts: true },
		posix.join(root, "billing.ts"),
	);
	const entry = ctx.srcDir ? "src/index.ts" : "main.ts";
	const importBilling = `import { billing } from "${importPath(entry, billing.path, { extension: true })}";`;
	const route = `if (pathname.startsWith("${ctx.basePath}/")) return billing.handler(request);`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `${importBilling}

Deno.serve((request) => {
  const { pathname } = new URL(request.url);
  ${route}
  return new Response("Not found", { status: 404 });
});
`,
				role: "mount",
				dependencies: [],
				manual: `${importBilling}\n\n// In your Deno.serve handler, before your own routes:\n${route}`,
			},
		],
	};
};
