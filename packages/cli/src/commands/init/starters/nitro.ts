import { json } from "./shared";
import type { FrameworkStarter } from "./types";

export const nitroStarter: FrameworkStarter = ({ name }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "nitro dev",
					build: "nitro build",
					preview: "nitro preview",
				},
				dependencies: {
					nitro: "^3.0.261211-rc",
				},
				devDependencies: {
					rolldown: "^1.0.0",
					typescript: "^5.9.0",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json({
				extends: "nitro/tsconfig",
			}),
		},
		{
			path: "nitro.config.ts",
			content: `import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "server",
});
`,
		},
		{
			path: "server/routes/index.ts",
			content: `import { defineHandler } from "nitro";

export default defineHandler(() => ({ ok: true }));
`,
		},
	],
});
