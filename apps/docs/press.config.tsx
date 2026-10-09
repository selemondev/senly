import { rehypeCodeDefaultOptions } from "fumadocs-core/mdx-plugins";
import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";
import { transformerTwoslash } from "fumadocs-twoslash";
import * as Twoslash from "fumadocs-twoslash/ui";
import defaultMdxComponents, { createRelativeLink } from "fumadocs-ui/mdx";
import { defineConfig } from "fumapress";
import { fumadocsMdx } from "fumapress/adapters/mdx";
import { metaSchema, pageSchema } from "fumapress/adapters/mdx/schema";
import { createDocsLayoutPage } from "fumapress/layouts/docs";
import { createRootLayout } from "fumapress/layouts/root";
import { linkValidationPlugin } from "fumapress/plugins/link-validation";
import { takumiPlugin } from "fumapress/plugins/takumi";
import takumiWasm from "fumapress/plugins/takumi.wasm";
import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { siGithub } from "simple-icons";

import { SiteLogo } from "./src/components/site/logo";
import { NAV_ITEM_CLASS, NAV_MENUS } from "./src/components/site/nav-data";
import { NavMenu } from "./src/components/site/nav-menu";
import { OgImage } from "./src/components/site/og-image";
import { GITHUB_URL } from "./src/lib/site";

const SITE_NAME = "Senly";

// Twoslash places each code block in `.twoslash/<n>/`, so `./db` and `@/billing` point back at the
// real snippet files and every block is checked against the published types.
const snippetModule = (name: string) =>
	`export * from "../../snippets/${name}";`;

function withSiteName(node: ReactNode): ReactNode {
	if (!isValidElement<{ children?: ReactNode }>(node)) return node;
	if (node.type === "title") {
		return <title>{`${node.props.children} | ${SITE_NAME}`}</title>;
	}
	if (node.type === Fragment) {
		return <>{Children.map(node.props.children, withSiteName)}</>;
	}
	return node;
}

const docs = defineDocs({
	dir: "content",
	docs: {
		async: true,
		schema: pageSchema,
		lastModified: true,
		postprocess: {
			includeProcessedMarkdown: true,
		},
		mdxOptions: applyMdxPreset({
			rehypeCodeOptions: {
				...rehypeCodeDefaultOptions,
				transformers: [
					...(rehypeCodeDefaultOptions.transformers ?? []),
					transformerTwoslash({
						twoslashOptions: {
							compilerOptions: {
								types: ["node"],
								paths: { "@/*": ["../snippets/*"] },
							},
							extraFiles: {
								"db.ts": snippetModule("db"),
								"auth.ts": snippetModule("auth"),
								"billing.ts": snippetModule("billing"),
							},
						},
					}),
				],
			},
		}),
	},
	meta: {
		schema: metaSchema,
	},
});

export default defineConfig({
	mode: "static",
	content: docs.toFumadocsSource(),
	site: {
		name: SITE_NAME,
		baseUrl: "https://senly.app",
	},
	meta: {
		root() {
			return (
				<>
					<meta name="theme-color" content="#f7f7f8" />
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
		links: [
			// The desktop header uses Senly's own dropdowns; the mobile menu and docs sidebar list the same links.
			...NAV_MENUS.map((menu) => ({
				type: "custom" as const,
				on: "nav" as const,
				children: <NavMenu id={menu.id} />,
			})),
			...NAV_MENUS.map((menu) => ({
				type: "menu" as const,
				on: "menu" as const,
				text: menu.text,
				items: menu.links.map(({ text, description, url }) => ({
					text,
					description,
					url,
				})),
			})),
			{
				type: "custom",
				on: "nav",
				children: (
					<li className="list-none">
						<a
							href={`${GITHUB_URL}/releases`}
							target="_blank"
							rel="noreferrer"
							className={NAV_ITEM_CLASS}
						>
							Changelog
							<span className="sr-only"> (opens in a new tab)</span>
						</a>
					</li>
				),
			},
			{
				text: "Changelog",
				url: `${GITHUB_URL}/releases`,
				external: true,
				on: "menu",
			},
			// Not `githubUrl`: its built-in icon is an unnamed role="img" svg inside the labelled link.
			{
				type: "icon",
				url: GITHUB_URL,
				text: "GitHub",
				label: "GitHub",
				external: true,
				icon: (
					<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
						<path d={siGithub.path} />
					</svg>
				),
			},
		],
		themeSwitch: { enabled: false },
	},
	// The site is light only: the landing art and product screens are designed for one theme.
	renderRoot: createRootLayout({
		providerProps: {
			theme: { defaultTheme: "light", forcedTheme: "light", hotKey: false },
		},
	}),
	renderPage: createDocsLayoutPage({ treeRoot: "docs" }),
})
	.adapters(
		fumadocsMdx({
			async getMdxComponents(page) {
				return {
					...defaultMdxComponents,
					...Twoslash,
					a: createRelativeLink(await this.getLoader(), page),
				};
			},
		}),
	)
	.plugins(
		linkValidationPlugin(),
		{
			name: "senly-head",
			configure() {
				this.interceptPageMeta(({ next }) => withSiteName(next()));
			},
			configureRoutes({ getRoutes }) {
				for (const route of getRoutes()) {
					if (route.path !== "/") continue;
					route.meta.push(() => (
						<meta property="og:site_name" content={SITE_NAME} />
					));
				}
			},
		},
		// The native renderer is not resolvable from the bundled server output under bun's isolated linker.
		takumiPlugin({
			options: { module: takumiWasm },
			generate(page) {
				return {
					node: (
						<OgImage
							title={page.data.title ?? SITE_NAME}
							description={page.data.description}
						/>
					),
				};
			},
		}),
	);
