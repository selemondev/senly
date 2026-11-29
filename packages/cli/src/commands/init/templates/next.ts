import { posix } from "node:path";

import {
	jsxExt,
	pageFile,
	reactCheckoutBody,
	reactCheckoutImports,
} from "./checkout";
import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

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
	const pageDir = posix.join(root, "app/checkout/[token]");
	const view = pageFile(
		posix.join(pageDir, `checkout-view.${jsxExt(ctx)}`),
		`"use client";

${reactCheckoutImports(ctx).join("\n")}

export function CheckoutView(${ctx.ts ? "{ token }: { token: string }" : "{ token }"}) {
${reactCheckoutBody(ctx)}}
`,
		"@senly/react",
	);
	const page = pageFile(
		posix.join(pageDir, `page.${jsxExt(ctx)}`),
		ctx.ts
			? `import type { Metadata } from "next";
import { Suspense } from "react";
import { CheckoutView } from "./checkout-view";

export const metadata: Metadata = { referrer: "no-referrer" };

type Params = Promise<{ token: string }>;

async function CheckoutToken({ params }: { params: Params }) {
  const { token } = await params;
  return <CheckoutView token={token} />;
}

export default function CheckoutPage({ params }: { params: Params }) {
  return (
    <Suspense>
      <CheckoutToken params={params} />
    </Suspense>
  );
}
`
			: `import { Suspense } from "react";
import { CheckoutView } from "./checkout-view";

export const metadata = { referrer: "no-referrer" };

async function CheckoutToken({ params }) {
  const { token } = await params;
  return <CheckoutView token={token} />;
}

export default function CheckoutPage({ params }) {
  return (
    <Suspense>
      <CheckoutToken params={params} />
    </Suspense>
  );
}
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
