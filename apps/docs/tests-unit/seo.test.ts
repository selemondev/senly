import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { listApiVersions } from "@senly/core/openapi";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { landingLabels } from "../src/lib/landing-prices";
import { examplePath, examples } from "../src/lib/regional-examples";
import {
	documentation,
	PageHead,
	publicPage,
	structuredData,
} from "../src/lib/seo";
import { SITE_DESCRIPTION, SITE_ORIGIN, SITE_TITLE } from "../src/lib/site";
import { docsVersion, topicPath } from "../src/lib/versions";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = join(root, "dist/public");
const read = (file: string) => readFileSync(join(output, file), "utf8");
const demos = new Set(["/studio/app", "/studio/reference"]);
const home = publicPage("/", SITE_TITLE, SITE_DESCRIPTION);
const guide = (url: string, title: string) => ({
	url,
	data: { title, description: "Shared description" },
});

describe("Search metadata", () => {
	it("distinguishes matching titles and descriptions, skipping nonexistent breadcrumb URLs", () => {
		const quickstart = guide("/docs", "Quickstart");
		const pages = [
			quickstart,
			guide("/docs/api", "API Reference"),
			guide("/docs/api/events", "Events"),
			guide("/docs/concepts/events", "Events"),
		];
		const entries = pages.map(documentation(pages, "2026-12-27"));
		expect(new Set(entries.map((p) => p.title)).size).toBe(pages.length);
		expect(new Set(entries.map((p) => p.description)).size).toBe(pages.length);
		expect(entries[2]?.breadcrumbs.map((p) => p.path)).toEqual([
			"/",
			"/docs",
			"/docs/api",
			"/docs/api/events",
		]);
		expect(entries[3]?.breadcrumbs.map((p) => p.path)).toEqual([
			"/",
			"/docs",
			"/docs/concepts/events",
		]);
	});
	it("only publishes the configured verification token on the production home page", () => {
		const render = (page: typeof home, preview: boolean) =>
			renderToStaticMarkup(
				createElement(PageHead, { page, preview, verification: "test-token" }),
			);
		expect(render(home, false)).toContain(
			'name="google-site-verification" content="test-token"',
		);
		expect(render(home, true)).toContain('name="robots" content="noindex"');
		expect(render(home, true)).not.toContain("test-token");
		expect(
			render(publicPage("/cli", "Senly CLI", "Command line"), false),
		).not.toContain("test-token");
	});
	it("keeps markup in document titles inside the JSON string", () => {
		const page = guide("/docs/email", "</script><script>alert(1)</script>");
		const metadata = documentation([page], "2026-12-27")(page);
		const html = renderToStaticMarkup(
			createElement(PageHead, { page: metadata, preview: false }),
		);
		const json = html.match(
			/<script type="application\/ld\+json">(.*?)<\/script>/,
		)?.[1];
		expect(JSON.parse(json ?? "null")).toEqual(structuredData(metadata));
		expect(html.match(/<script/g)).toHaveLength(1);
	});
	it("keeps private Studio and embedded demo entry points out of search", () => {
		for (const path of ["ui", "reference", "demo/app", "demo/reference"]) {
			expect(
				readFileSync(
					join(root, "../../packages/studio", path, "index.html"),
					"utf8",
				),
			).toContain('name="robots" content="noindex"');
		}
		const headers = readFileSync(join(root, "public/_headers"), "utf8");
		for (const rule of [
			"https://:worker.:account.workers.dev/*",
			"https://:preview.:project.pages.dev/*",
			"/studio/app/*",
			"/studio/reference/*",
			"/studio/data/*",
			"/api/*",
			"/RSC/*",
			"/*.md",
		]) {
			expect(headers).toContain(rule + "\n  X-Robots-Tag: noindex");
		}
	});
});

const graph = z.object({
	"@context": z.literal("https://schema.org"),
	"@graph": z
		.array(
			z.discriminatedUnion("@type", [
				z.object({
					"@type": z.literal("WebSite"),
					name: z.literal("Senly"),
					url: z.literal(SITE_ORIGIN + "/"),
					publisher: z.object({
						"@id": z.literal(SITE_ORIGIN + "/#organization"),
					}),
				}),
				z.object({
					"@type": z.literal("Organization"),
					name: z.literal("Senly"),
					"@id": z.literal(SITE_ORIGIN + "/#organization"),
					logo: z.url(),
				}),
				z.object({
					"@type": z.literal("BreadcrumbList"),
					itemListElement: z
						.array(
							z.object({
								"@type": z.literal("ListItem"),
								position: z.int().positive(),
								name: z.string().min(1),
								item: z.url(),
							}),
						)
						.min(2),
				}),
				z.object({
					"@type": z.literal("TechArticle"),
					headline: z.string().min(1),
					description: z.string().min(1),
					url: z.url(),
					about: z
						.object({
							"@type": z.literal("SoftwareSourceCode"),
							name: z.string().startsWith("@senlys/"),
							codeRepository: z.url(),
						})
						.optional(),
				}),
			]),
		)
		.min(1),
});

