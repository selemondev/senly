import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

import geistMonoFont from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import geistFont from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import interFont from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import { rehypeCodeDefaultOptions, structure } from "fumadocs-core/mdx-plugins";
import { flexsearchFromSource } from "fumadocs-core/search/flexsearch";
import { applyMdxPreset } from "fumadocs-mdx/config";
import { defineDocs } from "fumadocs-mdx/macro";
import * as Twoslash from "fumadocs-twoslash/ui";
import {
	CodeBlockTab,
	CodeBlockTabs,
	CodeBlockTabsList,
} from "fumadocs-ui/components/codeblock";
import type { LinkItemType } from "fumadocs-ui/layouts/shared";
import { SearchTrigger } from "fumadocs-ui/layouts/shared/slots/search-trigger";
import defaultMdxComponents, { createRelativeLink } from "fumadocs-ui/mdx";
import { defineConfig, getPressContext } from "fumapress";
import { fumadocsMdx } from "fumapress/adapters/mdx";
import { metaSchema, pageSchema } from "fumapress/adapters/mdx/schema";
import { createNotebookLayoutPage } from "fumapress/layouts/notebook";
import { createRootLayout } from "fumapress/layouts/root";
import { linkValidationPlugin } from "fumapress/plugins/link-validation";
import { robotsPlugin } from "fumapress/plugins/robots";
import { rssPlugin } from "fumapress/plugins/rss";
import { sitemapPlugin } from "fumapress/plugins/sitemap";
import { takumiPlugin } from "fumapress/plugins/takumi";
import takumiWasm from "fumapress/plugins/takumi.wasm";
import {
	Children,
	type ComponentProps,
	cloneElement,
	Fragment,
	isValidElement,
	type ReactNode,
} from "react";
import remarkMdx from "remark-mdx";
import { z } from "zod";

import { packageName, releases } from "./src/components/changelog/updates";
import {
	ArchitectureFlow,
	BrandCell,
	DocsCode,
	DocsHero,
	FeatureGrid,
	FeatureTile,
	RailCard,
	RailCardGrid,
	StepItem,
	StepRail,
	withInlineCommands,
} from "./src/components/docs";
import { COLORED_CODE_ICONS } from "./src/components/docs/code-icons";
import { SENLY_CODE_THEME } from "./src/components/docs/code-theme";
import { ExampleCurrencyProvider } from "./src/components/docs/example-currency";
import { NotebookLayoutMarker } from "./src/components/docs/notebook-layout-marker";
import { SectionNav } from "./src/components/docs/section-nav";
import {
	docsSections,
	groupNameOf,
	placementOf,
	withDocsTabs,
} from "./src/components/docs/sidebar-icons";
import {
	SavedVersion,
	VersionMenu,
	VersionNotice,
} from "./src/components/docs/version-menu";
import { FRAMEWORK_CHOICE } from "./src/components/landing/kit/framework";
import { PACKAGE_MANAGER_CHOICE } from "./src/components/landing/kit/install-command";
import { CodeTabTrigger } from "./src/components/site/code-tab-trigger";
import { SiteLogo } from "./src/components/site/logo";
import { MOD_KEY } from "./src/components/site/mod-key";
import { NAV_MENUS } from "./src/components/site/nav-data";
import { MobileNavMenu, NavMenu } from "./src/components/site/nav-menu";
import { SenlyNotFound } from "./src/components/site/not-found";
import { getOgFonts, getOgImages } from "./src/components/site/og-assets";
import { docsOgProps, OgImage } from "./src/components/site/og-image";
import { SenlySearchDialog } from "./src/components/site/search-dialog";
import { FullSearchTrigger } from "./src/components/site/search-trigger";
import { siGithubPath } from "./src/lib/brand-paths";
import { isInlineCommand, senlyCommandInText } from "./src/lib/inline-command";
import { processedMarkdown } from "./src/lib/markdown-components";
import { documentation, publicPage, PageHead } from "./src/lib/seo";
import { GITHUB_URL, SITE_NAME, SITE_ORIGIN } from "./src/lib/site";
import {
	getSharedTwoslashTransformer,
	POPUP_LANGUAGES,
} from "./src/lib/twoslash";
import { versionMarkdown } from "./src/lib/version-markdown";
import {
	docsVersion,
	topicPath,
	VERSION_KEY,
	versionLinks,
	versionPath,
} from "./src/lib/versions";

