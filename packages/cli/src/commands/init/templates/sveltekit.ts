import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const sveltekit: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/server/billing.${ext}`, "socket");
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

export const fallback: RequestHandler = ({
  request,
  getClientAddress,
}) =>
  billing.handler(request, { remoteAddress: getClientAddress() });
`
		: `import { billing } from "${from}";

export const fallback = ({ request, getClientAddress }) =>
  billing.handler(request, { remoteAddress: getClientAddress() });
`;
	return { files: [billing, mountFile(route, content)] };
};
