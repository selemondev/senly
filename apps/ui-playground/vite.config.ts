import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

export default defineConfig({
	plugins: [react()],
	resolve: {
		// The dev-source condition resolves @senly/ui to its TypeScript source, so edits show with no build step.
		conditions: ["dev-source", "module", "browser", "development", "default"],
	},
	server: {
		port: 4300,
		// Lets the playground import the branding JSON that lives in packages/ui.
		fs: { allow: [workspaceRoot] },
	},
});
