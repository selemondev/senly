import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const waku: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`, "x-forwarded-for");
	const route = posix.join(
		"src/pages/_api",
		routeDir(ctx.basePath),
		`[...all].${ext}`,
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
