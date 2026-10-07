import { posix } from "node:path";

import { addImports, billingFile, importPath } from "./shared";
import type { FrameworkTemplate } from "./types";

const APP =
	/^([ \t]*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*express\(\s*\);?[ \t]*$/m;

export const express: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const root = ctx.srcDir ? "src" : "";
	const billing = billingFile(ctx, posix.join(root, `billing.${ext}`));
	const entry = posix.join(root, `index.${ext}`);
	const imports = [
		'import { getRequestListener } from "@hono/node-server";',
		`import { billing } from "${importPath(entry, billing.path, { extension: !ctx.ts })}";`,
	];
	// Express 4's router reads `/*splat` as a literal suffix, so it needs the bare wildcard; an unreadable range means a
	// current install. The route sits above express.json() so the body reaches billing unread.
	const major = Number(/\d+/.exec(ctx.dependencies.express ?? "")?.[0] ?? 5);
	const wildcard = major < 5 ? "*" : "*splat";
	const mount = (app: string) =>
		`// Keep the billing route above express.json().\n${app}.all("${ctx.basePath}/${wildcard}", getRequestListener(billing.handler));`;
	return {
		files: [
			billing,
			{
				path: entry,
				content: `${imports[0]}
import express from "express";
${imports[1]}

const app = express();

${mount("app")}
app.use(express.json());

app.listen(3000);
`,
				role: "mount",
				dependencies: ["@hono/node-server"],
				patch: (before) => {
					const created = APP.exec(before);
					if (created === null) return null;
					const indent = created[1] ?? "";
					const end = created.index + created[0].length;
					const mounted = `${before.slice(0, end)}\n${mount(created[2] ?? "app")
						.split("\n")
						.map((line) => indent + line)
						.join("\n")}${before.slice(end)}`;
					return addImports(mounted, imports);
				},
				manual: `${imports.join("\n")}\n\n${mount("app")}`,
			},
		],
	};
};
