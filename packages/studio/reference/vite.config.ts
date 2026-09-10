import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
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
	plugins: [react(), tailwindcss()],
	// The connector serves this build from `/reference/`, so asset URLs must be
	// absolute under that prefix: a deep link like `/reference/#op=CreateCustomer`
	// and the app root resolve assets identically.
	base: "/reference/",
	server: {
		port: 4401,
		fs: { allow: [workspaceRoot] },
		proxy: {
			// A dev server on its own port is not in the connector's origin
			// allowlist, so a direct browser fetch would be rejected with 403.
			// Proxying keeps the request same-origin for the browser and strips
			// the browser Origin on the way out, leaving the studio token as the
			// only credential — exactly the shape production uses.
			"/api/studio": {
				target: connectorOrigin,
				headers: { origin: connectorOrigin },
				configure: (proxy) => {
					// A refused upstream connection would otherwise surface as a
					// generic 500, indistinguishable from a connector error. 599
					// lets the app render the same "no connector" state it shows
					// in production, where the direct fetch simply fails.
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
