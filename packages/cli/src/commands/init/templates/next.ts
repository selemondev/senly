import { posix } from "node:path";

import {
	HOSTED_PAGES,
	type HostedPage,
	jsxExt,
	pageFile,
	reactPageBody,
	reactPageImports,
} from "./pages";
import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate, TemplateContext, TemplateFile } from "./types";

const hostedPage = (
	ctx: TemplateContext,
	root: string,
	hosted: HostedPage,
): TemplateFile[] => {
	const pageDir = posix.join(root, "app", hosted.segment, "[token]");
	const view = `${hosted.name}View`;
	return [
		pageFile(
			posix.join(pageDir, `${hosted.segment}-view.${jsxExt(ctx)}`),
			`"use client";

${reactPageImports(ctx, hosted).join("\n")}

export function ${view}(${ctx.ts ? "{ token }: { token: string }" : "{ token }"}) {
${reactPageBody(ctx, hosted)}}
`,
			"@senly/react",
			hosted,
		),
		pageFile(
			posix.join(pageDir, `page.${jsxExt(ctx)}`),
			ctx.ts
				? `import type { Metadata } from "next";
import { Suspense } from "react";
import { ${view} } from "./${hosted.segment}-view";

export const metadata: Metadata = { referrer: "no-referrer" };

type Params = Promise<{ token: string }>;

async function ${hosted.name}Token({ params }: { params: Params }) {
  const { token } = await params;
  return <${view} token={token} />;
}

export default function ${hosted.name}Page({ params }: { params: Params }) {
  return (
    <Suspense>
      <${hosted.name}Token params={params} />
    </Suspense>
  );
}
`
				: `import { Suspense } from "react";
import { ${view} } from "./${hosted.segment}-view";

export const metadata = { referrer: "no-referrer" };

async function ${hosted.name}Token({ params }) {
  const { token } = await params;
  return <${view} token={token} />;
}

export default function ${hosted.name}Page({ params }) {
  return (
    <Suspense>
      <${hosted.name}Token params={params} />
    </Suspense>
  );
}
`,
			"@senly/react",
			hosted,
		),
	];
};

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
			...HOSTED_PAGES.flatMap((hosted) => hostedPage(ctx, root, hosted)),
		],
	};
};
