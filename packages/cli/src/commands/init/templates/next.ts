import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const next: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(
		ctx,
		posix.join(root, `lib/billing.${ext}`),
		"x-forwarded-for",
	);
	const route = posix.join(
		root,
		"app",
		routeDir(ctx.basePath),
		`[...all]/route.${ext}`,
	);
	return {
		files: [
			billing,
			mountFile(
				route,
				`import { billing } from "${importPath(route, billing.path)}";

export const GET = billing.handler;
export const POST = billing.handler;
export const PUT = billing.handler;
export const PATCH = billing.handler;
export const DELETE = billing.handler;
`,
			),
		],
	};
};
