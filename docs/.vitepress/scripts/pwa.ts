import type { PwaOptions } from "@vite-pwa/vitepress";

import {
	githubusercontentRegex,
	senlyDescription,
	senlyName,
	senlyShortName,
} from "../meta";

export const pwa: PwaOptions = {
	outDir: ".vitepress/dist",
	registerType: "autoUpdate",
	// include all static assets under public/
	manifest: {
		id: "/",
		name: senlyName,
		short_name: senlyShortName,
		description: senlyDescription,
		theme_color: "#FF5800",
		start_url: "/",
		lang: "en-US",
		dir: "ltr",
		orientation: "natural",
		display: "standalone",
		display_override: ["window-controls-overlay"],
		categories: ["development", "developer tools"],
		icons: [
			{
				src: "pwa-64x64.png",
				sizes: "64x64",
				type: "image/png",
			},
			{
				src: "pwa-192x192.png",
				sizes: "192x192",
				type: "image/png",
			},
			{
				src: "pwa-512x512.png",
				sizes: "512x512",
				type: "image/png",
				purpose: "any",
			},
			{
				src: "maskable-icon.png",
				sizes: "512x512",
				type: "image/png",
				purpose: "maskable",
			},
		],
		screenshots: [
			{
				src: "og-senly.png",
				sizes: "1200x630",
				type: "image/png",
				label: `Screenshot of ${senlyName}`,
			},
		],
		handle_links: "preferred",
		launch_handler: {
			client_mode: ["navigate-existing", "auto"],
		},
		edge_side_panel: {
			preferred_width: 480,
		},
	},
	workbox: {
		navigateFallbackDenylist: [/^\/new$/],
		maximumFileSizeToCacheInBytes: 3 * 1024 * 1024, // <== 3MB
		globPatterns: ["**/*.{css,js,html,png,svg,ico,txt,woff2,json}"],
		// Rollup 4 change the layout: don't calculate revision (hash)
		dontCacheBustURLsMatching: /^assets\//,
		runtimeCaching: [
			{
				urlPattern: githubusercontentRegex,
				handler: "CacheFirst",
				options: {
					cacheName: "githubusercontent-images-cache",
					expiration: {
						maxEntries: 10,
						maxAgeSeconds: 60 * 60 * 24 * 365, // <== 365 days
					},
					cacheableResponse: {
						statuses: [0, 200],
					},
				},
			},
		],
	},
	experimental: {
		includeAllowlist: true,
	},
};
