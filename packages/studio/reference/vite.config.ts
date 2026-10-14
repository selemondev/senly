import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

const connectorPort = Number.parseInt(
	process.env.STUDIO_CONNECTOR_PORT ?? "4983",
	10,
);
const connectorOrigin = `http://127.0.0.1:${connectorPort}`;

export default defineConfig({
	plugins: [react(), tailwindcss()],
	base: "/reference/",
	server: {
		port: 4401,
		fs: { allow: [workspaceRoot] },
		proxy: {
			"/api/studio": {
				target: connectorOrigin,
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
});
