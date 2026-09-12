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

export default defineConfig(({ command }) => ({
	plugins: [react()],
	// Relative asset URLs let one build serve from both deployments: the
	// hosted origin's root and the connector's loopback fallback.
	base: "./",
	resolve: {
		// The domain contract derives its write schemas from
		// `@senly/core/schemas`. Under `dev-source` that resolves to
		// @senly/core's TypeScript source, whose modules address their own
		// package as `@/core/*`; the production build takes the published
		// entrypoint and never sees these specifiers.
		alias: {
			"@/core": fileURLToPath(new URL("../../senly/src", import.meta.url)),
		},
		// `dev-source` resolves `@senly/ui/*` to TypeScript source so component
		// and CSS edits need no rebuild — but ONLY for the dev server. In a
		// production build the same condition pulls in the package's source
		// barrels, whose bare `import "./components/<name>.css"` statements are
		// tree-shaken away, and the bundle ships without a single component
		// style. Builds resolve the published entrypoints instead, which keep
		// their CSS.
		conditions:
			command === "serve"
				? ["dev-source", "module", "browser", "development", "default"]
				: ["module", "browser", "default"],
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
}));
