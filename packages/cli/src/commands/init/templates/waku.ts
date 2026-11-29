import { posix } from "node:path";

import {
	jsxExt,
	pageFile,
	reactCheckoutBody,
	reactCheckoutImports,
} from "./checkout";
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
	const view = pageFile(
		`src/components/checkout-view.${jsxExt(ctx)}`,
		`"use client";

${reactCheckoutImports(ctx).join("\n")}

export function CheckoutView(${ctx.ts ? "{ token }: { token: string }" : "{ token }"}) {
${reactCheckoutBody(ctx)}}
`,
		"@senly/react",
	);
	const page = pageFile(
		`src/pages/checkout/[token].${jsxExt(ctx)}`,
		`${ctx.ts ? 'import type { PageProps } from "waku/router";\n' : ""}import { CheckoutView } from "../../components/checkout-view";

export default async function CheckoutPage(${ctx.ts ? '{ token }: PageProps<"/checkout/[token]">' : "{ token }"}) {
  return (
    <>
      <meta name="referrer" content="no-referrer" />
      <CheckoutView token={token} />
    </>
  );
}

export const getConfig = async () => ({ render: "dynamic" })${ctx.ts ? " as const" : ""};
`,
		"@senly/react",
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
			view,
			page,
		],
	};
};
