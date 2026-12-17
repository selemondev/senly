import { fileURLToPath } from "node:url";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import react from "@vitejs/plugin-react";
import vue from "@vitejs/plugin-vue";
import { defineConfig, searchForWorkspaceRoot } from "vite";

const workspaceRoot = searchForWorkspaceRoot(
	fileURLToPath(new URL(".", import.meta.url)),
);

const testSupport = (file: string) =>
	fileURLToPath(
		new URL(
			`../../packages/billing-core/tests/support/${file}`,
			import.meta.url,
		),
	);

const billingOrigin =
	process.env.SENLY_DEMO_API_ORIGIN ?? "http://127.0.0.1:3000";

export default defineConfig({
	plugins: [react(), vue(), svelte()],
	resolve: {
		alias: [
			{
				find: /^@senly\/billing-core\/test-support$/,
				replacement: testSupport("wallet-simulation.ts"),
			},
			{
				find: /^@senly\/billing-core\/test-support\/eip1193$/,
				replacement: testSupport("eip1193-simulation.ts"),
			},
		],
	},
	server: {
		port: 4310,
		fs: { allow: [workspaceRoot] },
		proxy: {
			"/api/billing": { target: billingOrigin, changeOrigin: true },
			"/e2e": { target: billingOrigin, changeOrigin: true },
			"/anvil": {
				target:
					process.env.CHECKOUT_FIXTURE_ANVIL_URL ?? "http://127.0.0.1:8545",
				changeOrigin: true,
				rewrite: () => "/",
			},
		},
	},
});
