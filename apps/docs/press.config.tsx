import { defineDocs } from "fumadocs-mdx/macro";
import { defineConfig } from "fumapress";
import { fumadocsMdx } from "fumapress/adapters/mdx";
import { metaSchema, pageSchema } from "fumapress/adapters/mdx/schema";
import { createDocsLayoutPage } from "fumapress/layouts/docs";
import { createRootLayout } from "fumapress/layouts/root";
import { linkValidationPlugin } from "fumapress/plugins/link-validation";
import { takumiPlugin } from "fumapress/plugins/takumi";
import takumiWasm from "fumapress/plugins/takumi.wasm";

import { SiteLogo } from "./src/components/site/logo";
import { OgImage } from "./src/components/site/og-image";
import { GITHUB_URL } from "./src/lib/site";

const docs = defineDocs({
	dir: "content",
	docs: {
		async: true,
		schema: pageSchema,
		lastModified: true,
		postprocess: {
			includeProcessedMarkdown: true,
		},
	},
	meta: {
		schema: metaSchema,
	},
});

export default defineConfig({
	mode: "static",
	content: docs.toFumadocsSource(),
	site: {
		name: "Senly",
		baseUrl: "https://senly.app",
	},
	meta: {
		root() {
			return (
				<>
					<meta name="theme-color" content="#131316" />
					<link rel="icon" href="/favicon.ico" sizes="any" />
					<link rel="icon" href="/logo-mark.svg" type="image/svg+xml" />
				</>
			);
		},
	},
	defaultLayoutProps: {
		nav: {
			title: <SiteLogo />,
			url: "/",
		},
		links: [{ text: "Docs", url: "/docs", active: "nested-url" }],
		githubUrl: GITHUB_URL,
	},
	renderRoot: createRootLayout({
		providerProps: { theme: { defaultTheme: "dark" } },
	}),
	renderPage: createDocsLayoutPage({ treeRoot: "docs" }),
})
	.adapters(fumadocsMdx())
	.plugins(
		linkValidationPlugin(),
		// The native renderer is not resolvable from the bundled server output under bun's isolated linker.
		takumiPlugin({
			options: { module: takumiWasm },
			generate(page) {
				return {
					node: (
						<OgImage
							title={page.data.title ?? "Senly"}
							description={page.data.description}
						/>
					),
				};
			},
		}),
	);
