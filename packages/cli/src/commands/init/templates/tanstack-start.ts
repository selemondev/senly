import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const tanstackStart: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`);
	const dir = routeDir(ctx.basePath);
	const route = posix.join("src/routes", dir, `$.${ext}`);
	// The legacy @tanstack/start was React-only.
	const router =
		"@tanstack/solid-start" in ctx.dependencies
			? "@tanstack/solid-router"
			: "@tanstack/react-router";
	const content = `import { createFileRoute } from "${router}";
import { billing } from "${importPath(route, billing.path)}";

const handler = (${ctx.ts ? "{ request }: { request: Request }" : "{ request }"}) => billing.handler(request);
const handlers = {
  GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler,
};

export const Route = createFileRoute("${posix.join("/", dir, "$")}")({ server: { handlers } });
`;
	return { files: [billing, mountFile(route, content)] };
};
