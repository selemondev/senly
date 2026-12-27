export default defineNuxtConfig({
	modules: ["../dist/module.mjs"],
	compatibilityDate: "2026-01-01",
	devtools: { enabled: false },
	senly: { appName: "Acme" },
});
