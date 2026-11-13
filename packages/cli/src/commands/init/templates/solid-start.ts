import { posix } from "node:path";

import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const solidStart: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`, "socket");
	const route = posix.join(
		"src/routes",
		routeDir(ctx.basePath),
		`[...all].${ext}`,
	);
	const from = importPath(route, billing.path);
	const content = `${ctx.ts ? 'import type { APIEvent } from "@solidjs/start/server";\n' : ""}import { billing } from "${from}";

const handler = (${ctx.ts ? "{ request, clientAddress }: APIEvent" : "{ request, clientAddress }"}) => billing.handler(request, { remoteAddress: clientAddress });

export { handler as GET, handler as POST, handler as PUT };
export { handler as PATCH, handler as DELETE };
`;
	return { files: [billing, mountFile(route, content)] };
};
