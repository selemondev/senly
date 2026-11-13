import { posix } from "node:path";

import { billingFile, mountFile, serverRouteDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const nuxt: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `server/utils/billing.${ext}`, "socket");
	const route = posix.join(serverRouteDir(ctx.basePath), `[...].${ext}`);
	return {
		files: [
			billing,
			mountFile(
				route,
				`import { billing } from "~~/${billing.path.replace(/\.[jt]s$/, "")}";

export default defineEventHandler((event) =>
  billing.handler(toWebRequest(event), {
    remoteAddress: getRequestIP(event),
  }),
);
`,
			),
		],
	};
};
