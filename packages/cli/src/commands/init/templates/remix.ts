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

export const remix: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(
		ctx,
		`app/lib/billing.server.${ext}`,
		"x-forwarded-for",
	);
	const route = `app/routes/${routeDir(ctx.basePath).replaceAll("/", ".")}.$.${ext}`;
	const from = importPath(route, billing.path);
	const content = ctx.ts
		? `import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { billing } from "${from}";

export const loader = ({ request }: LoaderFunctionArgs) =>
  billing.handler(request);
export const action = ({ request }: ActionFunctionArgs) =>
  billing.handler(request);
`
		: `import { billing } from "${from}";

export const loader = ({ request }) => billing.handler(request);
export const action = ({ request }) => billing.handler(request);
`;
	const pages = HOSTED_PAGES.map((hosted) =>
		pageFile(
			`app/routes/${hosted.segment}.$token.${jsxExt(ctx)}`,
			`${ctx.ts ? 'import type { MetaFunction } from "@remix-run/node";\n' : ""}import { useParams } from "@remix-run/react";
${reactPageImports(ctx, hosted).join("\n")}

export const meta${ctx.ts ? ": MetaFunction" : ""} = () => [
  { name: "referrer", content: "no-referrer" },
];

export default function ${hosted.name}Route() {
  const token = useParams().token ?? "";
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
