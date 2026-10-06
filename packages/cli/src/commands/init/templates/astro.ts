import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const astro: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`);
	const route = posix.join(
		"src/pages",
		routeDir(ctx.basePath),
		`[...all].${ext}`,
	);
	const from = importPath(route, billing.path);
	const content = ctx.ts
		? `import type { APIRoute } from "astro";
import { billing } from "${from}";

export const prerender = false;

export const ALL: APIRoute = ({ request }) => billing.handler(request);
`
		: `import { billing } from "${from}";

export const prerender = false;

export const ALL = ({ request }) => billing.handler(request);
`;
	return { files: [billing, mountFile(route, content)] };
};
