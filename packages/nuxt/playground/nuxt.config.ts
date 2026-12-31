export default defineNuxtConfig({
	modules: ["../dist/module.mjs"],
	compatibilityDate: "2026-01-01",
	devtools: { enabled: false },
	nitro: {
		imports: { include: ["**/playground/server/**/*.ts"] },
		esbuild: { options: { target: "es2022" } },
	},
	senly: { appName: "Acme" },
});
