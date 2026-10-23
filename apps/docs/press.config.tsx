import { resolve } from "node:path";

import { rehypeCodeDefaultOptions } from "fumadocs-core/mdx-plugins";
import { findPath, type Root } from "fumadocs-core/page-tree";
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
import { flexsearchPlugin } from "fumapress/plugins/flexsearch";
import { linkValidationPlugin } from "fumapress/plugins/link-validation";
import { takumiPlugin } from "fumapress/plugins/takumi";
import takumiWasm from "fumapress/plugins/takumi.wasm";
import {
	Children,
	type ComponentProps,
	Fragment,
	isValidElement,
	type ReactNode,
} from "react";
import { siGithub } from "simple-icons";

import { FRAMEWORK_CHOICE } from "./src/components/landing/kit/framework";
import { PACKAGE_MANAGER_CHOICE } from "./src/components/landing/kit/install-command";
import { CodeTabTrigger } from "./src/components/site/code-tab-trigger";
import { SiteLogo } from "./src/components/site/logo";
import { NAV_ITEM_CLASS, NAV_MENUS } from "./src/components/site/nav-data";
import { NavMenu } from "./src/components/site/nav-menu";
import { OgImage } from "./src/components/site/og-image";
import { GITHUB_URL } from "./src/lib/site";

const SITE_NAME = "Senly";
const DOCS_FOLDER = "docs";

// `./db` and `@/billing` in code blocks resolve to the real snippet files by absolute path, since
// the block folder under `.twoslash/` and the base of `paths` move between Twoslash releases.
const SNIPPETS_DIR = resolve("snippets").replaceAll("\\", "/");
const snippetModule = (name: string) =>
	`export * from "${SNIPPETS_DIR}/${name}";`;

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

interface MdastNode {
	type: string;
	children?: MdastNode[];
}

// remark-include swaps an `<include>` for its code block with Object.assign, so the code node keeps
// the element's children (the file path text) and remark-structure indexes that path for search.
function remarkDropIncludePath() {
	return (tree: MdastNode) => {
		const strip = (node: MdastNode) => {
			if (node.type === "code") delete node.children;
			else node.children?.forEach(strip);
		};
		strip(tree);
	};
}

// The default trail lists the loader root ("Docs") and then the `docs` folder ("Docs"), which the
// docs layout flattens into that root. Skip the folder so a result's trail matches the sidebar.
function searchBreadcrumbs(tree: Root, url: string): string[] {
	const path = findPath(
		tree.children,
		(node) => node.type === "page" && node.url === url,
	);
	if (!path) return [];
	path.pop();
	const names = [tree.name];
	for (const node of path) {
		if (node.type === "folder" && node.$ref?.folder !== DOCS_FOLDER) {
			names.push(node.name);
		}
	}
	return names.filter(
		(name): name is string => typeof name === "string" && name.length > 0,
	);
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
			remarkPlugins: [remarkDropIncludePath],
			rehypeCodeOptions: {
				...rehypeCodeDefaultOptions,
				transformers: [
					...(rehypeCodeDefaultOptions.transformers ?? []),
					transformerTwoslash({
						twoslashOptions: {
							compilerOptions: {
								types: ["node"],
								paths: { "@/*": [`${SNIPPETS_DIR}/*`] },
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
	renderPage: createDocsLayoutPage({ treeRoot: DOCS_FOLDER }),
})
	.adapters(
		fumadocsMdx({
			async getMdxComponents(page) {
				return {
					...defaultMdxComponents,
					...Twoslash,
					CodeBlockTabsTrigger: CodeTabTrigger,
					a: createRelativeLink(await this.getLoader(), page),
					// Same thin bar as the code blocks; the stock wrapper shows the browser's full-size one.
					table: (props: ComponentProps<"table">) => (
						<div className="fd-scroll-container relative my-6 overflow-auto prose-no-margin">
							<table {...props} />
						</div>
					),
				};
			},
		}),
	)
	.plugins(
		linkValidationPlugin(),
		flexsearchPlugin({
			async buildIndex(page) {
				const loader = await this.getLoader();
				for (const adapter of this.adapters) {
					const structuredData = await adapter[
						"core:get-structured-data"
					]?.call(this, page);
					if (structuredData === undefined) continue;
					return {
						id: page.url,
						title: page.data.title ?? page.path,
						description: page.data.description,
						url: page.url,
						structuredData,
						breadcrumbs: searchBreadcrumbs(
							loader.getPageTree(page.locale),
							page.url,
						),
					};
				}
				throw new Error(`No search content for ${page.path}`);
			},
		}),
		{
			name: "senly-head",
			configure() {
				this.interceptPageMeta(({ next }) => withSiteName(next()));
				this.interceptRootMeta(({ next }) => (
					<>
						{next()}
						<style
							dangerouslySetInnerHTML={{
								__html: PACKAGE_MANAGER_CHOICE.css + FRAMEWORK_CHOICE.css,
							}}
						/>
						<script
							dangerouslySetInnerHTML={{
								__html: PACKAGE_MANAGER_CHOICE.script + FRAMEWORK_CHOICE.script,
							}}
						/>
					</>
				));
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
