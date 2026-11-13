import { posix } from "node:path";

import { addImports, billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

const APP =
	/^([ \t]*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*new Hono(?:<[^>\n]*>)?\(\s*\);?[ \t]*$/m;

export const hono: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(
		ctx,
		posix.join(root, `billing.${ext}`),
		"socket",
	);
	const entry = posix.join(root, `index.${ext}`);
	const imports = [
		`import { billing } from "${importPath(entry, billing.path, { extension: !ctx.ts })}";`,
	];
	const mount = (app: string) =>
		`${app}.all("${ctx.basePath}/*", (c) => billing.handler(c.req.raw, c.env));`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `import { Hono } from "hono";
${imports[0]}

const app = new Hono();

${mount("app")}

export default app;
`,
				role: "mount",
				dependencies: [],
				patch: (before) => {
					const created = APP.exec(before);
					if (created === null) return null;
					const end = created.index + created[0].length;
					const mounted = `${before.slice(0, end)}\n${created[1] ?? ""}${mount(created[2] ?? "app")}${before.slice(end)}`;
					return addImports(mounted, imports);
				},
				manual: `${imports.join("\n")}\n\n${mount("app")}`,
			},
		],
	};
};
