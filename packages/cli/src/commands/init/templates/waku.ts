import { posix } from "node:path";

import {
	HOSTED_PAGES,
	jsxExt,
	pageFile,
	reactPageBody,
	reactPageImports,
} from "./pages";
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
	const pages = HOSTED_PAGES.flatMap((hosted) => {
		const view = `${hosted.name}View`;
		return [
			pageFile(
				`src/components/${hosted.segment}-view.${jsxExt(ctx)}`,
				`"use client";

${reactPageImports(ctx, hosted).join("\n")}

export function ${view}(${ctx.ts ? "{ token }: { token: string }" : "{ token }"}) {
${reactPageBody(ctx, hosted)}}
`,
				"@senly/react",
				hosted,
			),
			pageFile(
				`src/pages/${hosted.segment}/[token].${jsxExt(ctx)}`,
				`${ctx.ts ? 'import type { PageProps } from "waku/router";\n' : ""}import { ${view} } from "../../components/${hosted.segment}-view";

export default async function ${hosted.name}Page(${ctx.ts ? `{ token }: PageProps<"/${hosted.segment}/[token]">` : "{ token }"}) {
  return (
    <>
      <meta name="referrer" content="no-referrer" />
      <${view} token={token} />
    </>
  );
}

export const getConfig = async () => ({ render: "dynamic" })${ctx.ts ? " as const" : ""};
`,
				"@senly/react",
				hosted,
			),
		];
	});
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
			...pages,
		],
	};
};
