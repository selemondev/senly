import { posix } from "node:path";

import {
	HOSTED_PAGES,
	jsxExt,
	pageFile,
	reactPageBody,
	reactPageImports,
	viteSsrFile,
} from "./pages";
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
	const pages = HOSTED_PAGES.map((hosted) =>
		pageFile(
			`src/routes/${hosted.segment}.$token.${jsxExt(ctx)}`,
			`import { createFileRoute } from "@tanstack/react-router";
${reactPageImports(ctx, hosted).join("\n")}

export const Route = createFileRoute("/${hosted.segment}/$token")({
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  component: ${hosted.name}Route,
});

function ${hosted.name}Route() {
  const { token } = Route.useParams();
${reactPageBody(ctx, hosted)}}
`,
			"@senly/react",
			hosted,
		),
	);
	return {
		files: [billing, mountFile(route, content), ...pages, viteSsrFile(ctx)],
	};
};
