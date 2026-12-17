import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const astro: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`, "socket");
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

export const ALL: APIRoute = ({ request, clientAddress }) =>
  billing.handler(request, { remoteAddress: clientAddress });
`
		: `import { billing } from "${from}";

export const prerender = false;

export const ALL = ({ request, clientAddress }) =>
  billing.handler(request, { remoteAddress: clientAddress });
`;
	return { files: [billing, mountFile(route, content)] };
};