const NOTEBOOK_LAYOUT_SCRIPT =
	';if(location.pathname==="/docs"||location.pathname.startsWith("/docs/")){document.documentElement.setAttribute("data-notebook-layout","");document.addEventListener("DOMContentLoaded",function(){if(!document.getElementById("nd-notebook-layout"))document.documentElement.removeAttribute("data-notebook-layout");},{once:true});}';

const preview = import.meta.env.DEV || process.env.SENLY_DOCS_PREVIEW === "1";
const verification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
const { current: latest, versions } = z
	.object({ current: z.string(), versions: z.array(z.string()) })
	.parse(JSON.parse(readFileSync(".versions/releases.json", "utf8")));

const CHANGELOG_NAV_ITEM = (
	<li className="list-none">
		<a href="/changelog" className="site-nav-item">
			Changelog
		</a>
	</li>
);

const CHANGELOG_MENU_ITEM: LinkItemType = {
	text: "Changelog",
	url: "/changelog",
	on: "menu",
};

const menuLinks = (version?: string): LinkItemType[] => [
	...NAV_MENUS.map((menu): LinkItemType => {
		if ("url" in menu)
			return {
				on: "menu",
				text: menu.text,
				url: version ? versionPath(menu.url, version) : menu.url,
			};
		return {
			type: "menu",
			on: "menu",
			text: menu.text,
			items: menu.groups.flatMap((group) =>
				group.links.map(({ text, description, url }) => ({
					text,
					description,
					url: version ? versionPath(url, version) : url,
				})),
			),
		};
	}),
	CHANGELOG_MENU_ITEM,
];

// Not `githubUrl`: its built-in icon is an unnamed role="img" svg inside the labelled link.
const GITHUB_LINK: LinkItemType = {
	type: "icon",
	url: GITHUB_URL,
	text: "GitHub",
	label: "GitHub",
	external: true,
	icon: (
		<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
			<path d={siGithubPath} />
		</svg>
	),
};

const docsLinks = (version?: string): LinkItemType[] => [
	{ ...CHANGELOG_MENU_ITEM, on: "nav" },
	...menuLinks(version),
	GITHUB_LINK,
];

const DESCRIPTION_CODE = new RegExp(
	[
		String.raw`(?<![\w./@-])(`,
		senlyCommandInText.source + "|",
		String.raw`[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\(\)`,
		String.raw`|[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?:\.[a-z][a-z0-9_]*)*`,
		String.raw`|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+`,
		String.raw`|(?!(?:camelCase|macOS|iOS|cURL)(?![\w-]))[a-z]+[A-Z][A-Za-z0-9]*`,
		String.raw`|\.env(?:\.[a-z]+)*`,
		String.raw`|(?:IS )?NOT NULL|IS NULL|PRIMARY KEY|FOREIGN KEY|UNIQUE|CHECK|DEFAULT|AUTO_INCREMENT`,
		String.raw`)(?![\w-])`,
	].join(""),
);

function withCodeBadges(text: string): ReactNode {
	const parts = text.split(DESCRIPTION_CODE);
	if (parts.length === 1) return text;
	return parts.map((part, index) =>
		index % 2 === 0 ? (
			part
		) : (
			<code
				key={part + index}
				className={
					isInlineCommand(part)
						? "docs-description-code inline-command"
						: "docs-description-code"
				}
			>
				{part}
			</code>
		),
	);
}

function withDescriptionCode(
	node: ReactNode,
	description: string | undefined,
): ReactNode {
	if (description === undefined) return node;
	if (!isValidElement<{ children?: ReactNode }>(node)) return node;
	if (node.type !== Fragment) return node;
	return (
		<>
			{Children.map(node.props.children, (child) =>
				isValidElement<{ children?: ReactNode }>(child) &&
				child.props.children === description
					? cloneElement(child, undefined, withCodeBadges(description))
					: child,
			)}
		</>
	);
}

interface MdastNode {
	type: string;
	children?: MdastNode[];
}

