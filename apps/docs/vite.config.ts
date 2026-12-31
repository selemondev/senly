import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import press from "fumapress/vite";
import { defineConfig, type Plugin } from "vite";

function staticDocsCache(): Plugin {
	return {
		name: "senly:static-docs-cache",
		apply: "build",
		transform(source, id) {
			if (
				!id.endsWith("/waku/dist/router/define-router-utils/build-handler.js")
			)
				return null;
			// The static site trades Waku's extra server cache for staying below V8's string limit.
			const code = source.replace(
				/createElementCache\(\(cacheId, serialized\)=>\{\s*serializedCachedElements\.set\(cacheId, serialized\);\s*\}\)/,
				"createElementCache()",
			);
			if (code === source)
				throw new Error("Check the static page cache after the Waku upgrade.");
			return {
				code: code.replace("createTaskRunner(500)", "createTaskRunner(32)"),
				map: null,
			};
		},
	};
}

function docsRedirects(): Plugin {
	const file = fileURLToPath(new URL("./public/_redirects", import.meta.url));
	return {
		name: "senly:docs-redirects",
		configureServer(server) {
			const redirects = new Map<string, string>();
			for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
				const [from, to, status] = line.trim().split(/\s+/);
				if (from && to && status === "301") redirects.set(from, to);
			}
			server.middlewares.use((req, res, next) => {
				if (!req.url?.startsWith("/docs/")) return next();
				const url = new URL(req.url, "http://localhost");
				const target = redirects.get(url.pathname);
				if (!target) return next();
				const destination = new URL(target, url);
				destination.search = url.search;
				res.writeHead(301, {
					Location:
						destination.pathname + destination.search + destination.hash,
				});
				res.end();
			});
		},
	};
}

function loadLucideIconMap(): Map<string, string> {
	const map = new Map<string, string>();
	try {
		const req = createRequire(import.meta.url);
		const entryPath = req
			.resolve("lucide-react/package.json")
			.replace(/package\.json$/, "dist/esm/lucide-react.mjs");
		const src = readFileSync(entryPath, "utf8");
		for (const match of src.matchAll(
			/export\s*\{([^}]+)\}\s*from\s*['"]\.\/icons\/([^'"]+)['"]/g,
		)) {
			const specifiers = match[1] ?? "";
			const file = match[2] ?? "";
			for (const part of specifiers.split(",")) {
				const asMatch = /default\s+as\s+([A-Za-z0-9_$]+)/.exec(part);
				if (asMatch?.[1]) {
					map.set(asMatch[1], `lucide-react/dist/esm/icons/${file}`);
				}
			}
		}
	} catch {}
	return map;
}

const LUCIDE_IMPORT_RE =
	/import\s*\{([^}]+)\}\s*from\s*["']lucide-react(?:\/icons)?["']\s*;?/g;

function lucideDirectImports(): Plugin {
	const iconMap = loadLucideIconMap();
	return {
		name: "senly:lucide-direct-imports",
		enforce: "pre",
		transform(code, id) {
			if (!code.includes("lucide-react") || id.includes("lucide-react")) {
				return null;
			}
			let changed = false;
			const next = code.replace(LUCIDE_IMPORT_RE, (full, body: string) => {
				const parts = body
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
				const direct: string[] = [];
				const fallback: string[] = [];
				for (const part of parts) {
					if (part.startsWith("type ")) {
						fallback.push(part);
						continue;
					}
					const m = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(
						part,
					);
					const imported = m?.[1];
					const local = m?.[2] ?? imported;
					const target = imported ? iconMap.get(imported) : undefined;
					if (target && local) {
						direct.push(`import ${local} from "${target}";`);
						changed = true;
					} else {
						fallback.push(part);
					}
				}
				if (direct.length === 0) return full;
				if (fallback.length > 0) {
					direct.push(`import { ${fallback.join(", ")} } from "lucide-react";`);
				}
				return direct.join("\n");
			});
			return changed ? { code: next, map: null } : null;
		},
	};
}

export default defineConfig({
	resolve: {
		alias: {
			"@/": fileURLToPath(new URL("./src/", import.meta.url)),
			"@snippets/": fileURLToPath(new URL("./snippets/", import.meta.url)),
		},
	},
	optimizeDeps: {
		exclude: ["lucide-react"],
		include: [
			"recharts",
			"@base-ui/react",
			"@codemirror/state",
			"@codemirror/view",
		],
	},
	environments: {
		rsc: {
			resolve: { external: ["@electric-sql/pglite", "typescript"] },
		},
	},
	plugins: [
		staticDocsCache(),
		docsRedirects(),
		lucideDirectImports(),
		press(),
		fumadocsMdx(),
		tailwindcss(),
	],
});
