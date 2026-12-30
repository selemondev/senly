import { GITHUB_URL, SITE_NAME, SITE_ORIGIN } from "./site";
import { docsVersion, topicPath } from "./versions";

interface Page {
	url: string;
	data: { title?: string; description?: string };
}

interface Link {
	name: string;
	path: string;
}

export interface Metadata {
	path: string;
	title: string;
	description: string;
	breadcrumbs: Link[];
	archive?: boolean;
}

const home = { name: SITE_NAME, path: "/" };
const absolute = (path: string) => new URL(path, SITE_ORIGIN).href;
const sectionName = (path: string) =>
	path
		.split("/")
		.at(-1)
		?.replaceAll("-", " ")
		.replace(/\b\w/g, (c) => c.toUpperCase()) ?? "";

function label(page: Page) {
	const title = page.data.title?.trim();
	return !title || title === "Overview"
		? sectionName(topicPath(page.url))
		: title;
}

export function documentation(pages: Page[], latest: string) {
	const byPath = new Map(pages.map((page) => [page.url, page]));
	const descriptions = new Set<string>();
	const repeated = new Set<string>();
	for (const page of pages) {
		const description = page.data.description?.trim();
		if (!description || docsVersion(page.url)) continue;
		if (descriptions.has(description)) repeated.add(description);
		descriptions.add(description);
	}
	return (page: Page): Metadata => {
		const version = docsVersion(page.url);
		const archive = !!version && version !== latest;
		const path = archive ? page.url : topicPath(page.url);
		const root = archive ? "/docs/" + version : "/docs";
		const breadcrumbs = [home];
		let parent = path;
		while (parent !== root && parent.startsWith(root + "/")) {
			parent = parent.slice(0, parent.lastIndexOf("/"));
			const ancestor = byPath.get(parent);
			if (ancestor)
				breadcrumbs.splice(1, 0, {
					name: parent === root ? "Documentation" : label(ancestor),
					path: parent,
				});
		}
		const name = label(page);
		const context = breadcrumbs.slice(2).map((item) => item.name);
		if (context.length === 0 && path.slice(root.length + 1).includes("/"))
			context.push(sectionName(path.slice(0, path.lastIndexOf("/"))));
		breadcrumbs.push({ name, path });
		const subject = [name, ...context.reverse()].join(" · ");
		const suffix = archive ? " " + version : "";
		const summary = page.data.description?.trim();
		const description = !summary
			? subject + " | Senly documentation"
			: repeated.has(summary)
				? subject + ". " + summary
				: summary;
		return {
			path,
			breadcrumbs,
			archive,
			title: subject + " | Senly Docs" + suffix,
			description: archive
				? "Senly " + version + ". " + description
				: description,
		};
	};
}

export function publicPage(
	path: string,
	title: string,
	description: string,
): Metadata {
	return {
		path,
		title,
		description,
		breadcrumbs:
			path === "/"
				? [home]
				: [home, { name: title.split(" | ")[0] ?? title, path }],
	};
}

const packages = new Map([
	["/docs", "@senlys/core"],
	["/docs/email", "@senlys/email"],
	["/docs/cli", "@senlys/cli"],
	["/docs/studio", "@senlys/studio"],
	["/docs/schema", "@senlys/schema"],
	["/docs/senly-ui", "@senlys/ui"],
	["/docs/redis", "@senlys/redis"],
	["/docs/ingestion", "@senlys/ingestion"],
]);

export function structuredData({
	path,
	title,
	description,
	breadcrumbs,
}: Metadata) {
	const url = absolute(path);
	const publisher = { "@id": absolute("/#organization") };
	const site = { "@id": absolute("/#website") };
	const graph = [];
	if (path === "/") {
		graph.push(
			{
				"@type": "Organization",
				...publisher,
				name: SITE_NAME,
				url,
				logo: absolute("/logo-mark.svg"),
				sameAs: [GITHUB_URL],
			},
			{ "@type": "WebSite", ...site, name: SITE_NAME, url, publisher },
		);
	} else {
		graph.push({
			"@type": "BreadcrumbList",
			itemListElement: breadcrumbs.map(({ name, path }, i) => ({
				"@type": "ListItem",
				position: i + 1,
				name,
				item: absolute(path),
			})),
		});
	}
	if (path === "/docs" || path.startsWith("/docs/")) {
		const name = packages.get(path);
		graph.push({
			"@type": "TechArticle",
			headline: title,
			description,
			url,
			isPartOf: site,
			publisher,
			...(name && {
				about: {
					"@type": "SoftwareSourceCode",
					name,
					programmingLanguage: "TypeScript",
					codeRepository: GITHUB_URL,
				},
			}),
		});
	}
	return { "@context": "https://schema.org", "@graph": graph };
}

export function PageHead({
	page,
	preview,
	verification,
}: {
	page: Metadata;
	preview: boolean;
	verification?: string;
}) {
	const { path, title, description, archive } = page;
	const url = absolute(path);
	const image = absolute(path === "/" ? "/index.webp" : path + ".webp");
	const article = path === "/docs" || path.startsWith("/docs/");
	return (
		<>
			<title>{title}</title>
			<meta name="description" content={description} />
			<link rel="canonical" href={url} />
			{(preview || archive) && <meta name="robots" content="noindex" />}
			{!preview && verification && path === "/" && (
				<meta name="google-site-verification" content={verification} />
			)}
			<meta property="og:site_name" content={SITE_NAME} />
			<meta property="og:url" content={url} />
			<meta property="og:type" content={article ? "article" : "website"} />
			<meta property="og:title" content={title} />
			<meta property="og:description" content={description} />
			<meta property="og:image" content={image} />
			<meta property="og:image:type" content="image/webp" />
			<meta property="og:image:width" content="1200" />
			<meta property="og:image:height" content="630" />
			<meta property="og:image:alt" content={title} />
			<meta name="twitter:card" content="summary_large_image" />
			<meta name="twitter:title" content={title} />
			<meta name="twitter:description" content={description} />
			<meta name="twitter:image" content={image} />
			<meta name="twitter:image:alt" content={title} />
			<script
				type="application/ld+json"
				dangerouslySetInnerHTML={{
					__html: JSON.stringify(structuredData(page)).replaceAll(
						"<",
						"\\u003c",
					),
				}}
			/>
		</>
	);
}
