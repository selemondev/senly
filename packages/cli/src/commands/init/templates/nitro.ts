import { posix } from "node:path";

import { billingFile, importPath, mountFile, serverRouteDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const nitro: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `server/utils/billing.${ext}`);
	const route = posix.join(serverRouteDir(ctx.basePath), `[...].${ext}`);
	return {
		files: [
			billing,
			mountFile(
				route,
				`import { defineHandler } from "nitro";
import { billing } from "${importPath(route, billing.path)}";

export default defineHandler((event) => billing.handler(event.req));
`,
			),
		],
	};
};
