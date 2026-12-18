import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const SVELTEKIT_TSCONFIG = {
	extends: "./.svelte-kit/tsconfig.json",
	compilerOptions: {
		rewriteRelativeImportExtensions: true,
		allowJs: true,
		checkJs: true,
		esModuleInterop: true,
		forceConsistentCasingInFileNames: true,
		resolveJsonModule: true,
		skipLibCheck: true,
		sourceMap: true,
		strict: true,
		moduleResolution: "bundler",
	},
};

export const sveltekitStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "vite dev",
					build: "vite build",
					preview: "vite preview",
					prepare: "svelte-kit sync || echo ''",
				},
				imports: {
					"#lib": "./src/lib/index.ts",
					"#lib/*": "./src/lib/*",
				},
				devDependencies: {
					"@sveltejs/adapter-auto": "^10.0.0",
					"@sveltejs/kit": "^3.5.3",
					"@sveltejs/vite-plugin-svelte": "^7.3.3",
					svelte: "^5.61.1",
					typescript: "^6.0.0",
					vite: "^8.4.4",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(SVELTEKIT_TSCONFIG),
		},
		{
			path: "vite.config.ts",
			content: `import adapter from "@sveltejs/adapter-auto";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
});
`,
		},
		{
			path: "src/app.html",
			content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    %sveltekit.head%
  </head>
  <body data-sveltekit-preload-data="hover">
    <div style="display: contents">%sveltekit.body%</div>
  </body>
</html>
`,
		},
		{
			path: "src/app.d.ts",
			content: `export {};
`,
		},
		{
			path: "src/lib/index.ts",
			content: `export {};
`,
		},
		{
			path: "src/routes/+layout.svelte",
			content: `<script lang="ts">
  let { children } = $props();
</script>

{@render children()}
`,
		},
		{
			path: "src/routes/+page.svelte",
			content: `<main>
  <h1>${appName}</h1>
</main>
`,
		},
	],
});
