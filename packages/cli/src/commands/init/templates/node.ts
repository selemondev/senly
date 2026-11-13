import { posix } from "node:path";

import { billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

export const node: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(
		ctx,
		posix.join(root, `billing.${ext}`),
		"socket",
	);
	const entry = posix.join(root, `index.${ext}`);
	const importBilling = `import { billing } from "${importPath(entry, billing.path, { extension: !ctx.ts })}";`;
	const route = `if (pathname.startsWith("${ctx.basePath}/")) return billing.handler(request, env);`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
${importBilling}

function app(request${ctx.ts ? ": Request" : ""}, env${ctx.ts ? ": unknown" : ""}) {
  const { pathname } = new URL(request.url);
  ${route}
  return new Response("Not found", { status: 404 });
}

createServer(getRequestListener(app)).listen(3000);
`,
				role: "mount",
				dependencies: ["@hono/node-server"],
				manual: `${importBilling}\n\n// In the request handler, before the app's own routes:\n${route}`,
			},
		],
	};
};