function remarkDropIncludePath() {
	return (tree: MdastNode) => {
		const strip = (node: MdastNode) => {
			if (node.type === "code") delete node.children;
			else node.children?.forEach(strip);
		};
		strip(tree);
	};
}

function compactApiTables(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	const out: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i] ?? "";
		if (!line.startsWith("|")) {
			out.push(line);
			i += 1;
			continue;
		}

		const tableLines: string[] = [];
		while (i < lines.length && (lines[i] ?? "").startsWith("|")) {
			tableLines.push(lines[i] ?? "");
			i += 1;
		}

		const header = (tableLines[0] ?? "").toLowerCase();
		const isPropertyTable =
			header.includes("| field |") ||
			header.includes("| name |") ||
			header.includes("| status |");

		if (!isPropertyTable) {
			out.push(...tableLines);
			continue;
		}

		const keys = new Set<string>();
		for (const row of tableLines.slice(2)) {
			const firstCell = row.split("|")[1]?.trim() ?? "";
			const cleaned = firstCell.replaceAll("`", "").trim();
			if (cleaned && !cleaned.startsWith("<")) {
				const leaf = cleaned.split(".").at(-1)?.replaceAll("[]", "") ?? cleaned;
				if (leaf) keys.add(leaf);
			}
		}
		if (keys.size > 0) {
			out.push(`Fields: ${[...keys].join(", ")}`);
		}
	}

	return out.join("\n");
}

const BOILERPLATE_API_HEADING_RE =
	/^###\s+(?:Parameters|Request body|Example request|Response(?: fields)?\s*\([^)]+\)|Example response\s*\([^)]+\)|Responses)\s*$/gm;

function prepareSearchMarkdown(source: string, url: string): string {
	let cleaned = source
		.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
		.replaceAll(/<include\b[\s\S]*?<\/include>/g, "")
		.replaceAll(/<details>[\s\S]*?<\/details>/g, "")
		.replaceAll(/```[\s\S]*?```/g, "")
		.replaceAll(
			/<ApiEndpoint\s+method="([^"]+)"\s+path="([^"]+)"\s*\/>/g,
			"$1 $2",
		)
		.replaceAll(/<ApiMethodBadge\s+method="([^"]+)"\s*\/>/g, "$1")
		.replaceAll(/<ApiStatusBadge\s+status="([^"]+)"\s*\/>/g, "$1");

	if (topicPath(url).startsWith("/docs/api/")) {
		cleaned = compactApiTables(
			cleaned.replaceAll(BOILERPLATE_API_HEADING_RE, ""),
		);
	}

	return cleaned;
}

interface StructuredContent {
	heading: string | undefined;
	content: string;
}

interface StructuredPageData {
	headings: { id: string; content: string }[];
	contents: StructuredContent[];
}

const MAX_SECTION_CHARS = 320;

function compactStructuredData(data: StructuredPageData): StructuredPageData {
	const grouped = new Map<string | undefined, string[]>();
	const order: (string | undefined)[] = [];
	for (const item of data.contents) {
		const trimmed = item.content.replaceAll(/\s+/g, " ").trim();
		if (!trimmed) continue;
		let list = grouped.get(item.heading);
		if (!list) {
			list = [];
			grouped.set(item.heading, list);
			order.push(item.heading);
		}
		list.push(trimmed);
	}
	const contents: StructuredContent[] = [];
	for (const heading of order) {
		const joined = (grouped.get(heading) ?? []).join(" ");
		if (!joined) continue;
		const content =
			joined.length <= MAX_SECTION_CHARS
				? joined
				: joined.slice(0, MAX_SECTION_CHARS).replace(/\s+\S*$/, "");
		if (content) contents.push({ heading, content });
	}
	return { headings: data.headings, contents };
}

