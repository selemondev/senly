import { defineConfig } from "vitepress";

export default defineConfig({
	lang: "en-US",
	title: "Senly",
	description: "Billing infrastructure for mobile money.",
	cleanUrls: true,
	lastUpdated: true,
	themeConfig: {
		siteTitle: "Senly",
		search: {
			provider: "local",
		},
		socialLinks: [
			{ icon: "github", link: "https://github.com/selemondev/senly" },
		],
	},
});
