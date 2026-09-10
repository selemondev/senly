import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

// The connector picks a port from 4983-4993 at boot; point the dev proxy at
// the one it printed with STUDIO_CONNECTOR_PORT when it is not the first.
const connectorPort = Number.parseInt(
	process.env.STUDIO_CONNECTOR_PORT ?? "4983",
	10,
);
const connectorOrigin = `http://127.0.0.1:${connectorPort}`;

export default defineConfig({
	plugins: [react()],
	// Relative asset URLs let one build serve from both deployments: the
	// hosted origin's root and the connector's loopback fallback.
	base: "./",
	resolve: {
		// Resolve `@senly/ui/*` to TypeScript source through the package's
		// `dev-source` condition, so component and CSS edits need no build.
		conditions: ["dev-source", "module", "browser", "development", "default"],
	},
	server: {
		port: 4400,
		fs: { allow: [workspaceRoot] },
		proxy: {
			// Dev traffic rides a same-origin proxy, so the browser never makes
			// a public->loopback request: no CORS preflight, no Chrome Local
			// Network Access prompt, and the connector's origin allowlist needs
			// no dev-only exception. Production talks to the connector directly.
			"/connector": {
				target: connectorOrigin,
				rewrite: (path) => path.replace(/^\/connector/, ""),
				headers: { origin: connectorOrigin },
				configure: (proxy) => {
					// A refused upstream connection would otherwise surface as a
					// generic 500, indistinguishable from a connector error. 599
					// lets the UI render the same "no connector" state it shows in
					// production, where the direct fetch simply fails.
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
});
