import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

export default defineConfig({
	plugins: [react()],
	resolve: {
		conditions: ["dev-source", "module", "browser", "development", "default"],
	},
	server: {
		port: 4300,
		fs: { allow: [workspaceRoot] },
	},
});