function inspect(file: string) {
	const meta = new Map<string, string>();
	const links = new Set<string>();
	const ids = new Set<string>();
	const json: string[] = [];
	let title = "";
	const add = (name: string, value: string | null) => {
		if (!value || meta.has(name))
			throw new Error(file + " has empty or repeated " + name);
		meta.set(name, value);
	};
	new HTMLRewriter()
		.on("head title", {
			text(chunk) {
				title += chunk.text;
			},
			element(element) {
				element.onEndTag(() => add("title", title));
			},
		})
		.on("head link[rel=canonical]", {
			element(e) {
				add("canonical", e.getAttribute("href"));
			},
		})
		.on("head link[rel=icon]", {
			element(e) {
				add("icon", e.getAttribute("href"));
			},
		})
		.on("head meta", {
			element(e) {
				const key = e.getAttribute("name") ?? e.getAttribute("property");
				if (key && /^(og:|twitter:|description$|robots$)/.test(key))
					add(key, e.getAttribute("content"));
			},
		})
		.on('script[type="application/ld+json"]', {
			text(chunk) {
				json.push(chunk.text);
			},
		})
		.on("[id]", {
			element(e) {
				ids.add(e.getAttribute("id") ?? "");
			},
		})
		.on("a[href]", {
			element(e) {
				const href = e.getAttribute("href");
				if (href) links.add(href);
			},
		})
		.transform(read(file));
	return { meta, links, ids, json: json.join("") };
}

