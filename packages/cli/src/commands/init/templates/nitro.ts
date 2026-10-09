import { posix } from "node:path";

import { billingFile, importPath, mountFile, serverRouteDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const nitro: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `server/utils/billing.${ext}`);
	const route = posix.join(serverRouteDir(ctx.basePath), `[...].${ext}`);
	const from = importPath(route, billing.path);
	// nitropack is Nitro 2 on h3 v1, whose event wraps Node's request; its h3 helpers are auto-imported, like in Nuxt.
	const content =
		"nitropack" in ctx.dependencies && !("nitro" in ctx.dependencies)
			? `import { billing } from "${from}";

export default defineEventHandler((event) =>
  billing.handler(toWebRequest(event)),
);
`
			: `import { defineHandler } from "nitro";
import { billing } from "${from}";

export default defineHandler((event) => billing.handler(event.req));
`;
	return { files: [billing, mountFile(route, content)] };
};
