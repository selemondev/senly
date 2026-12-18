import { json } from "./shared";
import type { FrameworkStarter } from "./types";

export const astroStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "astro dev",
					build: "astro build",
					preview: "astro preview",
				},
				dependencies: {
					"@astrojs/node": "^11.2.1",
					astro: "^7.5.2",
				},
				devDependencies: {
					typescript: "^5.9.0",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json({
				extends: "astro/tsconfigs/strict",
				include: [".astro/types.d.ts", "**/*"],
				exclude: ["dist"],
			}),
		},
		{
			path: "astro.config.mjs",
			content: `import node from "@astrojs/node";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
});
`,
		},
		{
			path: "src/pages/index.astro",
			content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${appName}</title>
  </head>
  <body>
    <main>
      <h1>${appName}</h1>
    </main>
  </body>
</html>
`,
		},
	],
});
