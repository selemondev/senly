import { posix } from "node:path";

import {
	jsxExt,
	pageFile,
	reactCheckoutBody,
	reactCheckoutImports,
	viteSsrFile,
} from "./checkout";
import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const tanstackStart: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/billing.${ext}`, "x-forwarded-for");
	const dir = routeDir(ctx.basePath);
	const route = posix.join("src/routes", dir, `$.${ext}`);
	const solid = "@tanstack/solid-start" in ctx.dependencies;
	const router = solid ? "@tanstack/solid-router" : "@tanstack/react-router";
	const content = `import { createFileRoute } from "${router}";
import { billing } from "${importPath(route, billing.path)}";

const handler = (${ctx.ts ? "{ request }: { request: Request }" : "{ request }"}) => billing.handler(request);
const handlers = {
  GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler,
};

export const Route = createFileRoute("${posix.join("/", dir, "$")}")({ server: { handlers } });
`;
	if (solid) return { files: [billing, mountFile(route, content)] };
	const checkout = pageFile(
		`src/routes/checkout.$token.${jsxExt(ctx)}`,
		`import { createFileRoute } from "@tanstack/react-router";
${reactCheckoutImports(ctx).join("\n")}

export const Route = createFileRoute("/checkout/$token")({
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  component: CheckoutRoute,
});

function CheckoutRoute() {
  const { token } = Route.useParams();
${reactCheckoutBody(ctx)}}
`,
		"@senly/react",
	);
	return {
		files: [billing, mountFile(route, content), checkout, viteSsrFile(ctx)],
	};
};
