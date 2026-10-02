import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

// The connector picks a port from 4983-4993 at boot; set STUDIO_CONNECTOR_PORT when it didn't get the first.
const connectorPort = Number.parseInt(
	process.env.STUDIO_CONNECTOR_PORT ?? "4983",
	10,
);
const connectorOrigin = `http://127.0.0.1:${connectorPort}`;

export default defineConfig(({ command }) => ({
	plugins: [react()],
	// Relative asset URLs let one build serve from the hosted origin's root and the connector's loopback fallback.
	base: "./",
	resolve: {
		// Under dev-source, @senly/core's TypeScript source imports itself as @/core/*; the published entrypoint never does.
		alias: {
			"@/core": fileURLToPath(new URL("../../senly/src", import.meta.url)),
		},
		// dev-source is for the dev server only: in a build it pulls source barrels whose bare CSS imports get
		// tree-shaken, so the bundle would ship with no component styles.
		conditions:
			command === "serve"
				? ["dev-source", "module", "browser", "development", "default"]
				: ["module", "browser", "default"],
	},
	server: {
		port: 4400,
		fs: { allow: [workspaceRoot] },
		proxy: {
			// A same-origin proxy avoids public->loopback requests: no CORS preflight, no Chrome Local Network Access
			// prompt, and no dev-only exception in the connector's origin allowlist.
			"/connector": {
				target: connectorOrigin,
				rewrite: (path) => path.replace(/^\/connector/, ""),
				headers: { origin: connectorOrigin },
				configure: (proxy) => {
					// A refused connection would surface as a generic 500; 599 lets the UI show the same "no connector" state as production.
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
