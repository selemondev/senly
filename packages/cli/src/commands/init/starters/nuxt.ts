import { json } from "./shared";
import type { FrameworkStarter } from "./types";

export const nuxtStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					build: "nuxt build",
					dev: "nuxt dev",
					generate: "nuxt generate",
					preview: "nuxt preview",
					postinstall: "nuxt prepare",
				},
				dependencies: {
					nuxt: "^4.7.1",
					vue: "^3.5.47",
					"vue-router": "^5.7.5",
				},
				devDependencies: {
					typescript: "^5.9.0",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json({
				extends: "./.nuxt/tsconfig.json",
			}),
		},
		{
			path: "nuxt.config.ts",
			content: `export default defineNuxtConfig({
  compatibilityDate: "2026-01-01",
  devtools: { enabled: true },
});
`,
		},
		{
			path: "app/app.vue",
			content: `<template>
  <div>
    <NuxtRouteAnnouncer />
    <NuxtPage />
  </div>
</template>
`,
		},
		{
			path: "app/pages/index.vue",
			content: `<template>
  <main>
    <h1>${appName}</h1>
  </main>
</template>
`,
		},
	],
});
