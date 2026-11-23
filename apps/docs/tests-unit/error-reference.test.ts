import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { findPath } from "fumadocs-core/page-tree";
import { loader, type VirtualFile } from "fumadocs-core/source";
import { describe, expect, it } from "vitest";

import {
	buildErrorReference,
	mpesaErrorDefinitions,
} from "../scripts/error-reference";

const CONTENT_DIR = fileURLToPath(new URL("../content", import.meta.url));
const SITE = "https://senly.dev";
const entries = mpesaErrorDefinitions();
const reference = buildErrorReference();
const fileAt = (path: string) => reference.find((file) => file.path === path);
const unescaped = (mdx: string) => mdx.replaceAll(/\\(.)/g, "$1");

function handWrittenFiles(): VirtualFile[] {
	const generated = new Set(reference.map((file) => file.path));
	return readdirSync(CONTENT_DIR, { recursive: true, encoding: "utf8" })
		.map((path) => relative(CONTENT_DIR, join(CONTENT_DIR, path)))
		.filter((path) => !generated.has(path))
		.flatMap((path): VirtualFile[] => {
			if (path.endsWith(".mdx")) return [{ type: "page", path, data: {} }];
			if (path.endsWith("meta.json")) {
				const data = JSON.parse(readFileSync(join(CONTENT_DIR, path), "utf8"));
				return [{ type: "meta", path, data }];
			}
			return [];
		});
}

function siteSource() {
	const files: VirtualFile[] = [
		...handWrittenFiles(),
		...reference.map((file): VirtualFile =>
			file.path.endsWith(".json")
				? {
						type: "meta",
						path: file.path,
						data: JSON.parse(file.content),
					}
				: { type: "page", path: file.path, data: {} },
		),
	];
	return loader({ baseUrl: "/", source: { files } });
}

describe("error reference", () => {
	it("generates one page for every registry code", () => {
		for (const entry of entries) {
			const page = fileAt(`docs/errors/${entry.code.replaceAll("_", "-")}.mdx`);
			expect(page, entry.code).toBeDefined();
			expect(page?.content, entry.code).toContain(
				`title: ${JSON.stringify(entry.code)}`,
			);
		}
	});

	it("resolves every registry url to a page in the docs site", () => {
		const source = siteSource();
		const urls = new Set(source.getPages().map((page) => page.url));
		for (const entry of entries) {
			const url = new URL(entry.url);
			expect(url.origin, entry.code).toBe(SITE);
			expect(urls.has(url.pathname), entry.url).toBe(true);
		}
	});

	it("lists the reference and every code page in the docs sidebar", () => {
		const tree = siteSource().getPageTree();
		for (const entry of entries) {
			const pathname = new URL(entry.url).pathname;
			const path = findPath(
				tree.children,
				(node) => node.type === "page" && node.url === pathname,
			);
			expect(path, entry.code).not.toBeNull();
		}
	});

	it("shows each code's registry text, agent block and Daraja codes", () => {
		const page = unescaped(
			fileAt("docs/errors/customer-unreachable.mdx")?.content ?? "",
		);
		const entry = entries.find(({ code }) => code === "customer_unreachable");
		if (entry === undefined) throw new Error("customer_unreachable is missing");
		for (const text of [
			entry.message,
			entry.action,
			entry.customerMessage,
			entry.agent.instruction,
			"`payment_error`",
			"`408`",
			"`new_payment`",
			"`1037`",
			entry.url,
		]) {
			expect(page).toContain(text);
		}
	});

	it("shows wait_seconds for codes that retry after a wait", () => {
		const page = unescaped(
			fileAt("docs/errors/transaction-in-progress.mdx")?.content ?? "",
		);
		expect(page).toMatch(/`wait_seconds`\s*\|\s*`60`/);
	});

	it("lists reversal result codes on refund error pages", () => {
		const page = fileAt("docs/errors/reversal-insufficient-balance.mdx");
		expect(page?.content).toMatch(/`1`\s*\|\s*Reversal/);
	});

	it("groups codes on the index page in reference order", () => {
		const index = fileAt("docs/errors/index.mdx")?.content ?? "";
		const headings = [...index.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
		expect(headings).toEqual([
			"Payment errors",
			"Refund errors",
			"Request errors",
			"Authentication errors",
			"Rate limit errors",
			"Provider errors",
			"Server errors",
		]);
		for (const entry of entries) {
			expect(index).toContain(
				`(/docs/errors/${entry.code.replaceAll("_", "-")})`,
			);
		}
		const refunds = index.slice(
			index.indexOf("## Refund errors"),
			index.indexOf("## Request errors"),
		);
		expect(refunds).toContain("reversal_insufficient_balance");
		expect(refunds).toContain("refund_exceeds_refundable");
		expect(refunds).not.toContain("insufficient_funds`");
	});
});
