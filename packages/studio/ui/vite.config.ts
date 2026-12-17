import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import type { Plugin } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

const connectorPort = Number.parseInt(
	process.env.STUDIO_CONNECTOR_PORT ?? "4983",
	10,
);
const connectorOrigin = `http://127.0.0.1:${connectorPort}`;

const preloadInterLatin = (): Plugin => ({
	name: "studio-preload-inter-latin",
	apply: "build",
	transformIndexHtml: (_html, context) => {
		const font = Object.keys(context.bundle ?? {}).find((file) =>
			/inter-latin-wght-normal-[\w-]+\.woff2$/.test(file),
		);
		if (font === undefined) {
			throw new Error("The Inter Latin font is missing from the Studio build");
		}
		return [
			{
				tag: "link",
				attrs: {
					rel: "preload",
					href: `./${font}`,
					as: "font",
					type: "font/woff2",
					crossorigin: "",
				},
				injectTo: "head",
			},
		];
	},
});

export default defineConfig(({ command }) => ({
	plugins: [react(), preloadInterLatin()],
	base: "./",
	resolve: {
		alias: {
			"@/core": fileURLToPath(new URL("../../senly/src", import.meta.url)),
		},
		conditions:
			command === "serve"
				? ["dev-source", "module", "browser", "development", "default"]
				: ["module", "browser", "default"],
	},
	server: {
		port: 4400,
		fs: { allow: [workspaceRoot] },
		proxy: {
			"/connector": {
				target: connectorOrigin,
				rewrite: (path) => path.replace(/^\/connector/, ""),
				headers: { origin: connectorOrigin },
				configure: (proxy) => {
					proxy.on("error", (_error, _request, response) => {
						if (!("writeHead" in response) || response.headersSent) return;
						response.writeHead(599, { "content-type": "application/json" });
						response.end(JSON.stringify({ error: "connector-unreachable" }));
					});
				},
			},
		},
	},
	build: { outDir: "dist", emptyOutDir: true },
}));