const docs = defineDocs({
	dir: "content",
	docs: {
		async: true,
		schema: pageSchema,
		lastModified: true,
		postprocess: {
			includeProcessedMarkdown: processedMarkdown,
		},
		mdxOptions: applyMdxPreset({
			remarkPlugins: [remarkDropIncludePath],
			rehypeCodeOptions: {
				...rehypeCodeDefaultOptions,
				langs: POPUP_LANGUAGES,
				icon: {
					extend: COLORED_CODE_ICONS,
				},
				themes: {
					light: SENLY_CODE_THEME,
					dark: SENLY_CODE_THEME,
				},
				transformers: [
					...(rehypeCodeDefaultOptions.transformers ?? []),
					getSharedTwoslashTransformer(),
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
	loaderOptions: {
		slugs(_file, next) {
			const parts = next();
			return parts[0] && versions.includes(parts[0])
				? ["docs", ...parts]
				: parts;
		},
	},
	site: {
		name: SITE_NAME,
		baseUrl: SITE_ORIGIN,
	},
	meta: {
		root() {
			return (
				<>
					<meta name="theme-color" content="#f7f7f8" />
					<link
						rel="icon"
						href="/favicon.ico"
						sizes="64x64"
						type="image/x-icon"
					/>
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
			{ type: "custom", on: "nav", children: <NavMenu /> },
			{ type: "custom", on: "nav", children: CHANGELOG_NAV_ITEM },
			{ type: "custom", on: "menu", children: <MobileNavMenu /> },
			CHANGELOG_MENU_ITEM,
			GITHUB_LINK,
		],
		themeSwitch: { enabled: false },
		slots: { searchTrigger: { sm: SearchTrigger, full: FullSearchTrigger } },
	},
	renderRoot: createRootLayout({
		providerProps: {
			theme: { defaultTheme: "light", forcedTheme: "light", hotKey: false },
			search: { SearchDialog: SenlySearchDialog },
		},
	}),
	renderNotFound: () => <SenlyNotFound />,
	async renderPage(context) {
		const { url } = context.page;
		const loader = await getPressContext().getLoader();
		const version = docsVersion(url);
		const selected = version ?? latest;
		const links = versionLinks(url, versions, (href) =>
			Boolean(loader.getPageByHref(href)),
		);
		const menu = (
			<VersionMenu selected={selected} latest={latest} links={links} />
		);
		const render = createNotebookLayoutPage({
			treeRoot: version ?? "docs",
			async render(page) {
				return {
					body: (await this.getPageBody(page))?.node,
					pageProps: {
						breadcrumb: { includeSeparator: true, includePage: true },
						tableOfContent: { single: true, style: "clerk" },
						tableOfContentPopover: { style: "clerk" },
					},
				};
			},
			renderPage: ({ page, props, next }) =>
				next({
					...props,
					children: (
						<>
							{!version && <SavedVersion links={links} />}
							<VersionNotice
								key={url}
								selected={selected}
								latest={latest}
								links={links}
								topic={topicPath(url)}
							/>
							{topicPath(url).startsWith("/docs/senly-ui/components/") ||
							topicPath(url) === "/docs/agents" ? (
								<ExampleCurrencyProvider exampleCurrency="USD">
									{withDescriptionCode(props.children, page.data.description)}
								</ExampleCurrencyProvider>
							) : (
								withDescriptionCode(props.children, page.data.description)
							)}
						</>
					),
				}),
			renderLayout: ({ props, next }) => {
				const tree = withDocsTabs(props.tree);
				return next({
					...props,
					children: (
						<>
							<NotebookLayoutMarker />
							{props.children}
						</>
					),
					tree,
					tabs: false,
					links: [
						{ type: "custom", on: "nav", children: menu },
						...docsLinks(version),
					],
					nav: {
						...props.nav,
						mode: "auto",
						children: <span data-version-compact="">{menu}</span>,
					},
					sidebar: {
						...props.sidebar,
						banner: <SectionNav sections={docsSections(tree)} />,
					},
				});
			},
		});
		if (version) return render(context);
		const targets = JSON.stringify(links).replaceAll("<", "\\u003c");
		return (
			<>
				<script
					dangerouslySetInnerHTML={{
						__html: `try{const saved=localStorage.getItem("${VERSION_KEY}");const link=${targets}.find(item=>item.version===saved);if(link)location.replace(link.href+(link.available?location.search+location.hash:""))}catch{}`,
					}}
				/>
				{await render(context)}
			</>
		);
	},
})
	.adapters(
		fumadocsMdx({
			async getMdxComponents(page) {
				const loader = await this.getLoader();
				const repeated = new Set([
					page.data.title,
					groupNameOf(loader.getPageTree(page.locale), page.url),
				]);
				const topic = topicPath(page.url);
				const date = docsVersion(page.url);
				const previewComponents = topic.startsWith("/docs/senly-ui/")
					? await import("./src/components/docs/component-preview").then(
							(m) => ({
								ComponentPlayground: m.ComponentPlayground,
								ComponentPreview: m.ComponentPreview,
								PreviewGrid: m.PreviewGrid,
								PreviewTile: m.PreviewTile,
							}),
						)
					: {};
				const agentComponents =
					topic === "/docs/agents"
						? await import("./src/components/docs/agent-demos").then((m) => ({
								AgentOrderDemo: m.AgentOrderDemo,
							}))
						: {};
				const pickerComponents =
					topic === "/docs"
						? await import("./src/components/docs/framework-picker").then(
								(m) => ({
									FrameworkPicker: () => (
										<m.FrameworkPicker
											archive={date !== latest ? date : undefined}
										/>
									),
								}),
							)
						: {};
				const secretComponents =
					topic === "/docs/manual-setup"
						? await import("./src/components/docs/secret-generator").then(
								(m) => ({
									SecretGenerator: m.SecretGenerator,
								}),
							)
						: {};
				const apiComponents =
					topic.startsWith("/docs/api") || topic.startsWith("/docs/errors")
						? await import("./src/components/docs/api-reference-ui").then(
								(m) => ({
									ApiEndpoint: m.ApiEndpoint,
									ApiMethodBadge: m.ApiMethodBadge,
									ApiStatusBadge: m.ApiStatusBadge,
								}),
							)
						: {};
				return {
					...defaultMdxComponents,
					...Twoslash,
					...apiComponents,
					...previewComponents,
					...agentComponents,
					...pickerComponents,
					...secretComponents,
					ArchitectureFlow,
					DocsHero: (props: ComponentProps<typeof DocsHero>) => (
						<DocsHero
							{...props}
							eyebrow={repeated.has(props.eyebrow) ? undefined : props.eyebrow}
						/>
					),
					FeatureGrid,
					FeatureTile,
					RailCard,
					RailCardGrid,
					StepItem,
					StepRail,
					CodeBlockTab,
					CodeBlockTabs,
					CodeBlockTabsList,
					CodeBlockTabsTrigger: CodeTabTrigger,
					a: createRelativeLink(loader, page),
					td: BrandCell,
					code: (props: ComponentProps<"code">) => (
						<DocsCode
							{...props}
							cliPage={topic === "/docs/cli" || topic.startsWith("/docs/cli/")}
						/>
					),
					Card: (props: ComponentProps<typeof defaultMdxComponents.Card>) => (
						<defaultMdxComponents.Card
							{...props}
							description={withInlineCommands(props.description)}
						/>
					),
					// Same thin bar as the code blocks; the stock wrapper shows the browser's full-size one.
					table: (props: ComponentProps<"table">) => (
						<div
							className="fd-scroll-container relative my-6 overflow-auto prose-no-margin"
							tabIndex={0}
						>
							<table {...props} />
						</div>
					),
				};
			},
		}),
	)
	.plugins(
		linkValidationPlugin(),
		robotsPlugin({ sitemap: !preview }),
		preview
			? { name: "core:sitemap" }
			: sitemapPlugin({
					getEntry(page) {
						if (docsVersion(page.url)) return undefined;
						return { loc: this.absoluteUrl(page.url) };
					},
				}),
		versionMarkdown(
			versions,
			z
				.record(z.string(), z.string())
				.parse(JSON.parse(readFileSync(".versions/guides.json", "utf8"))),
		),
		rssPlugin(),
		rssPlugin({
			path: "/changelog.xml",
			title: "Senly Changelog",
			limit: Number.POSITIVE_INFINITY,
			getItem: () => undefined,
			additionalItems() {
				return releases.flatMap(({ version, unreleased, updates }) =>
					updates.map((entry) => ({
						title: entry.title,
						link: this.absoluteUrl(`/changelog#${entry.slug}`),
						description: entry.summary,
						pubDate: entry.date,
						categories: [
							`v${version}${unreleased ? " (unreleased)" : ""}`,
							entry.category,
							entry.kind,
							...entry.packages.map(packageName),
						],
					})),
				);
			},
		}),
		{
			name: "core:flexsearch",
			createPages({ createApiIsomorphic }) {
				const render = this.mode === "default" ? "dynamic" : this.mode;
				for (const version of [undefined, ...versions]) {
					const server = flexsearchFromSource(
						async () => {
							const source = await this.getLoader();
							return {
								...source,
								getPages: () =>
									source
										.getPages()
										.filter((page) => docsVersion(page.url) === version),
							};
						},
						{
							document: { tokenize: "forward" },
							buildIndex: async (page) => {
								const loader = await this.getLoader();
								const placement = placementOf(
									loader.getPageTree(page.locale),
									page.url,
								);
								const overview =
									page.data.title === "Overview" && placement?.group;
								const entry = {
									id: page.url,
									title: overview || (page.data.title ?? page.path),
									description: page.data.description,
									url: page.url,
									breadcrumbs: [
										overview
											? placement?.section
											: placement?.group || placement?.section,
									].filter((name): name is string => Boolean(name)),
								};
								if (page.absolutePath?.endsWith(".mdx")) {
									const source = await readFile(page.absolutePath, "utf8");
									return {
										...entry,
										structuredData: compactStructuredData(
											structure(prepareSearchMarkdown(source, page.url), [
												remarkMdx,
											]),
										),
									};
								}
								for (const adapter of this.adapters) {
									const structuredData = await adapter[
										"core:get-structured-data"
									]?.call(this, page);
									if (structuredData !== undefined)
										return { ...entry, structuredData };
								}
								throw new Error(`No search content for ${page.path}`);
							},
						},
					);
					createApiIsomorphic({
						render,
						path: version ? `/api/search-${version}` : "/api/search",
						handler: render === "static" ? server.staticGET : server.GET,
					});
				}
			},
		},
		{
			name: "senly-head",
			init() {
				let metadata: ReturnType<typeof documentation> | undefined;
				this.interceptPageMeta(async ({ page }) => {
					metadata ??= documentation(
						(await this.getLoader()).getPages(),
						latest,
					);
					return <PageHead page={metadata(page)} preview={preview} />;
				});
				this.interceptRootMeta(({ next }) => (
					<>
						{next()}
						{[interFont, geistFont, geistMonoFont].map((href) => (
							<link
								key={href}
								rel="preload"
								href={href}
								as="font"
								type="font/woff2"
								crossOrigin=""
							/>
						))}
						<style
							dangerouslySetInnerHTML={{
								__html:
									PACKAGE_MANAGER_CHOICE.css +
									FRAMEWORK_CHOICE.css +
									MOD_KEY.css,
							}}
						/>
						<script
							dangerouslySetInnerHTML={{
								__html:
									PACKAGE_MANAGER_CHOICE.script +
									FRAMEWORK_CHOICE.script +
									MOD_KEY.script +
									NOTEBOOK_LAYOUT_SCRIPT,
							}}
						/>
					</>
				));
			},
		},
		takumiPlugin({
			options: {
				module: takumiWasm,
				fonts: getOgFonts(),
				images: getOgImages(),
				quality: 92,
			},
			async generate(page) {
				const loader = await this.getLoader();
				const placement = placementOf(
					loader.getPageTree(page.locale),
					page.url,
				);
				return {
					node: (
						<OgImage
							{...docsOgProps({
								title: page.data.title ?? SITE_NAME,
								description: page.data.description,
								url: page.url,
								slugs: page.slugs,
								section: placement?.section,
								group: placement?.group,
							})}
						/>
					),
				};
			},
		}),
		{
			name: "senly-public-pages",
			configureRoutes({ getRoutes }) {
				for (const route of getRoutes()) {
					const image = route.takumiOptions;
					if (
						!image ||
						!("title" in image) ||
						!image.title ||
						!image.description
					) {
						throw new Error("Missing title or description for " + route.path);
					}
					const { title, description } = image;
					route.meta = [
						({ path }) => (
							<PageHead
								page={publicPage(path, title, description)}
								preview={preview}
								verification={verification}
							/>
						),
					];
				}
			},
		},
	);
