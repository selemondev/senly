import {
	jsxExt,
	pageFile,
	reactCheckoutBody,
	reactCheckoutImports,
	viteSsrFile,
} from "./checkout";
import {
	addImports,
	billingFile,
	importPath,
	mountFile,
	prependToArray,
	routeDir,
} from "./shared";
import type { FrameworkTemplate } from "./types";

const ROUTES_IMPORT =
	/import\s*\{([^}]*)\}\s*from\s*(["'])@react-router\/dev\/routes\2;?/;

const importRoute = (source: string): string | null => {
	const named = ROUTES_IMPORT.exec(source);
	if (named === null) {
		return addImports(source, [
			'import { route } from "@react-router/dev/routes";',
		]);
	}
	const names = (named[1] ?? "")
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	if (names.includes("route")) return source;
	const quote = named[2] ?? '"';
	return source.replace(
		ROUTES_IMPORT,
		`import { ${[...names, "route"].join(", ")} } from ${quote}@react-router/dev/routes${quote};`,
	);
};

export const reactRouter: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(
		ctx,
		`app/lib/billing.server.${ext}`,
		"x-forwarded-for",
	);
	const name = `${routeDir(ctx.basePath).replaceAll("/", ".")}.$`;
	const route = `app/routes/${name}.${ext}`;
	const from = importPath(route, billing.path);
	const content = ctx.ts
		? `import { billing } from "${from}";
import type { Route } from "./+types/${name}";

export const loader = ({ request }: Route.LoaderArgs) =>
  billing.handler(request);
export const action = ({ request }: Route.ActionArgs) =>
  billing.handler(request);
`
		: `import { billing } from "${from}";

export const loader = ({ request }) => billing.handler(request);
export const action = ({ request }) => billing.handler(request);
`;

	const page = `checkout.$token.${jsxExt(ctx)}`;
	const entries = [
		`route("${routeDir(ctx.basePath)}/*", "routes/${name}.${ext}")`,
		`route("checkout/:token", "routes/${page}")`,
	];
	const config = `app/routes.${ext}`;
	const listed = (before: string, entry: string) =>
		before.includes(entry.slice(entry.indexOf('"routes/')));
	const routes = {
		path: config,
		content: `import { ${ctx.ts ? "type RouteConfig, " : ""}route } from "@react-router/dev/routes";

export default [${entries.join(", ")}]${ctx.ts ? " satisfies RouteConfig" : ""};
`,
		role: "mount" as const,
		dependencies: [],
		done: (before: string) =>
			before.includes("flatRoutes(") ||
			entries.every((entry) => listed(before, entry)),
		patch: (before: string) => {
			let next: string | null = before;
			for (const entry of [...entries].reverse()) {
				if (next === null || listed(next, entry)) continue;
				next = prependToArray(next, /export default \[/, entry);
			}
			return next === null ? null : importRoute(next);
		},
		manual: `Add ${entries.join(" and ")} to the route list in ${config}.`,
	};
	const checkout = pageFile(
		`app/routes/${page}`,
		`${reactCheckoutImports(ctx).join("\n")}
${ctx.ts ? 'import type { Route } from "./+types/checkout.$token";\n' : ""}
export const meta${ctx.ts ? ": Route.MetaFunction" : ""} = () => [
  { name: "referrer", content: "no-referrer" },
];

export default function CheckoutRoute(${ctx.ts ? "{ params }: Route.ComponentProps" : "{ params }"}) {
  const { token } = params;
${reactCheckoutBody(ctx)}}
`,
		"@senly/react",
	);
	return {
		files: [
			billing,
			mountFile(route, content),
			routes,
			checkout,
			viteSsrFile(ctx),
		],
	};
};
