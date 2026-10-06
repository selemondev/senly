import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const sveltekit: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/server/billing.${ext}`);
	const route = posix.join(
		"src/routes",
		routeDir(ctx.basePath),
		`[...path]/+server.${ext}`,
	);
	const from = billing.path.startsWith("src/lib/")
		? `$lib/${billing.path.slice("src/lib/".length).replace(/\.[jt]s$/, "")}`
		: importPath(route, billing.path);
	const content = ctx.ts
		? `import { billing } from "${from}";
import type { RequestHandler } from "./$types";

export const fallback: RequestHandler = ({ request }) =>
  billing.handler(request);
`
		: `import { billing } from "${from}";

export const fallback = ({ request }) => billing.handler(request);
`;
	return { files: [billing, mountFile(route, content)] };
};
