import { defineConfig } from "vitepress";

export default defineConfig({
	lang: "en-US",
	title: "Senly",
	description: "Billing infrastructure for mobile money.",
	cleanUrls: true,
	lastUpdated: true,
	head: [
		["meta", { name: "theme-color", content: "#008039" }],
		["meta", { name: "author", content: "Senly contributors" }],
		[
			"meta",
			{
				name: "keywords",
				content:
					"senly, billing, mobile money, typescript, payments, subscriptions, invoices, webhooks, schema, state machines",
			},
		],
		["meta", { property: "og:type", content: "website" }],
		["meta", { property: "og:title", content: "Senly" }],
		[
			"meta",
			{
				property: "og:description",
				content: "Billing infrastructure for mobile money.",
			},
		],
		[
			"meta",
			{ property: "og:url", content: "https://github.com/selemondev/senly" },
		],
		["meta", { name: "twitter:card", content: "summary_large_image" }],
	],
	markdown: {
		lineNumbers: true,
	},
	themeConfig: {
		siteTitle: "Senly",
		nav: [
			{ text: "Guide", link: "/guide/" },
			{ text: "Development", link: "/guide/development" },
			{ text: "Packages", link: "/packages/" },
		],
		sidebar: [
			{
				text: "Guide",
				collapsed: false,
				items: [
					{ text: "Introduction", link: "/guide/" },
					{ text: "Development", link: "/guide/development" },
				],
			},
			{
				text: "Reference",
				collapsed: false,
				items: [{ text: "Packages", link: "/packages/" }],
			},
		],
		outline: {
			level: [2, 3],
		},
		search: {
			provider: "local",
		},
		editLink: {
			pattern: "https://github.com/selemondev/senly/edit/dev/docs/:path",
			text: "Edit this page on GitHub",
		},
		socialLinks: [
			{ icon: "github", link: "https://github.com/selemondev/senly" },
		],
		footer: {
			message: "Released under the MIT License.",
			copyright: "Copyright © 2026 Senly contributors.",
		},
	},
});
