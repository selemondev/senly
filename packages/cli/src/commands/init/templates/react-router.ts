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

/** Adds `route` to the @react-router/dev/routes import. */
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
	const billing = billingFile(ctx, `app/lib/billing.server.${ext}`);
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

	// Framework mode only serves routes listed in app/routes.ts, unless it hands the folder to flatRoutes().
	const entry = `route("${routeDir(ctx.basePath)}/*", "routes/${name}.${ext}")`;
	const config = `app/routes.${ext}`;
	const routes = {
		path: config,
		content: `import { ${ctx.ts ? "type RouteConfig, " : ""}route } from "@react-router/dev/routes";

export default [${entry}]${ctx.ts ? " satisfies RouteConfig" : ""};
`,
		role: "mount" as const,
		dependencies: [],
		done: (before: string) =>
			before.includes("flatRoutes(") || before.includes(`routes/${name}.`),
		patch: (before: string) => {
			const listed = prependToArray(before, /export default \[/, entry);
			return listed === null ? null : importRoute(listed);
		},
		manual: `Add ${entry} to the route list in ${config}.`,
	};
	return { files: [billing, mountFile(route, content), routes] };
};
