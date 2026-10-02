import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

// Set STUDIO_CONNECTOR_PORT when the connector didn't get the first port in 4983-4993.
const connectorPort = Number.parseInt(
	process.env.STUDIO_CONNECTOR_PORT ?? "4983",
	10,
);
const connectorOrigin = `http://127.0.0.1:${connectorPort}`;

export default defineConfig({
	plugins: [react(), tailwindcss()],
	// The connector serves this build under `/reference/`, so assets must resolve from that prefix.
	base: "/reference/",
	server: {
		port: 4401,
		fs: { allow: [workspaceRoot] },
		proxy: {
			// The dev server's origin isn't on the connector's allowlist, so the proxy rewrites Origin.
			"/api/studio": {
				target: connectorOrigin,
				headers: { origin: connectorOrigin },
				configure: (proxy) => {
					// Answer 599 on a refused connection so the app shows the same "no connector" state as production.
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
