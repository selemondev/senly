import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

export default defineConfig({
	plugins: [react()],
	resolve: {
		// Resolve `@senly/ui/*` to its TypeScript source through the package's
		// `dev-source` export condition, so the playground renders live component
		// and CSS edits with no prior build step.
		conditions: ["dev-source", "module", "browser", "development", "default"],
	},
	server: {
		port: 4300,
		// Allow importing the pulled branding JSON that lives in packages/ui.
		fs: { allow: [workspaceRoot] },
	},
});