describe.skipIf(process.env.SENLY_CHECK_SITE !== "1")("Production HTML", () => {
	it("serves the same regional prices in the first receipt and the home navigation data", () => {
		for (const { currency } of examples) {
			const labels = landingLabels(currency);
			const html = read(examplePath(currency, "/"));
			expect(
				html.includes(
					"<span>Total paid</span><span>" + labels.plan + "</span>",
				),
			).toBe(true);
			expect(
				html.includes(
					"<span>Paid with</span><span>" + labels.payment + "</span>",
				),
			).toBe(true);
			for (const source of [
				html,
				read(examplePath(currency, "/RSC/R/_root.txt")),
			]) {
				expect(
					source
						.replaceAll('\\"', '"')
						.includes('"exampleCurrency":"' + currency + '"'),
				).toBe(true);
				expect(source.includes(labels.plan + " · 20 USDC")).toBe(true);
				expect(source.includes(labels.discounted + " (16 USDC)")).toBe(true);
				expect(source.includes(labels.credits + " · 4 USDC")).toBe(true);
				expect(source.includes(labels.email + " · 2.4 USDC")).toBe(true);
				if (currency !== "KES") expect(/\bKES\b/.test(source)).toBe(false);
			}
		}
	});

	it("exposes exactly the canonical public pages in robots and the sitemap", () => {
		expect(read("robots.txt").trim()).toBe(
			"User-agent: *\nAllow: /\n\nSitemap: " + SITE_ORIGIN + "/sitemap.xml",
		);
		const files = readdirSync(output, {
			recursive: true,
			encoding: "utf8",
		}).filter((f) => f === "index.html" || f.endsWith("/index.html"));
		const paths = new Map(
			files.map((file) => ["/" + file.replace(/\/?index\.html$/, ""), file]),
		);
		const { current: latest } = listApiVersions();
		const publicPaths = [...paths.keys()].filter(
			(path) => !docsVersion(path) && !demos.has(path),
		);
		const xml = read("sitemap.xml");
		expect(xml).toContain(
			'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
		);
		const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
			(match) => match[1],
		);
		expect(urls.sort()).toEqual(
			publicPaths.map((path) => SITE_ORIGIN + path).sort(),
		);
		expect(inspect("404.html").meta.get("robots")).toBe("noindex");
		const icon = readFileSync(join(output, "favicon.ico"));
		expect(icon[6]).toBe(icon[7]);
		expect(icon[6] || 256).toBeGreaterThanOrEqual(48);
		expect(existsSync(join(output, "logo-mark.svg"))).toBe(true);
		const titles = new Set<string>();
		const descriptions = new Set<string>();
		const navigation = new Map<string, Set<string>>();
		const anchors = new Map<string, Set<string>>();
		for (const [path, file] of paths) {
			const { meta, links, ids, json } = inspect(file);
			if (demos.has(path)) {
				expect(meta.get("robots"), path).toBe("noindex");
				continue;
			}
			const version = docsVersion(path);
			const canonical =
				SITE_ORIGIN + (version === latest ? topicPath(path) : path);
			expect(meta.get("canonical"), path).toBe(canonical);
			expect(meta.get("icon"), path).toBe("/favicon.ico");
			expect(meta.get("og:url"), path).toBe(canonical);
			expect(meta.get("robots"), path).toBe(
				version && version !== latest ? "noindex" : undefined,
			);
			const nodes = graph.parse(JSON.parse(json))["@graph"];
			const crumbs = nodes.find((n) => n["@type"] === "BreadcrumbList");
			if (path === "/") {
				expect(nodes.map((n) => n["@type"]).sort()).toEqual([
					"Organization",
					"WebSite",
				]);
				expect(meta.get("title")).toBe(
					"Senly - Billing Infrastructure For The Modern Era.",
				);
				expect(json).not.toContain("SearchAction");
			} else {
				expect(crumbs?.itemListElement.at(-1)?.item, path).toBe(canonical);
				for (const [i, item] of (crumbs?.itemListElement ?? []).entries()) {
					expect(item.position).toBe(i + 1);
					expect(paths.has(new URL(item.item).pathname), item.item).toBe(true);
				}
			}
			if (path.startsWith("/docs")) {
				const article = nodes.find((n) => n["@type"] === "TechArticle");
				expect(article?.url, path).toBe(canonical);
				if (path === "/docs/email")
					expect(article?.about?.name).toBe("@senlys/email");
			}
			if (version) continue;
			const title = meta.get("title") ?? "";
			const description = meta.get("description") ?? "";
			expect(title.length, path).toBeGreaterThan(0);
			expect(description.length, path).toBeGreaterThan(0);
			titles.add(title);
			descriptions.add(description);
			expect(meta.get("twitter:card"), path).toBe("summary_large_image");
			for (const key of ["title", "description", "image"]) {
				expect(meta.get("og:" + key), path).toBeTruthy();
				expect(meta.get("twitter:" + key), path).toBe(meta.get("og:" + key));
			}
			const image = new URL(meta.get("og:image") ?? "");
			expect(image.origin).toBe(SITE_ORIGIN);
			expect(existsSync(join(output, image.pathname)), path).toBe(true);
			navigation.set(path, links);
			anchors.set(path, ids);
		}
		expect(titles.size).toBe(publicPaths.length);
		expect(descriptions.size).toBe(publicPaths.length);
		const redirects = read("_redirects").trim().split("\n");
		for (const rule of redirects) {
			if (!rule || rule.startsWith("#")) continue;
			const [source, target, status] = rule.split(/\s+/);
			expect(status, rule).toBe("301");
			if (!source || !target || source.includes("*") || source.includes(":"))
				continue;
			const { pathname, hash } = new URL(target, SITE_ORIGIN);
			expect(navigation.has(source), rule).toBe(false);
			if (pathname.endsWith(".md"))
				expect(existsSync(join(output, pathname)), rule).toBe(true);
			else expect(navigation.has(pathname), rule).toBe(true);
			if (hash)
				expect(anchors.get(pathname)?.has(hash.slice(1)), rule).toBe(true);
		}
		for (const priority of [
			"/docs",
			"/docs/entitlements",
			"/docs/metering",
			"/cli",
			"/studio",
			"/schema",
			"/ui",
			"/docs/plugins",
			"/docs/email",
		]) {
			expect(navigation.get("/")?.has(priority), priority).toBe(true);
		}
		const reached = new Set(["/"]);
		for (const from of reached) {
			for (const href of navigation.get(from) ?? []) {
				const url = new URL(href, SITE_ORIGIN + from);
				if (url.origin !== SITE_ORIGIN) continue;
				const dest = url.pathname;
				if (!paths.has(dest)) {
					if (!existsSync(join(output, dest)))
						throw new Error(from + " links to missing " + href);
					continue;
				}
				if (!navigation.has(dest)) continue;
				reached.add(dest);
				if (
					url.hash &&
					!anchors.get(dest)?.has(decodeURIComponent(url.hash.slice(1)))
				)
					throw new Error(from + " links to missing heading " + href);
			}
		}
		expect(publicPaths.filter((path) => !reached.has(path))).toEqual([]);
	}, 120000);
});
